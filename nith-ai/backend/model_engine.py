"""
NITH AI - Intelligent Model Routing Engine
Supports 4 tiers, priority routing, reserve models and automatic failover.
"""

import os
import re
import time

from pathlib import Path
from dotenv import load_dotenv
from dataclasses import dataclass

# Load environment variables from this backend folder
ENV_FILE = Path(__file__).resolve().parent / ".env"
load_dotenv(ENV_FILE)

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