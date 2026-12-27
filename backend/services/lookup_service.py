"""Provider-independent lexical prompt, validation and example generation."""

from __future__ import annotations

import json
import os
import re
import time
import unicodedata
from pathlib import Path

from pydantic import ValidationError

try:
    from ..models import DEFAULT_EXAMPLE_LABELS, LookupSenseResponse
    from ..providers import ProviderError, configured_provider
except ImportError:  # pragma: no cover - backend run as a script
    from models import DEFAULT_EXAMPLE_LABELS, LookupSenseResponse  # type: ignore[no-redef]
    from providers import ProviderError, configured_provider  # type: ignore[no-redef]

SHARED_DIR = Path(__file__).resolve().parents[2] / "shared"
SYSTEM_PROMPT_TEMPLATE = (SHARED_DIR / "lookup-prompt.txt").read_text(encoding="utf-8")
LOOKUP_SCHEMA = json.loads((SHARED_DIR / "lookup-schema.json").read_text(encoding="utf-8"))
TARGET_LANGUAGE_NAMES = {
    "en": "English", "nl": "Dutch", "de": "German", "fr": "French", "es": "Spanish",
    "it": "Italian", "pt": "Portuguese", "ar": "Arabic", "zh": "Chinese", "ru": "Russian",
}


def get_model_name() -> str:
    try:
        return configured_provider(require_key=False)[0].model
    except ProviderError:
        return (os.getenv("AI_MODEL") or "").strip()


def is_configured() -> bool:
    try:
        configured_provider()
        return True
    except ProviderError:
        return False


def effective_generation_settings() -> tuple[int, float, str]:
    raw_tokens = os.getenv("AI_MAX_TOKENS") or os.getenv("GROQ_MAX_TOKENS") or "2048"
    raw_temperature = os.getenv("AI_TEMPERATURE") or os.getenv("GROQ_TEMPERATURE") or "0.4"
    try:
        tokens = max(400, min(int(raw_tokens), 4096))
    except ValueError:
        tokens = 2048
    try:
        temperature = max(0.0, min(float(raw_temperature), 2.0))
    except ValueError:
        temperature = 0.4
    return tokens, temperature, "low"


def _build_corrective_prompt(reason: str) -> str:
    cleaned = re.sub(r"\s+", " ", reason).strip()[:240]
    return (f"Your previous answer could not be used: {cleaned}. Return corrected JSON only. "
            "Include source_language as the lowercase ISO 639-1 two-letter code of the source language.")


def _parse_and_validate(content: str, word: str, expected_count: int) -> LookupSenseResponse:
    text = content.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    payload = json.loads(text)
    parsed = LookupSenseResponse.model_validate(payload)
    return _validate_examples(parsed, original_sentence="", expected_count=expected_count, selected_word=word)


def _validate_examples(parsed: LookupSenseResponse, *, original_sentence: str,
                       expected_count: int = 5, selected_word: str = "") -> LookupSenseResponse:
    if len(parsed.examples) != expected_count:
        raise ValueError(f"expected {expected_count} examples")
    if parsed.lexical.candidate_id is not None:
        raise ValueError("unverified dictionary candidate")
    selected = unicodedata.normalize("NFC", selected_word.strip())
    unit = unicodedata.normalize("NFC", parsed.lexical.unit).casefold()
    lemma = unicodedata.normalize("NFC", parsed.lexical.lemma).casefold()
    if selected and parsed.lexical.unit_kind == "word" and unit not in (selected.casefold(), lemma):
        raise ValueError("lexical unit does not identify selected word")
    selected_tokens = selected.casefold().split()
    unit_tokens = unit.split()
    related_phrase = any(len(token) >= 3 and any(
        part == token or (len(part) >= 5 and len(token) >= 5 and part[:5] == token[:5])
        for part in unit_tokens) for token in selected_tokens)
    if (parsed.lexical.unit_kind != "word" and selected.casefold() not in unit and not related_phrase):
        raise ValueError("lexical unit does not contain selected text")
    parsed.lexical.provenance = "ai-generated"
    for index, example in enumerate(parsed.examples):
        if not example.label.strip():
            example.label = DEFAULT_EXAMPLE_LABELS[index]
    return parsed


def _retry_delay(value: str | None) -> float:
    if not value:
        return 0.25
    try:
        return max(0.0, min(float(value), 2.0))
    except ValueError:
        return 0.25


def generate_examples(word: str, sentence: str, target_lang: str, context: str = "",
                      example_count: int = 5, request_deadline: float | None = None) -> LookupSenseResponse:
    if example_count not in (2, 5) or target_lang not in TARGET_LANGUAGE_NAMES:
        raise ValueError("invalid lookup generation request")
    config, adapter = configured_provider()
    deadline = request_deadline if request_deadline is not None else time.monotonic() + 19.0
    max_tokens, temperature, reasoning_effort = effective_generation_settings()
    payload = {
        "word": word.strip(), "sentence": sentence.strip(), "target_language": TARGET_LANGUAGE_NAMES[target_lang],
        "target_language_code": target_lang, "example_count": example_count,
        "dictionary_candidates": [],
    }
    clean_context = context.strip()
    if clean_context and clean_context.strip("\u2026 ") not in sentence:
        payload["context"] = clean_context
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT_TEMPLATE},
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
    ]
    last_error = "invalid lexical response"
    for attempt in range(2):
        if deadline - time.monotonic() < 1:
            raise ProviderError("timeout", "Lookup deadline exceeded.", 504)
        try:
            completion = adapter.complete(
                config, messages=messages, schema=LOOKUP_SCHEMA, schema_name="lookup",
                max_tokens=min(4096, max_tokens + (1024 if attempt else 0)), deadline=deadline,
                temperature=temperature, reasoning_effort=reasoning_effort,
            )
        except ProviderError as error:
            if attempt == 0 and error.code in ("rate_limited", "provider_unreachable"):
                delay = _retry_delay(error.retry_after)
                if deadline - time.monotonic() > delay + 1:
                    time.sleep(delay)
                    continue
            raise
        if completion.refusal:
            raise ProviderError("generation_failed", "Provider refused the lookup.")
        if completion.finish_reason not in (None, "stop"):
            last_error = "the output did not finish normally"
        else:
            try:
                return _parse_and_validate(completion.content, word, example_count)
            except (ValueError, ValidationError, TypeError) as error:
                last_error = re.sub(r"\s+", " ", str(error)).strip()[:240]
        if attempt == 0:
            messages.append({"role": "user", "content": _build_corrective_prompt(last_error)})
    raise ProviderError("bad_response", "Provider returned invalid lexical examples.")
