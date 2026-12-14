"""
NITH AI - Multi-Model AI Backend
FastAPI + NVIDIA NIM

Features:
1. Four intelligence tiers
2. Automatic task classification
3. Priority-based model selection
4. Reserve model failover
5. Streaming responses
6. Model health monitoring
"""

import os
import httpx

from contextlib import asynccontextmanager
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from typing import List, Literal

from model_engine import (
    classify_task,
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

NVIDIA_API_KEY = os.getenv("NVIDIA_API_KEY", "").strip()

NVIDIA_BASE_URL = os.getenv(
    "NVIDIA_BASE_URL",
    "https://integrate.api.nvidia.com/v1"
).rstrip("/")

MAX_TOKENS = int(os.getenv("MAX_TOKENS", "4096"))
TEMPERATURE = float(os.getenv("TEMPERATURE", "0.6"))

# ==================================================
# OPTIONAL LIVE WEB SEARCH (SEARXNG)
# ==================================================

SEARXNG_URL = os.getenv("SEARXNG_URL", "").strip().rstrip("/")
WEB_SEARCH_ENABLED = os.getenv("WEB_SEARCH_ENABLED", "false").lower() in {
    "1", "true", "yes", "on"
}
WEB_SEARCH_MAX_RESULTS = max(
    1, min(int(os.getenv("WEB_SEARCH_MAX_RESULTS", "6")), 10)
)
WEB_SEARCH_TIMEOUT = max(2.0, float(os.getenv("WEB_SEARCH_TIMEOUT", "8")))

WEB_SEARCH_TRIGGERS = (
    "current", "currently", "latest", "today", "tonight", "this week",
    "this month", "this year", "recent", "right now", "as of", "updated",
    "breaking", "news", "who is the", "who's the", "who is",
    "chief minister", "cm of", "cm in", "cm for", "current cm",
    "prime minister", "pm of", "president of", "minister of",
    "governor of", "mayor of", "price today", "stock price",
    "exchange rate", "release date", "new version", "election result",
    "2026", "2025", "2024"
)


def should_search_web(query: str) -> bool:
    """Identify questions that are likely to need current information."""
    normalized = " ".join(query.lower().split())
    return bool(normalized) and any(
        trigger in normalized for trigger in WEB_SEARCH_TRIGGERS
    )


async def search_web(client: httpx.AsyncClient, query: str) -> list[dict]:
    """Retrieve organic results and infoboxes from SearXNG."""
    if not (WEB_SEARCH_ENABLED and SEARXNG_URL):
        return []

    try:
        response = await client.get(
            f"{SEARXNG_URL}/search",
            params={"q": query, "format": "json", "safesearch": 1},
            headers={"Accept": "application/json"},
            timeout=httpx.Timeout(
                WEB_SEARCH_TIMEOUT,
                connect=min(5.0, WEB_SEARCH_TIMEOUT)
            ),
        )
        response.raise_for_status()
        data = response.json()
    except (httpx.HTTPError, ValueError, TypeError):
        return []

    collected: list[dict] = []
    seen_urls: set[str] = set()

    for item in data.get("results", []) or []:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "").strip()
        if not url or url in seen_urls:
            continue
        seen_urls.add(url)
        collected.append({
            "title": str(item.get("title") or "Search result"),
            "url": url,
            "content": str(item.get("content") or item.get("snippet") or ""),
            "engine": str(item.get("engine") or ""),
        })
        if len(collected) >= WEB_SEARCH_MAX_RESULTS:
            break

    # SearXNG may return a useful infobox even when organic results are empty.
    if len(collected) < WEB_SEARCH_MAX_RESULTS:
        for item in data.get("infoboxes", []) or []:
            if not isinstance(item, dict):
                continue
            urls = item.get("urls") or []
            if not isinstance(urls, list):
                urls = []
            for source in urls:
                if not isinstance(source, dict):
                    continue
                url = str(source.get("url") or "").strip()
                if not url or url in seen_urls:
                    continue
                seen_urls.add(url)
                collected.append({
                    "title": str(source.get("title") or item.get("infobox") or "Reference"),
                    "url": url,
                    "content": str(item.get("content") or ""),
                    "engine": str(source.get("engine") or "infobox"),
                })
                if len(collected) >= WEB_SEARCH_MAX_RESULTS:
                    break
            if len(collected) >= WEB_SEARCH_MAX_RESULTS:
                break

    return collected


def add_web_context(messages: list[dict], query: str, results: list[dict]) -> None:
    """Add grounded search results and source URLs to the model conversation."""
    if not results:
        return

    lines = [
        "LIVE WEB SEARCH RESULTS",
        f"User question: {query}",
        "Use these results as current reference material. Do not invent facts.",
        "If sources disagree or are insufficient, say so. Cite relevant URLs inline.",
    ]
    for index, result in enumerate(results, start=1):
        lines.extend([
            f"{index}. {result['title']}",
            f"URL: {result['url']}",
            f"Details: {result['content'] or 'No description supplied.'}",
        ])

    context_message = {
        "role": "system",
        "content": "\n".join(lines),
    }

    # Keep the original system prompt first, followed by the live context.
    insert_at = 1 if messages and messages[0].get("role") == "system" else 0
    messages.insert(insert_at, context_message)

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
# HTTP CLIENT LIFECYCLE
# ==================================================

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

    yield

    await app.state.http_client.aclose()


# ==================================================
# FASTAPI APPLICATION
# ==================================================

app = FastAPI(
    title="Nith AI",
    description="Intelligent Multi-Model AI Assistant",
    version="2.0.0",
    lifespan=lifespan
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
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


# ==================================================
# ROOT ENDPOINT
# ==================================================

@app.get("/")
async def root():

    return {
        "name": "Nith AI",
        "status": "running",
        "version": "2.0.0",
        "message": "Nith AI backend is operational."
    }


# ==================================================
# HEALTH CHECK
# ==================================================

@app.get("/api/health")
async def health_check():

    tiers = configured_models()
    reserve = configured_reserve_models()

    return {
        "status": "ok",
        "key_configured": bool(NVIDIA_API_KEY),
        "web_search_enabled": bool(WEB_SEARCH_ENABLED and SEARXNG_URL),
        "web_search_provider": "searxng" if WEB_SEARCH_ENABLED and SEARXNG_URL else None,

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
                    "available": model_health.available(model.id)
                }
                for model in models
            ]
            for level, models in tiers.items()
        },

        "reserve": [
            {
                "id": model.id,
                "priority": model.priority,
                "available": model_health.available(model.id)
            }
            for model in reserve
        ]
    }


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

    # --------------------------------------------------
    # PREPARE MESSAGES
    # --------------------------------------------------

    messages = [
        message.model_dump()
        for message in req.messages
    ]

    if not any(message["role"] == "system" for message in messages):

        messages.insert(
            0,
            {
                "role": "system",
                "content": SYSTEM_PROMPT
            }
        )

    # --------------------------------------------------
    # OPTIONAL LIVE WEB SEARCH
    # --------------------------------------------------

    latest_user_message = next(
        (
            message["content"]
            for message in reversed(messages)
            if message.get("role") == "user"
        ),
        "",
    )

    if should_search_web(latest_user_message):
        search_results = await search_web(client=app.state.http_client, query=latest_user_message)
        add_web_context(messages, latest_user_message, search_results)

    # --------------------------------------------------
    # TASK CLASSIFICATION
    # --------------------------------------------------

    tier = classify_task(messages)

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
    # NVIDIA API HEADERS
    # --------------------------------------------------

    headers = {
        "Authorization": f"Bearer {NVIDIA_API_KEY}",
        "Accept": "text/event-stream",
        "Content-Type": "application/json"
    }

    client = app.state.http_client

    upstream = None
    selected_model = None

    last_status = 503
    last_detail = "All configured models are temporarily unavailable."

    # ==================================================
    # AUTOMATIC MODEL FAILOVER
    # ==================================================

    for model in chain:

        payload = {
            "model": model.id,
            "messages": messages,
            "stream": True,
            "max_tokens": MAX_TOKENS,
            "temperature": TEMPERATURE
        }

        try:

            request = client.build_request(
                "POST",
                f"{NVIDIA_BASE_URL}/chat/completions",
                json=payload,
                headers=headers
            )

            candidate = await client.send(
                request,
                stream=True
            )

        except httpx.HTTPError as exc:

            model_health.mark_unhealthy(model.id)

            last_status = 502
            last_detail = (
                f"Connection error with {model.id}: "
                f"{exc.__class__.__name__}"
            )

            continue

        # --------------------------------------------------
        # SUCCESSFUL MODEL
        # --------------------------------------------------

        if candidate.status_code == 200:

            upstream = candidate
            selected_model = model.id

            model_health.mark_healthy(model.id)

            break

        # --------------------------------------------------
        # FAILED MODEL
        # --------------------------------------------------

        status_code = candidate.status_code

        body = (
            await candidate.aread()
        ).decode("utf-8", "ignore")

        last_status = status_code
        last_detail = body[:500] or "NVIDIA API request failed."

        await candidate.aclose()

        # Retry another model for temporary or model-specific failures.
        if transient_status(status_code) or status_code in (400, 404, 422):

            cooldown = 45 if status_code == 429 else 30

            model_health.mark_unhealthy(
                model.id,
                cooldown
            )

            continue

        # Authentication and permission errors should stop failover.
        if status_code in (401, 403):
            break

        # Continue to the next configured model for other model-specific errors.
        continue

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
    # ==================================================

    async def relay():

        try:

            async for chunk in upstream.aiter_raw():
                yield chunk

        except httpx.HTTPError:

            yield (
                b'data: {"error":"Connection to NVIDIA was interrupted."}\n\n'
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
            "X-NithAI-Model": selected_model
        }
    )
