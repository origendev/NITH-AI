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

SYSTEM_PROMPT = os.getenv(
    "SYSTEM_PROMPT",
    "You are Nith AI, a helpful, intelligent and friendly AI assistant. "
    "Provide accurate, clear and useful answers. "
    "Use Markdown formatting and fenced code blocks for code."
)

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

        if transient_status(status_code):

            cooldown = 45 if status_code == 429 else 20

            model_health.mark_unhealthy(
                model.id,
                cooldown
            )

            continue

        # Authentication errors and invalid requests
        # generally cannot be fixed by changing models.

        break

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