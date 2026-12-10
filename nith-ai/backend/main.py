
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
WEB_SEARCH_ENABLED = os.getenv("WEB_SEARCH_ENABLED", "false").lower() in {"1", "true", "yes", "on"}
WEB_SEARCH_MAX_RESULTS = max(1, min(int(os.getenv("WEB_SEARCH_MAX_RESULTS", "6")), 10))
WEB_SEARCH_TIMEOUT = float(os.getenv("WEB_SEARCH_TIMEOUT", "8"))

# Search only when the user's wording suggests that freshness matters.
# This avoids adding latency to ordinary coding, writing, and knowledge questions.
WEB_SEARCH_TRIGGERS = (
    "current", "currently", "latest", "today", "tonight", "this week",
    "this month", "this year", "recent", "right now", "as of", "updated",
    "breaking", "news", "who is the", "who's the", "present cm",
    "chief minister", "prime minister", "president of", "minister of",
    "price today", "stock price", "exchange rate", "release date",
    "new version", "2026", "2025", "2024"
)


def should_search_web(query: str) -> bool:
    """Return True for queries that are likely to require up-to-date information."""
    text = " ".join(query.lower().split())
    return bool(text) and any(term in text for term in WEB_SEARCH_TRIGGERS)


async def search_web(client: httpx.AsyncClient, query: str) -> list[dict]:
    """Fetch organic results (and useful infoboxes) from the configured SearXNG instance."""
    if not (WEB_SEARCH_ENABLED and SEARXNG_URL):
        return []

    try:
        response = await client.get(
            f"{SEARXNG_URL}/search",
            params={"q": query, "format": "json", "safesearch": 1},
            headers={"Accept": "application/json"},
            timeout=httpx.Timeout(WEB_SEARCH_TIMEOUT, connect=min(5.0, WEB_SEARCH_TIMEOUT)),
        )
        response.raise_for_status()
        data = response.json()
    except (httpx.HTTPError, ValueError, TypeError):
        return []

    collected: list[dict] = []
    seen_urls: set[str] = set()
