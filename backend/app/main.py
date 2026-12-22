"""FastAPI application entry point."""

import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.call_routes import router as call_router
from app.api.review_routes import router as review_router
from app.api.routes import router
from app.config import get_settings
from app.db import engine
from app.rls import clear_rls_user_id

logger = logging.getLogger(__name__)


def _run_migrations() -> None:
    """Run Alembic migrations automatically at boot to keep database schema up to date."""
    try:
        from alembic.config import Config
        from alembic import command

        backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        project_root = os.path.dirname(backend_dir)
        ini_path = os.path.join(project_root, "alembic.ini")
        if os.path.exists(ini_path):
            cfg = Config(ini_path)
            command.upgrade(cfg, "head")
            logger.info("Database migrations applied successfully")
    except Exception as exc:
        logger.warning("Could not auto-run database migrations: %s", exc)


def _check_token_verification_configured() -> None:
    """Warn at boot when no key is available to verify access tokens.

    Without one, every authenticated request fails closed with a 401, so this
    surfaces the misconfiguration in the logs instead of as mystery logouts.
    """

    settings = get_settings()
    if not settings.supabase_url and not settings.supabase_hs256_secret:
        logger.error(
            "No access-token verification key is configured. Set SUPABASE_URL (for "
            "JWKS-signed ES256/RS256 tokens) or a genuine HS256 SUPABASE_JWT_SECRET. "
            "All authenticated requests will be rejected with 401 until this is fixed."
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    engine.dispose()
    _run_migrations()
    _check_token_verification_configured()
    yield


app = FastAPI(title="MyJourn API", version="0.1.0", lifespan=lifespan)


@app.middleware("http")
async def rls_context_cleanup_middleware(request, call_next):
    """Clear the RLS contextvar between requests and log unhandled failures.

    This sits inside CORSMiddleware on purpose. Starlette's default handler for
    an unhandled exception runs *outside* it, so the resulting 500 carries no
    CORS headers and a browser reports it as a missing Access-Control-Allow-
    Origin rather than as the server error it actually is. Converting it to a
    response here keeps the real status visible cross-origin.
    """

    clear_rls_user_id()
    try:
        return await call_next(request)
    except Exception:
        logger.exception("Unhandled error for %s %s", request.method, request.url.path)
        return JSONResponse(status_code=500, content={"detail": "Internal server error"})
    finally:
        clear_rls_user_id()


app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://.*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(router, prefix="/api")
app.include_router(call_router, prefix="/api")
app.include_router(review_router, prefix="/api")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
