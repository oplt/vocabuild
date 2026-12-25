"""Vocabuild FastAPI backend.

Run from the ``backend`` directory with:

    uvicorn main:app --reload --port 8000

The module also supports ``uvicorn backend.main:app`` from the repository root.
"""

from __future__ import annotations

import hashlib
import logging
import os
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

# Load backend/.env before reading configuration. Existing environment
# variables (for example from Docker or a shell export) still take precedence.
load_dotenv(Path(__file__).with_name(".env"), override=False)

try:  # Works with both ``uvicorn main:app`` and ``uvicorn backend.main:app``.
    from .models import (
        DEFAULT_EXAMPLE_LABELS,
        Example,
        HealthResponse,
        LookupRequest,
        LookupResponse,
    )
    from .services import dictionary, groq_service
except ImportError:  # pragma: no cover - exercised by ``uvicorn main:app``
    from models import (  # type: ignore[no-redef]
        DEFAULT_EXAMPLE_LABELS,
        Example,
        HealthResponse,
        LookupRequest,
        LookupResponse,
    )
    from services import dictionary, groq_service  # type: ignore[no-redef]

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("vocabuild")

CACHE_MAX_ENTRIES = 500
DICTIONARY_BUDGET_SECONDS = 6.0
_dictionary_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="dictionary")
_dictionary_slots = threading.BoundedSemaphore(16)


def _submit_dictionary(word: str, language: str | None = None):
    if not _dictionary_slots.acquire(blocking=False):
        return None
    try:
        if language is None:
            future = _dictionary_pool.submit(dictionary.prefetch, word)
        else:
            future = _dictionary_pool.submit(dictionary.lookup_word, word, language)
    except BaseException:
        _dictionary_slots.release()
        raise
    future.add_done_callback(lambda _: _dictionary_slots.release())
    return future


_cache: "OrderedDict[str, LookupResponse]" = OrderedDict()
_cache_lock = threading.Lock()


def _cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS", "").strip()
    if raw == "*":
        return ["*"]
    return [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]


def _cache_key(word: str, sentence: str, target_lang: str, context: str = "") -> str:
    # The in-memory key intentionally follows the spec: word|hash(sentence)|lang.
    sentence_digest = hashlib.sha256(f"{sentence.strip()}\0{context.strip()}".encode("utf-8")).hexdigest()[:16]
    return f"{word.strip().casefold()}|{sentence_digest}|{target_lang}"


def _cache_get(key: str) -> LookupResponse | None:
    with _cache_lock:
        cached = _cache.get(key)
        if cached is None:
            return None
        _cache.move_to_end(key)
        return cached.model_copy(deep=True)


def _cache_set(key: str, response: LookupResponse) -> None:
    with _cache_lock:
        _cache[key] = response.model_copy(deep=True)
        _cache.move_to_end(key)
        while len(_cache) > CACHE_MAX_ENTRIES:
            _cache.popitem(last=False)


def clear_cache() -> None:
    """Drop all cached lookups (useful in tests)."""
    with _cache_lock:
        _cache.clear()


app = FastAPI(
    title="Vocabuild API",
    version="1.0.0",
    description=(
        "Local backend for the Vocabuild browser extension. Looks up words "
        "definitions on Wiktionary and asks Groq for five fresh, context-matched "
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
    summary="Check that the backend is up and whether Groq is configured",
)
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        groq_configured=groq_service.is_configured(),
        model=groq_service.get_model_name(),
    )


@app.post(
    "/lookup",
    response_model=LookupResponse,
    tags=["lookup"],
    summary="Look up a word and generate five context-matched examples",
)
def lookup(request: LookupRequest) -> LookupResponse:
    started_at = time.perf_counter()
    cache_key = _cache_key(
        request.word, request.sentence, request.target_lang, request.context
    )

    cached = _cache_get(cache_key)
    if cached is not None:
        logger.info(
            "lookup cache hit target_lang=%s elapsed_ms=%.0f",
            request.target_lang,
            (time.perf_counter() - started_at) * 1000,
        )
        return cached

    # 1) Start the dictionary lookup in the background so it runs alongside Groq.
    dictionary_future = _submit_dictionary(request.word)

    # 2) Generate the sense summary and five examples with Groq.
    try:
        generated = groq_service.generate_examples(
            request.word,
            request.sentence,
            request.target_lang,
            context=request.context,
        )
    except groq_service.GroqServiceError as error:
        if dictionary_future is not None:
            dictionary_future.cancel()
        logger.warning(
            "Groq lookup failed code=%s status=%s",
            error.code,
            error.status_code,
        )
        raise HTTPException(
            status_code=error.status_code,
            detail={"code": error.code, "message": error.message},
            headers=error.headers or None,
        ) from error

    # 3) Collect the best-effort dictionary data for the detected language.
    dictionary_ok = True
    try:
        remaining = DICTIONARY_BUDGET_SECONDS - (time.perf_counter() - started_at)
        if remaining <= 0:
            raise TimeoutError('Dictionary budget exhausted')
        if dictionary_future is not None:
            dictionary_future.result(timeout=remaining)
        remaining = DICTIONARY_BUDGET_SECONDS - (time.perf_counter() - started_at)
        if remaining <= 0:
            raise TimeoutError('Dictionary budget exhausted')
        dictionary_future = _submit_dictionary(request.word, generated.source_language)
        if dictionary_future is None:
            raise RuntimeError('Dictionary queue is full')
        meanings = dictionary_future.result(timeout=remaining)
    except Exception as error:  # noqa: BLE001 - keep the endpoint available
        if dictionary_future is not None:
            dictionary_future.cancel()
        logger.warning("Dictionary unavailable error_type=%s", type(error).__name__)
        meanings, dictionary_ok = [], False

    # Show the part of speech used in this sentence first.
    used_as = generated.part_of_speech.strip().casefold()
    meanings = sorted(meanings, key=lambda meaning: meaning.part_of_speech != used_as)

    response = LookupResponse(
        word=request.word,
        lemma=generated.lemma,
        language=generated.source_language,
        meanings=meanings,
        examples=[
            Example(
                sentence=example.sentence,
                translation=example.translation,
                label=example.label.strip() or DEFAULT_EXAMPLE_LABELS[index],
            )
            for index, example in enumerate(generated.examples[:5])
        ],
        sense_summary=generated.sense_summary,
        entry=generated.entry,
    )
    # Never cache a result that is incomplete because of a temporary outage.
    if dictionary_ok:
        _cache_set(cache_key, response)

    logger.info(
        "lookup complete target_lang=%s meanings=%d examples=%d elapsed_ms=%.0f",
        request.target_lang,
        len(response.meanings),
        len(response.examples),
        (time.perf_counter() - started_at) * 1000,
    )
    return response.model_copy(deep=True)
