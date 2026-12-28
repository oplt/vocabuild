"""Vocabuild FastAPI backend.

Run from the ``backend`` directory with (loopback-only default):

    uvicorn main:app --reload --host 127.0.0.1 --port 8000

The module also supports ``uvicorn backend.main:app --host 127.0.0.1 --port 8000``
from the repository root.

Trust boundary: this optional backend is intended for loopback-only local use.
CORS is not authentication. If you expose it beyond ``127.0.0.1``, set
``BACKEND_API_KEY`` and put TLS, firewall rules, and rate limiting in front of it.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TypeVar

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware

# Load backend/.env before reading configuration. Existing environment
# variables (for example from Docker or a shell export) still take precedence.
load_dotenv(Path(__file__).with_name(".env"), override=False)

try:  # Works with both ``uvicorn main:app`` and ``uvicorn backend.main:app``.
    from . import log_events
    from .models import (
        DEFAULT_EXAMPLE_LABELS,
        Example,
        HealthResponse,
        LookupRequest,
        LookupResponse,
        Meaning,
        WordEntry,
    )
    from .providers import ProviderError, close_providers, configured_provider
    from .services import dictionary, lookup_service
    from .services.lookup_cache import LookupCache
except ImportError:  # pragma: no cover - exercised by ``uvicorn main:app``
    import log_events  # type: ignore[no-redef]
    from models import (  # type: ignore[no-redef]
        DEFAULT_EXAMPLE_LABELS,
        Example,
        HealthResponse,
        LookupRequest,
        LookupResponse,
        Meaning,
        WordEntry,
    )
    from providers import ProviderError, close_providers, configured_provider  # type: ignore[no-redef]
    from services import dictionary, lookup_service  # type: ignore[no-redef]
    from services.lookup_cache import LookupCache  # type: ignore[no-redef]

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("vocabuild")

LOOKUP_VERSIONS = json.loads(
    (
        Path(__file__).resolve().parent.parent / "shared" / "lookup-version.json"
    ).read_text(encoding="utf-8")
)

REQUEST_DEADLINE_SECONDS = 19.0
DICTIONARY_WAIT_SECONDS = 1.0
CACHE_TTL_SECONDS = 60 * 60
INCOMPLETE_CACHE_TTL_SECONDS = 30
_dictionary_pool: ThreadPoolExecutor | None = None
_dictionary_slots = threading.BoundedSemaphore(16)
_lookup_cache = LookupCache()
T = TypeVar("T")


def _submit_dictionary(
    word: str, language: str | None = None, deadline: float | None = None
):
    if not _dictionary_slots.acquire(blocking=False):
        return None
    try:
        pool = _dictionary_pool
        if pool is None:
            raise RuntimeError("Dictionary pool is closed")
        if language is None:
            future = pool.submit(dictionary.prefetch, word, deadline)
        else:
            future = pool.submit(dictionary.lookup_word, word, language, deadline)
    except BaseException:
        _dictionary_slots.release()
        raise
    future.add_done_callback(lambda _: _dictionary_slots.release())
    return future


def _cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS", "").strip()
    if raw == "*":
        return ["*"]
    return [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]


def _cache_key(
    word: str,
    sentence: str,
    target_lang: str,
    context: str = "",
    example_count: int = 5,
) -> str:
    config, _ = configured_provider(require_key=False)
    sentence_digest = hashlib.sha256(
        f"{sentence.strip()}\0{context.strip()}".encode()
    ).hexdigest()[:16]
    return json.dumps(
        (
            LOOKUP_VERSIONS["contractVersion"],
            LOOKUP_VERSIONS["promptVersion"],
            config.cache_identity,
            "examples-2-or-5",
            lookup_service.effective_generation_settings(),
            word.strip().casefold(),
            sentence_digest,
            target_lang,
            f"examples-{example_count}",
        ),
        ensure_ascii=False,
    )


def clear_cache() -> None:
    """Drop all cached lookups (useful in tests)."""
    _lookup_cache.clear()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _dictionary_pool
    dictionary.open_client()
    _dictionary_pool = ThreadPoolExecutor(
        max_workers=8, thread_name_prefix="dictionary"
    )
    try:
        yield
    finally:
        pool, _dictionary_pool = _dictionary_pool, None
        if pool is not None:
            shutdown = getattr(pool, "shutdown", None)
            if callable(shutdown):
                shutdown(wait=True, cancel_futures=True)
        dictionary.close_client()
        close_providers()


app = FastAPI(
    lifespan=lifespan,
    title="Vocabuild API",
    version="1.0.0",
    description=(
        "Optional backend for Vocabuild. Looks up word "
        "definitions on Wiktionary and asks the selected provider for context-matched "
        "example sentences with translations."
    ),
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    # Packed/unpacked Chromium extensions have an origin like
    # chrome-extension://<32 chars a-p>. Allow them even when CORS_ORIGINS is
    # restricted to specific web origins.
    allow_origin_regex=r"chrome-extension://[a-p]{32}",
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.get(
    "/health",
    response_model=HealthResponse,
    tags=["system"],
    summary="Check that the backend is up and whether generation is configured",
)
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        groq_configured=lookup_service.is_configured(),
        model=lookup_service.get_model_name(),
    )


def _require_lookup_auth(
    authorization: str | None = Header(default=None),
    x_api_key: str | None = Header(default=None),
) -> None:
    """Enforce optional server-side auth on POST /lookup when BACKEND_API_KEY is set."""
    expected = os.getenv("BACKEND_API_KEY", "").strip()
    if not expected:
        return
    candidate: str | None = None
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() == "bearer":
            candidate = value.strip() or None
    if candidate is None and x_api_key:
        candidate = x_api_key.strip() or None
    if candidate is None or not hmac.compare_digest(candidate, expected):
        raise HTTPException(
            status_code=401,
            detail={
                "code": "unauthorized",
                "message": "Invalid or missing backend API key.",
            },
            headers={"WWW-Authenticate": "Bearer"},
        )


@app.post(
    "/lookup",
    response_model=LookupResponse,
    tags=["lookup"],
    summary="Look up a word and generate context-matched examples",
    dependencies=[Depends(_require_lookup_auth)],
)
def lookup(request: LookupRequest) -> LookupResponse:
    started_at = time.monotonic()
    with log_events.correlation_context():
        log_events.log_event(
            "lookup_started",
            entry_point="main.lookup",
            status="started",
            target_language=request.target_lang,
        )
        try:
            response = _lookup(request)
        except HTTPException as error:
            detail = error.detail
            code = detail.get("code") if isinstance(detail, dict) else None
            log_events.log_event(
                "lookup_failed",
                entry_point="main.lookup",
                status="error",
                level="error",
                error_code=code if isinstance(code, str) else "http_error",
                http_status=error.status_code,
                duration_ms=(time.monotonic() - started_at) * 1000,
            )
            raise
        except Exception:
            log_events.log_event(
                "lookup_failed",
                entry_point="main.lookup",
                status="error",
                level="error",
                error_code="internal_error",
                http_status=500,
                duration_ms=(time.monotonic() - started_at) * 1000,
            )
            raise
        log_events.log_event(
            "lookup_succeeded",
            entry_point="main.lookup",
            status="success",
            target_language=request.target_lang,
            example_count=len(response.examples),
            meaning_count=len(response.meanings),
            duration_ms=(time.monotonic() - started_at) * 1000,
        )
        return response


def _lookup(request: LookupRequest) -> LookupResponse:
    started_at = time.monotonic()
    try:
        cache_key = _cache_key(
            request.word,
            request.sentence,
            request.target_lang,
            request.context,
            request.example_count,
        )
    except ProviderError as error:
        raise HTTPException(
            error.status_code, detail={"code": error.code, "message": error.message}
        ) from error
    try:
        return _lookup_cache.run(
            cache_key,
            lambda: _produce_lookup(request, started_at),
            wait_timeout=max(
                0.0, started_at + REQUEST_DEADLINE_SECONDS - time.monotonic()
            ),
        )
    except FutureTimeout as error:
        raise HTTPException(
            status_code=504,
            detail={"code": "timeout", "message": "Lookup deadline exceeded."},
        ) from error


def _wait_for_dictionary(future: Future[T], deadline: float, budget: float) -> T:
    if future.done():
        return future.result()
    remaining = min(budget, deadline - time.monotonic())
    if remaining <= 0:
        raise FutureTimeout("Dictionary wait budget exhausted")
    return future.result(timeout=remaining)


def _collect_dictionary(
    prefetch: Future | None,
    request: LookupRequest,
    source_language: str,
    lemma: str,
    deadline: float,
) -> list[Meaning]:
    if prefetch is None:
        raise RuntimeError("Dictionary queue is full")
    _wait_for_dictionary(prefetch, deadline, DICTIONARY_WAIT_SECONDS)
    enrichment_deadline = min(deadline, time.monotonic() + DICTIONARY_WAIT_SECONDS)

    def collect(query: str) -> list[Meaning]:
        future = _submit_dictionary(query, source_language, enrichment_deadline)
        if future is None:
            raise RuntimeError("Dictionary queue is full")
        try:
            return _wait_for_dictionary(
                future, enrichment_deadline, DICTIONARY_WAIT_SECONDS
            )
        except Exception:
            future.cancel()
            raise

    meanings = collect(request.word)
    if (
        not meanings
        and lemma.strip()
        and lemma.strip().casefold() != request.word.casefold()
    ):
        meanings = collect(lemma.strip())
    return meanings


def _produce_lookup(
    request: LookupRequest, started_at: float
) -> tuple[LookupResponse, float]:
    deadline = started_at + REQUEST_DEADLINE_SECONDS

    # 1) Start dictionary lookup alongside generation.
    dictionary_future = _submit_dictionary(request.word, deadline=deadline)

    # 2) Generate the sense summary and requested examples.
    try:
        generated = lookup_service.generate_examples(
            request.word,
            request.sentence,
            request.target_lang,
            context=request.context,
            example_count=request.example_count,
            request_deadline=deadline,
        )
    except ProviderError as error:
        if dictionary_future is not None:
            dictionary_future.cancel()
        logger.warning(
            "Provider lookup failed code=%s status=%s",
            error.code,
            error.status_code,
        )
        raise HTTPException(
            status_code=error.status_code,
            detail={"code": error.code, "message": error.message},
            headers={"Retry-After": error.retry_after} if error.retry_after else None,
        ) from error

    if time.monotonic() >= deadline:
        if dictionary_future is not None:
            dictionary_future.cancel()
        raise HTTPException(
            status_code=504,
            detail={"code": "timeout", "message": "Lookup deadline exceeded."},
        )

    # 3) Collect the best-effort dictionary data for the detected language.
    dictionary_ok = True
    try:
        meanings = _collect_dictionary(
            dictionary_future,
            request,
            generated.source_language,
            generated.lexical.lemma,
            deadline,
        )
    except Exception as error:  # noqa: BLE001 - keep the endpoint available
        if dictionary_future is not None:
            dictionary_future.cancel()
        logger.warning("Dictionary unavailable error_type=%s", type(error).__name__)
        log_events.log_event(
            "dictionary_lookup_failed",
            entry_point="main._produce_lookup",
            status="error",
            level="warning",
            error_code="deadline_exceeded"
            if isinstance(error, FutureTimeout)
            else "dictionary_unavailable",
            duration_ms=(time.monotonic() - started_at) * 1000,
        )
        meanings, dictionary_ok = [], False

    # Show the part of speech used in this sentence first.
    used_as = generated.lexical.part_of_speech.strip().casefold()
    meanings = sorted(meanings, key=lambda meaning: meaning.part_of_speech != used_as)

    response = LookupResponse(
        word=request.word,
        lemma=generated.lexical.lemma,
        language=generated.source_language,
        meanings=meanings,
        examples=[
            Example(
                sentence=example.sentence,
                translation=example.translation,
                label=example.label.strip() or DEFAULT_EXAMPLE_LABELS[index],
                tense=example.tense,
            )
            for index, example in enumerate(generated.examples[: request.example_count])
        ],
        sense_summary=generated.lexical.definition,
        senseNote=generated.sense_note,
        lexical=generated.lexical,
        contractVersion=LOOKUP_VERSIONS["contractVersion"],
        promptVersion=LOOKUP_VERSIONS["promptVersion"],
        enrichmentStatus="complete" if dictionary_ok else "incomplete",
        dictionaryRetryAt=None
        if dictionary_ok
        else time.time() + INCOMPLETE_CACHE_TTL_SECONDS,
        entry=WordEntry(
            part_of_speech=generated.lexical.part_of_speech,
            definition=generated.lexical.definition,
            equivalents=generated.lexical.equivalents,
            **generated.entry.model_dump(),
        ),
    )
    logger.info(
        "lookup complete target_lang=%s meanings=%d examples=%d elapsed_ms=%.0f",
        request.target_lang,
        len(response.meanings),
        len(response.examples),
        (time.monotonic() - started_at) * 1000,
    )
    ttl = INCOMPLETE_CACHE_TTL_SECONDS
    if dictionary_ok:
        ttl = (
            CACHE_TTL_SECONDS if meanings else dictionary.DICTIONARY_MISSING_TTL_SECONDS
        )
    return response, ttl
