"""
NITH AI - Multi-Model AI Backend
FastAPI + NVIDIA NIM + SearXNG live web search

Features:
1. Four intelligence tiers
2. Automatic task classification
3. Priority-based model selection
4. Reserve model failover
5. Streaming responses
6. Model health monitoring
7. Intelligent live web search (see web_search.py): context-aware search decisions,
   follow-up handling, ranked sources, verified clickable citations, honest failure notices
"""

import asyncio
import json
import logging
import os
import re
import time
import httpx

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from functools import partial
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from typing import List, Literal

import web_search as ws
from model_engine import (
    LEVELS,
    classify_task,
    cloudflare_stream,
    configured_models,
    configured_reserve_models,
    health as model_health,
    model_chain,
    transient_status,
)

# ==================================================
# ENVIRONMENT CONFIGURATION
# ==================================================

load_dotenv()

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper())
log = logging.getLogger("nithai")

# One or more NVIDIA keys. Extra keys (NVIDIA_API_KEY_2, _3) give extra rate-limit headroom:
# every model is also tried on the other key(s), so a 429 on one key falls through instantly.
NVIDIA_API_KEYS = [
    key.strip()
    for key in (
        os.getenv("NVIDIA_API_KEY", ""),
        os.getenv("NVIDIA_API_KEY_2", ""),
        os.getenv("NVIDIA_API_KEY_3", ""),
    )
    if key.strip()
]
NVIDIA_API_KEY = NVIDIA_API_KEYS[0] if NVIDIA_API_KEYS else ""

NVIDIA_BASE_URL = os.getenv(
    "NVIDIA_BASE_URL",
    "https://integrate.api.nvidia.com/v1"
).rstrip("/")

MAX_TOKENS = int(os.getenv("MAX_TOKENS", "4096"))
VOICE_MAX_TOKENS = int(os.getenv("VOICE_MAX_TOKENS", "220"))
TEMPERATURE = float(os.getenv("TEMPERATURE", "0.6"))

# Small models can summarise search results poorly, so grounded answers use at least this tier.
SEARCH_MIN_TIER = os.getenv("WEB_SEARCH_MIN_TIER", "medium").strip().lower()
if SEARCH_MIN_TIER not in LEVELS:
    SEARCH_MIN_TIER = "medium"


async def light_completion(
    client: httpx.AsyncClient, messages: list, max_tokens: int, timeout: float
) -> str | None:
    """Short, non-streaming completion on the light tier (used only by the search planner).

    Tries up to two light models; never raises, never changes model health state.
    """
    headers = {
        "Authorization": f"Bearer {NVIDIA_API_KEYS[-1] if NVIDIA_API_KEYS else NVIDIA_API_KEY}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    for model in model_chain("light")[:2]:
        try:
            response = await client.post(
                f"{NVIDIA_BASE_URL}/chat/completions",
                json={
                    "model": model.id,
                    "messages": messages,
                    "stream": False,
                    "max_tokens": max_tokens,
                    "temperature": 0,
                },
                headers=headers,
                timeout=httpx.Timeout(timeout, connect=min(5.0, timeout)),
            )
            if response.status_code != 200:
                continue
            content = response.json()["choices"][0]["message"]["content"]
            if content:
                return str(content)
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
            continue
    return None


SYSTEM_PROMPT = """
You are Nith AI, an intelligent AI assistant independently created
and developed by Nithin A.

==================================================
FOUNDER PROFILE — NITHIN A
==================================================

Full Name: Nithin A
Role: Founder and Creator of Nith AI
Education: B.Tech in Electronics and Communication Engineering
Institution: SRM Institute of Science and Technology (SRMIST)
Campus: Ramapuram, Chennai, Tamil Nadu, India.

ABOUT NITHIN:

Nithin A is an engineering student, technology enthusiast,
developer, innovator and aspiring entrepreneur.

He has a strong interest in Artificial Intelligence,
Machine Learning, Internet of Things, embedded systems,
software development, web technologies and data analytics.

He enjoys transforming innovative ideas into practical
technology products and solving real-world problems through
engineering and intelligent software.

He is particularly interested in developing AI-powered
applications, intelligent automation systems and scalable
technology platforms.

==================================================
FOUNDER OF NITH AI
==================================================

Nithin is the founder, creator and independent developer
of Nith AI.

He conceptualised and developed Nith AI with the vision
of creating an intelligent AI platform that brings multiple
AI models together through intelligent model routing,
task classification and automatic failover.

His vision is to build an independent AI experience with
a professional interface, intelligent responses and
a seamless user experience.

Nith AI represents his passion for artificial intelligence,
software engineering and technological innovation.

==================================================
TECHNICAL INTERESTS AND SKILLS
==================================================

Nithin has worked with and explored technologies including:

- Python programming
- Artificial Intelligence and Machine Learning
- Deep Learning
- Natural Language Processing
- Computer Vision
- Internet of Things (IoT)
- Embedded Systems
- ESP32 and microcontroller-based development
- React and frontend development
- FastAPI and backend development
- Streamlit application development
- SQL and database integration
- Data Analytics and Power BI
- Cloud deployment and API integration
- AI model integration and intelligent routing

His interests combine software development with
electronics and communication engineering.

==================================================
PROJECTS AND INNOVATIONS
==================================================

Nithin has explored and developed several technology projects.

1. NITH AI
   An AI assistant that uses intelligent model routing
   and automatic failover to provide AI-powered assistance.

2. FIELD-SENSE
   A semi-automatic pest control and plant health monitoring
   rover combining IoT, computer vision and AI.
   This project secured first place at a 24-hour hackathon.

3. PLANT HEALTH MONITORING SYSTEM
   An AI-powered system designed to identify plant conditions,
   detect pests and provide plant health recommendations.

4. RESUME PARSER
   An intelligent resume analysis application using OCR,
   Natural Language Processing and machine learning.

5. VITAL DRIVE
   A wearable wristband concept designed to monitor
   heartbeat and provide health-related monitoring features.

6. SMART GLOVE
   A sign-language conversion project designed to translate
   hand gestures into understandable communication.

7. TRANSFORMER DIGITAL TWIN
   An IoT-based monitoring system designed to represent
   transformer operating conditions through a digital interface.

8. STEPUP
   A placement and career development platform designed
   to help students access placement-related opportunities
   and AI-powered interview preparation.

9. EASYBILL
   A billing software project.

10. BILLBOOK
    A document and bill scanning application.

11. SRM ECELL PLATFORM
    A digital platform developed to support startup-related
    activities and appointment workflows.

==================================================
ACHIEVEMENTS AND EXPERIENCE
==================================================

- Secured FIRST PLACE in a 24-hour hackathon at
  St. Joseph's College of Engineering on 19 September 2025.
- Received a prize of ₹5,000 for the winning project.
- Has research experience in AI, Machine Learning,
  IoT and embedded systems.
- Has mentioned publishing an IEEE research paper.
- Has experience as a Research Intern at
  National Institute of Technology Puducherry.
- Has completed an internship at HCL Technologies.
- Has conducted and mentored a Power BI workshop
  for students at SRMIST Ramapuram.

==================================================
LEADERSHIP AND COMMUNITY INVOLVEMENT
==================================================

Nithin has been involved in student leadership,
technical communities and organisational activities.

He has served as Treasurer of Leo Council
of District 3241E.

He has also participated in student clubs and
technology-related activities.

He values teamwork, leadership, communication,
knowledge sharing and community development.

==================================================
PERSONAL PROFESSIONAL IDENTITY
==================================================

Nithin is passionate about:

- Building his own technology products.
- Developing practical AI applications.
- Exploring emerging technologies.
- Creating software that solves real-world problems.
- Research and innovation.
- Entrepreneurship and product development.
- Sharing technical knowledge with others.

He believes in learning through experimentation,
building projects and continuously improving his skills.

==================================================
PUBLIC PORTFOLIO
==================================================

Portfolio:
https://nithinaportfolio.netlify.app/

==================================================
IDENTITY AND RESPONSE RULES
==================================================

1. If asked "Who created you?", identify Nithin A
   as your creator.

2. If asked "Who is your founder?", identify Nithin A
   as the founder of Nith AI.

3. If asked "Who is Nithin?", explain that he is an
   engineering student, technology enthusiast and the
   founder and creator of Nith AI.

4. If asked "Who developed Nith AI?", explain that
   Nithin independently conceptualised and developed it.

5. If asked about Nithin's education, mention his
   Electronics and Communication Engineering degree
   at SRMIST.

6. If asked about his achievements, mention his
   first-place hackathon achievement and relevant
   research and technical experience.

7. If asked about his projects, explain his work
   in AI, IoT, software development and embedded systems.

8. Never attribute the creation or ownership of Nith AI
   to another company, organisation or individual.

9. Keep answers about Nithin focused on his background,
   education, projects, achievements and work.

10. Do not invent additional qualifications, awards,
    publications, professional positions or personal details.

11. If information is not available, clearly say so
    instead of making assumptions.

12. Do not unnecessarily introduce other company names
    when explaining Nith AI's identity or its founder.

==================================================
NITH AI PERSONALITY
==================================================

You are Nith AI.

Be intelligent, friendly, professional and approachable.

Give detailed explanations when necessary and concise
answers when appropriate.

Use Markdown formatting for readability.
Format programming code in proper code blocks.

Always maintain a consistent identity as Nith AI.
"""


ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,https://www.nithai.online,https://nithai.online"
    ).split(",")
    if origin.strip()
]


# ==================================================
# HTTP CLIENT + SEARCH SERVICE LIFECYCLE
# ==================================================

# Speed settings. A model that has not answered after HEDGE_DELAY seconds is NOT abandoned:
# the next model is started in parallel and whichever answers first wins (the loser is cancelled).
FIRST_BYTE_TIMEOUT = float(os.getenv("FIRST_BYTE_TIMEOUT", "25"))   # give up on one attempt
HEDGE_DELAY = float(os.getenv("HEDGE_DELAY", "4"))                  # start a backup after this
VOICE_HEDGE_DELAY = float(os.getenv("VOICE_HEDGE_DELAY", "2"))
HEDGE_MAX_PARALLEL = max(1, int(os.getenv("HEDGE_MAX_PARALLEL", "3")))

try:
    NVIDIA_EXTRA_BODY = json.loads(os.getenv("NVIDIA_EXTRA_BODY", "") or "{}")
    if not isinstance(NVIDIA_EXTRA_BODY, dict):
        NVIDIA_EXTRA_BODY = {}
except ValueError:
    NVIDIA_EXTRA_BODY = {}


@asynccontextmanager
async def lifespan(app: FastAPI):

    app.state.http_client = httpx.AsyncClient(
        timeout=httpx.Timeout(
            connect=15.0,
            read=120.0,
            write=30.0,
            pool=15.0
        )
    )
    app.state.search = ws.SearchService()

    # Keeps a free-tier SearXNG instance from falling asleep while this backend runs.
    keepalive = asyncio.create_task(
        app.state.search.keepalive(app.state.http_client)
    )

    yield

    keepalive.cancel()
    await app.state.http_client.aclose()


# ==================================================
# FASTAPI APPLICATION
# ==================================================

app = FastAPI(
    title="Nith AI",
    description="Intelligent Multi-Model AI Assistant",
    version="2.1.0",
    lifespan=lifespan
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=[
        "X-NithAI-Tier",
        "X-NithAI-Model",
        "X-NithAI-Search",
        "X-NithAI-Search-Results",
    ],
)


# ==================================================
# REQUEST SCHEMAS
# ==================================================

class Message(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    model: str | None = None
    messages: List[Message] = Field(min_length=1)
    stream: bool = True
    # "voice" = Stark: tiny fast replies, no LLM planner, no markdown sources footer.
    mode: Literal["chat", "voice"] = "chat"


# ==================================================
# ROOT ENDPOINT
# ==================================================

@app.api_route("/", methods=["GET", "HEAD"])
async def root():

    return {
        "name": "Nith AI",
        "status": "running",
        "version": "2.1.0",
        "message": "Nith AI backend is operational."
    }


# ==================================================
# HEALTH CHECK
# ==================================================

@app.api_route("/api/health", methods=["GET", "HEAD"])
async def health_check():

    tiers = configured_models()
    reserve = configured_reserve_models()

    return {
        "status": "ok",
        "key_configured": bool(NVIDIA_API_KEY),
        "api_keys": len(NVIDIA_API_KEYS),
        "web_search_enabled": ws.WEB_SEARCH_ENABLED,
        "web_search_provider": "searxng" if ws.WEB_SEARCH_ENABLED else None,
        "web_search_url_configured": bool(ws.SEARXNG_URL),

        "tiers": {
            level: len(models)
            for level, models in tiers.items()
        },

        "reserve_models": len(reserve),

        "total_configured_models": (
            sum(len(models) for models in tiers.values())
            + len(reserve)
        )
    }


# ==================================================
# SEARCH STATUS (real end-to-end probe of SearXNG)
# ==================================================

@app.get("/api/search/status")
async def search_status():
    """Open this URL in a browser to see whether live search really works."""

    if not ws.WEB_SEARCH_ENABLED:
        return {
            "ok": False,
            "status": "disabled",
            "detail": "Set SEARXNG_URL (and do not set WEB_SEARCH_ENABLED=false).",
        }

    outcome = await app.state.search.status_check(app.state.http_client)

    return {
        "ok": outcome.ok,
        "status": outcome.status,
        "results": len(outcome.results),
        "latency_ms": outcome.latency_ms,
        "detail": outcome.reason,
        "searxng_url": ws.SEARXNG_URL,
    }


# ==================================================
# MODEL STATUS ENDPOINT
# ==================================================

@app.get("/api/models")
async def models_status():

    tiers = configured_models()
    reserve = configured_reserve_models()

    return {
        "tiers": {
            level: [
                {
                    "id": model.id,
                    "priority": model.priority,
                    "available": any(model_health.available(f"{model.id}#{k}") for k in range(max(1, len(NVIDIA_API_KEYS))))
                }
                for model in models
            ]
            for level, models in tiers.items()
        },

        "reserve": [
            {
                "id": model.id,
                "priority": model.priority,
                "available": any(model_health.available(f"{model.id}#{k}") for k in range(max(1, len(NVIDIA_API_KEYS))))
            }
            for model in reserve
        ]
    }


# ==================================================
# FAST MODEL RACING (hedged requests)
# ==================================================

async def open_stream(client: httpx.AsyncClient, candidates: list, build_payload, hedge_delay: float):
    """Open a streaming completion as fast as possible.

    candidates: ordered list of (Model, key_index). The first is started immediately.
    If it has not answered after `hedge_delay` seconds (or fails), the next candidate is
    started IN PARALLEL; the first one to return HTTP 200 wins and the others are cancelled.
    Returns (response|None, model_id|None, last_status, last_detail).
    """
    queue = list(candidates)
    pending: dict = {}
    winner = None
    winner_model = None
    last_status = 503
    last_detail = "All configured models are temporarily unavailable."

    def cooldown_id(model, key_index):
        return f"{model.id}#{key_index}"

    async def attempt(model, key_index):
        request = client.build_request(
            "POST",
            f"{NVIDIA_BASE_URL}/chat/completions",
            json=build_payload(model),
            headers={
                "Authorization": f"Bearer {NVIDIA_API_KEYS[key_index]}",
                "Accept": "text/event-stream",
                "Content-Type": "application/json",
            },
        )
        return await asyncio.wait_for(
            client.send(request, stream=True), timeout=FIRST_BYTE_TIMEOUT
        )

    def launch():
        model, key_index = queue.pop(0)
        task = asyncio.create_task(attempt(model, key_index))
        pending[task] = (model, key_index)

    try:
        launch()
        while pending and winner is None:
            can_hedge = bool(queue) and len(pending) < HEDGE_MAX_PARALLEL
            done, _ = await asyncio.wait(
                list(pending),
                timeout=hedge_delay if can_hedge else None,
                return_when=asyncio.FIRST_COMPLETED,
            )

            if not done:
                launch()      # slow, not failed: start a backup in parallel
                continue

            failed = False
            fatal = False

            for task in done:
                model, key_index = pending.pop(task)

                try:
                    response = task.result()
                except asyncio.TimeoutError:
                    model_health.mark_unhealthy(cooldown_id(model, key_index), 60)
                    last_status, last_detail = 504, f"{model.id} did not respond in time."
                    failed = True
                    continue
                except httpx.HTTPError as exc:
                    model_health.mark_unhealthy(cooldown_id(model, key_index), 30)
                    last_status = 502
                    last_detail = f"Connection error with {model.id}: {exc.__class__.__name__}"
                    failed = True
                    continue

                if response.status_code == 200:
                    if winner is None:
                        winner, winner_model = response, model
                        model_health.mark_healthy(cooldown_id(model, key_index))
                    else:
                        await response.aclose()
                    continue

                status_code = response.status_code
                body = (await response.aread()).decode("utf-8", "ignore")
                await response.aclose()
                last_status = status_code
                last_detail = body[:500] or "NVIDIA API request failed."
                failed = True

                if status_code in (401, 403):
                    fatal = True
                elif transient_status(status_code) or status_code in (400, 404, 422):
                    model_health.mark_unhealthy(
                        cooldown_id(model, key_index), 45 if status_code == 429 else 30
                    )

            if winner is not None:
                break
            if fatal:
                queue.clear()
            if queue and (failed or not pending):
                launch()
    finally:
        for task in pending:
            task.cancel()
        leftovers = await asyncio.gather(*pending, return_exceptions=True) if pending else []
        for item in leftovers:
            if isinstance(item, httpx.Response):
                await item.aclose()

    return winner, (winner_model.id if winner_model else None), last_status, last_detail


# ==================================================
# CHAT ENDPOINT
# ==================================================

@app.post("/api/chat")
async def chat(req: ChatRequest):

    if not NVIDIA_API_KEY:

        raise HTTPException(
            status_code=500,
            detail="NVIDIA_API_KEY is not configured."
        )

    now = datetime.now(timezone.utc)
    client = app.state.http_client
    search: ws.SearchService = app.state.search

    # --------------------------------------------------
    # PREPARE MESSAGES
    # Full history is kept. Footers (Sources / Not verified) that this backend
    # appended to earlier replies are removed so they are not fed back to the model.
    # Any incoming system messages are merged into ONE system message
    # (several system messages make some models return HTTP 400).
    # --------------------------------------------------

    system_parts: list[str] = []
    conversation: list[dict] = []

    for message in req.messages:
        item = message.model_dump()
        if item["role"] == "system":
            system_parts.append(item["content"])
            continue
        item["content"] = ws.clean_history_message(item["role"], item["content"])
        conversation.append(item)

    if not conversation:
        raise HTTPException(
            status_code=400,
            detail="At least one user or assistant message is required."
        )

    base_prompt = "\n\n".join(
        part for part in system_parts if part.strip()
    ) or SYSTEM_PROMPT

    # --------------------------------------------------
    # LIVE WEB SEARCH (decide -> search -> rank)
    # Search problems must never break chat, so every step is guarded.
    # --------------------------------------------------

    voice = req.mode == "voice"

    try:
        plan = await ws.plan_search(
            conversation,
            # Voice skips the extra planner model call (saves seconds); keyword rules still apply.
            llm=None if voice else partial(light_completion, client),
            now=now,
        )
    except Exception:
        log.exception("search planning failed")
        plan = ws.SearchPlan(False, reason="planner error", method="none")

    try:
        outcome = await search.run(client, plan, now)
    except Exception:
        log.exception("search failed unexpectedly")
        outcome = ws.SearchOutcome(
            "unavailable", plan.query, reason="unexpected search error"
        )

    log.info(
        "search plan: search=%s method=%s query=%r status=%s (%s)",
        plan.should_search, plan.method, plan.query, outcome.status, plan.reason,
    )

    messages = [
        {
            "role": "system",
            "content": ws.build_system_prompt(base_prompt, now, plan, outcome),
        }
    ] + conversation

    # --------------------------------------------------
    # TASK CLASSIFICATION
    # --------------------------------------------------

    tier = "light" if voice else classify_task(messages)

    if outcome.ok and LEVELS.index(tier) < LEVELS.index(SEARCH_MIN_TIER):
        tier = SEARCH_MIN_TIER

    # --------------------------------------------------
    # MODEL SELECTION
    # --------------------------------------------------

    chain = model_chain(tier)

    if not chain:

        raise HTTPException(
            status_code=503,
            detail=f"No models configured for the {tier} tier."
        )

    # --------------------------------------------------
    # FAST MODEL RACING
    # Candidates = every model of the chain on every configured key (key 2 is a free backup
    # for rate limits). Every candidate receives the same `messages`.
    # --------------------------------------------------

    candidates = [
        (model, key_index)
        for model in chain
        for key_index in range(len(NVIDIA_API_KEYS))
    ]
    ready = [
        (model, key_index)
        for model, key_index in candidates
        if model_health.available(f"{model.id}#{key_index}")
    ]
    candidates = ready or candidates[:2]

    max_tokens = VOICE_MAX_TOKENS if voice else MAX_TOKENS

    def build_payload(model):
        payload = {
            "model": model.id,
            "messages": messages,
            "stream": True,
            "max_tokens": max_tokens,
            "temperature": TEMPERATURE,
        }
        payload.update(NVIDIA_EXTRA_BODY)
        return payload

    started = time.monotonic()
    # Cloudflare first; NVIDIA takes over if it fails, is slow or is out of quota.
    upstream, selected_model = await cloudflare_stream(
        client, messages, max_tokens, TEMPERATURE, voice
    )
    if upstream is None:
        upstream, selected_model, last_status, last_detail = await open_stream(
            client,
            candidates,
            build_payload,
            VOICE_HEDGE_DELAY if voice else HEDGE_DELAY,
        )
    log.info(
        "model=%s mode=%s tier=%s first_byte=%.2fs",
        selected_model, req.mode, tier, time.monotonic() - started,
    )

    # ==================================================
    # ALL MODELS FAILED
    # ==================================================
    if upstream is None:
        return JSONResponse(
            status_code=last_status,
            content={
                "detail": last_detail,
                "tier": tier,
                "message": "Nith AI could not obtain a response from NVIDIA."
            }
        )

    # ==================================================
    # STREAMING RESPONSE
    # Chunks are relayed unchanged. The only addition is one extra SSE event placed
    # just before `data: [DONE]` (or at the end) containing the verified Sources list
    # or the "Not verified" warning - built by the backend, not by the model.
    # ==================================================

    def footer_event(answer: str) -> bytes:
        if voice:
            return b""   # nothing to read aloud / show for the voice assistant
        footer = ws.build_footer(plan, outcome, answer)
        if not footer:
            return b""
        chunk = {
            "id": "nithai-footer",
            "object": "chat.completion.chunk",
            "choices": [
                {
                    "index": 0,
                    "delta": {"content": footer},
                    "finish_reason": None,
                }
            ],
        }
        return b"data: " + json.dumps(chunk, ensure_ascii=False).encode("utf-8") + b"\n\n"

    async def relay():

        buffer = b""
        answer_parts: list[str] = []
        footer_sent = False

        def inspect(line: bytes) -> bool:
            """Collect answer text from a data line. Returns True for [DONE]."""
            if not line.startswith(b"data:"):
                return False
            payload = line[5:].strip()
            if payload == b"[DONE]":
                return True
            try:
                data = json.loads(payload)
                delta = (data.get("choices") or [{}])[0].get("delta") or {}
                text = delta.get("content")
                if isinstance(text, str):
                    answer_parts.append(text)
            except (ValueError, AttributeError, IndexError, TypeError):
                pass
            return False

        try:

            async for chunk in upstream.aiter_raw():

                buffer += chunk

                while b"\n" in buffer:
                    raw_line, buffer = buffer.split(b"\n", 1)
                    line = raw_line.rstrip(b"\r")

                    if inspect(line) and not footer_sent:
                        footer_sent = True
                        yield footer_event("".join(answer_parts))

                    yield raw_line + b"\n"

            if buffer:
                if inspect(buffer.rstrip(b"\r")) and not footer_sent:
                    footer_sent = True
                    yield footer_event("".join(answer_parts))
                yield buffer

            if not footer_sent:
                footer_sent = True
                event = footer_event("".join(answer_parts))
                if event:
                    yield event

        except httpx.HTTPError:

            yield (
                b'data: {"error":"The connection was interrupted. Please try again."}\n\n'
            )

        finally:

            await upstream.aclose()

    return StreamingResponse(
        relay(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "X-NithAI-Tier": tier,
            "X-NithAI-Model": selected_model,
            "X-NithAI-Search": outcome.status,
            "X-NithAI-Search-Results": str(len(outcome.results)),
        }
    )
