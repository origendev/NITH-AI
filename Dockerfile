# Combined image: runs SearXNG (internal only, not exposed to the internet)
# and the NITH AI FastAPI backend (the one public process) in a single container,
# so a single Render service replaces the two previous separate services.
#
# IMPORTANT (Render setup for this service):
#   - Dockerfile Path:            combined-backend/Dockerfile
#   - Docker Build Context Dir:   .   (repo root — needed so this Dockerfile can
#                                      COPY files from both NITH-AI/ and nithai-searxng/)
#   - Env vars: copy over every env var from the OLD "NITH AI Backend" service
#     (NVIDIA_API_KEY, NVIDIA_MODEL, ALLOWED_ORIGINS, etc.) unchanged.
#     Do NOT set SEARXNG_URL yourself — it's fixed below to the internal address.
#     SEARXNG_SECRET is optional (random key is auto-generated if unset, same as before).
#
# Nothing in NITH-AI/ or nithai-searxng/ was modified to make this work — this
# file only arranges for both of those unchanged programs to run as two
# processes inside one container.

FROM searxng/searxng:latest

# ---- SearXNG: identical config to the old nithai-searxng repo, just bound to
# localhost only now, since nothing outside this container needs to reach it ----
COPY nithai-searxng/settings.yml /etc/searxng/settings.yml

ENV SEARXNG_BIND_ADDRESS=127.0.0.1 \
    SEARXNG_PORT=10000 \
    GRANIAN_HOST=127.0.0.1 \
    GRANIAN_PORT=10000

# ---- Backend: same requirements.txt as the old NITH AI Backend service,
# installed into their own venv so they never collide with SearXNG's own
# Python packages inside this base image ----
RUN python3 -m venv /opt/backend-venv
COPY NITH-AI/nith-ai/backend/requirements.txt /app/backend/requirements.txt
RUN /opt/backend-venv/bin/pip install --no-cache-dir --upgrade pip \
 && /opt/backend-venv/bin/pip install --no-cache-dir -r /app/backend/requirements.txt

COPY NITH-AI/nith-ai/backend/ /app/backend/

# The backend now reaches SearXNG over localhost instead of a second Render
# service's public URL — this is the only behavior-affecting setting, and it
# replaces the SEARXNG_URL you used to set in the Render dashboard.
ENV SEARXNG_URL=http://127.0.0.1:10000

# Render routes exactly one public port per web service; that's the backend's.
# SearXNG's port 10000 is bound to 127.0.0.1 above, so it is never reachable
# from outside this container.
EXPOSE 8000

# tini (already in the base image) stays PID 1 so both processes get reaped
# correctly. We start SearXNG's own, unmodified entrypoint in the background,
# then exec the backend in the foreground as the service's main process.
ENTRYPOINT ["/sbin/tini", "--", "/bin/sh", "-c"]
CMD ["(/usr/local/searxng/dockerfiles/docker-entrypoint.sh -f > /proc/1/fd/1 2>/proc/1/fd/2 &) ; exec /opt/backend-venv/bin/uvicorn main:app --app-dir /app/backend --host 0.0.0.0 --port ${PORT:-8000}"]
