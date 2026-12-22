"""
NITH AI - Intelligent Model Routing Engine
Supports 4 tiers, priority routing, reserve models and automatic failover.
"""

import asyncio
import json
import logging
import os
import re
import time
import httpx

from pathlib import Path
from dotenv import load_dotenv
from dataclasses import dataclass

# Load environment variables from this backend folder
ENV_FILE = Path(__file__).resolve().parent / ".env"
load_dotenv(ENV_FILE)

log = logging.getLogger("nithai")

LEVELS = ("light", "medium", "high", "premium")


@dataclass(frozen=True)
class Model:
    id: str
    level: str
    priority: int


def configured_models():
    """Load models configured in environment variables."""

    result = {level: [] for level in LEVELS}

    for level in LEVELS:
        for slot in range(1, 5):
            model_id = os.getenv(
                f"NVIDIA_{level.upper()}_MODEL_{slot}", ""
            ).strip()

            if model_id:
                result[level].append(
                    Model(model_id, level, slot)
                )

    return result


def configured_reserve_models():
    """Load reserve models."""

    reserve = []

    for slot in range(1, 5):
        model_id = os.getenv(
            f"NVIDIA_RESERVE_MODEL_{slot}", ""
        ).strip()

        if model_id:
            reserve.append(
                Model(model_id, "reserve", slot)
            )

    return reserve


def classify_task(messages):
    """Intelligently classify user requests into four tiers."""

    # Only classify actual user messages.
    user_messages = [
        str(message.get("content", ""))
        for message in messages
        if message.get("role") == "user"
    ]

    text = " ".join(user_messages).lower()
    words = len(text.split())

    # --------------------------------------------------
    # PREMIUM: Enterprise-grade and advanced AI tasks
    # --------------------------------------------------

    premium_patterns = (
        r"\b(advanced research|deep research|"
        r"enterprise[- ]grade|enterprise[- ]level|"
        r"enterprise architecture|enterprise platform|"
        r"production[- ]grade|production[- ]ready|"
        r"multi[- ]agent|multiagent|"
        r"large[- ]scale platform|"
        r"comprehensive (analysis|architecture|design|evaluation)|"
        r"end[- ]to[- ]end architecture|"
        r"distributed ai platform|"
        r"advanced system architecture|"
        r"design a complete platform|"
        r"mathematical proof)\b"
    )

    # --------------------------------------------------
    # HIGH: Complex technical analysis
    # --------------------------------------------------

    high_patterns = (
        r"\b(analy[sz]e|architecture|system design|"
        r"compare in depth|proof|derive|research|"
        r"optimi[sz]e|multi[- ]step|complex|"
        r"algorithm analysis|debug complex|"
        r"scalable system|distributed system|"
        r"load balancing|fault tolerance|"
        r"technical trade[- ]offs)\b"
    )

    # --------------------------------------------------
    # MEDIUM: Coding and technical explanations
    # --------------------------------------------------

    medium_patterns = (
        r"\b(code|coding|program|python|javascript|"
        r"react|fastapi|sql|database|explain|"
        r"calculate|math|debug|error|formula|"
        r"technical|write a function|"
        r"recursion|api|algorithm)\b"
    )

    # PREMIUM takes priority over HIGH.
    if re.search(premium_patterns, text) or words > 1200:
        return "premium"

    if re.search(high_patterns, text) or words > 450:
        return "high"

    if re.search(medium_patterns, text) or words > 100:
        return "medium"

    return "light"

class ModelHealth:
    """Tracks temporary model failures and cooldown periods."""

    def __init__(self):
        self.cooldowns = {}

    def available(self, model_id):
        return self.cooldowns.get(model_id, 0) <= time.monotonic()

    def mark_unhealthy(self, model_id, seconds=30):
        self.cooldowns[model_id] = time.monotonic() + seconds

    def mark_healthy(self, model_id):
        self.cooldowns.pop(model_id, None)


health = ModelHealth()


def model_chain(level):
    """
    Return the selected tier's models in priority order.
    If those models are unavailable or fail, reserve models follow.
    """

    tiers = configured_models()
    active_models = tiers.get(level, [])
    reserve_models = configured_reserve_models()

    combined = active_models + reserve_models

    # Remove duplicate model IDs while preserving priority order.
    unique_models = []
    seen = set()

    for model in combined:
        if model.id not in seen:
            unique_models.append(model)
            seen.add(model.id)

    # Prefer models that are not currently cooling down.
    ready_models = [
        model for model in unique_models
        if health.available(model.id)
    ]

    # If every model is cooling down, retry the first configured model.
    return ready_models or unique_models[:1]


def transient_status(status):
    """HTTP errors for which trying another model may help."""

    return status in (408, 425, 429, 500, 502, 503, 504)


# ==================================================
# CLOUDFLARE WORKERS AI (primary). NVIDIA is the fallback in main.py.
# ==================================================

CF_MODELS = [m.strip() for m in os.getenv(
    "CLOUDFLARE_MODELS",
    "@cf/zai-org/glm-4.7-flash,@cf/google/gemma-4-26b-a4b-it",
).split(",") if m.strip()]

# Maximum wait for the first real word before switching to NVIDIA.
CF_VOICE_TIMEOUT = float(os.getenv("CF_VOICE_TIMEOUT", "2.5"))
CF_CHAT_TIMEOUT = float(os.getenv("CF_CHAT_TIMEOUT", "4"))


def _has_text(line):
    """True if an SSE line carries visible answer text (not just reasoning)."""
    if not line.startswith(b"data:"):
        return False
    try:
        return bool(json.loads(line[5:])["choices"][0]["delta"].get("content"))
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        return False


class PeekedStream:
    """Replays the bytes already read, then continues the same stream."""

    def __init__(self, response, head, rest):
        self.response, self.head, self.rest = response, head, rest

    async def aiter_raw(self):
        for chunk in self.head:
            yield chunk
        async for chunk in self.rest:
            yield chunk

    async def aclose(self):
        await self.response.aclose()


def _cooldown(model_id, status, body):
    if status == 429 and "3036" in body:        # daily free quota used up
        now = time.time()
        health.mark_unhealthy("cloudflare", 86400 - now % 86400)  # 00:00 UTC
    elif status in (401, 403):                  # bad token or account ID
        health.mark_unhealthy("cloudflare", 600)
    else:
        health.mark_unhealthy(model_id, 30)


async def cloudflare_stream(client, messages, max_tokens, temperature, voice):
    """Return (stream, model_id), or (None, None) so the caller uses NVIDIA."""
    key = os.getenv("CLOUDFLARE_API_KEY", "").strip()
    account = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
    if not (key and account):
        return None, None

    url = f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1/chat/completions"
    loop = asyncio.get_running_loop()
    deadline = loop.time() + (CF_VOICE_TIMEOUT if voice else CF_CHAT_TIMEOUT)

    for model_id in CF_MODELS:
        if not health.available("cloudflare") or loop.time() >= deadline:
            break
        if not health.available(model_id):
            continue

        payload = {
            "model": model_id,
            "messages": messages,
            "stream": True,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "options": {"rejectIfBusy": True},
            # No hidden "thinking", so the first word arrives sooner.
            "chat_template_kwargs": {"enable_thinking": False},
        }
        response = None
        keep = False
        try:
            request = client.build_request(
                "POST", url, json=payload,
                headers={"Authorization": f"Bearer {key}"},
                timeout=httpx.Timeout(20.0, connect=3.0),
            )
            response = await asyncio.wait_for(
                client.send(request, stream=True), deadline - loop.time())

            if response.status_code != 200:
                body = (await response.aread()).decode("utf-8", "ignore")
                log.warning("cloudflare %s HTTP %s %s", model_id, response.status_code, body[:200])
                _cooldown(model_id, response.status_code, body)
                continue

            chunks = response.aiter_raw()
            head, buffer = [], b""
            while True:
                chunk = await asyncio.wait_for(anext(chunks), deadline - loop.time())
                head.append(chunk)
                *lines, buffer = (buffer + chunk).split(b"\n")
                if any(_has_text(line) for line in lines):
                    keep = True
                    return PeekedStream(response, head, chunks), model_id

        except (asyncio.TimeoutError, httpx.HTTPError, StopAsyncIteration) as exc:
            log.warning("cloudflare %s skipped: %s", model_id, type(exc).__name__)
            health.mark_unhealthy(model_id, 60)   # slow or broken: rest it
        finally:
            if response is not None and not keep:
                await response.aclose()

    return None, None
