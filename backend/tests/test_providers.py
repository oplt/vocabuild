"""Provider routing, capability and credential-isolation tests."""

from __future__ import annotations

import json
import time

import httpx
import main
import pytest
from providers import ProviderError, configured_provider
from providers.openai_compatible import OpenAICompatibleAdapter


def test_local_provider_needs_no_key_and_never_uses_groq(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "local")
    monkeypatch.setenv("AI_MODEL", "local-model")
    monkeypatch.setenv("AI_BASE_URL", "http://127.0.0.1:1234/v1")
    monkeypatch.delenv("AI_API_KEY", raising=False)
    monkeypatch.setenv("GROQ_API_KEY", "hosted-secret")
    config, _ = configured_provider()
    assert config.api_key == ""
    assert config.endpoint == "http://127.0.0.1:1234/v1"
    assert config.capabilities.structured_json == "none"
    assert "hosted-secret" not in main._cache_key("bank", "De bank staat hier.", "en")


def test_unimplemented_format_is_rejected(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "anthropic")
    with pytest.raises(ProviderError) as caught:
        configured_provider()
    assert caught.value.code == "provider_unsupported"


def test_hosted_openai_capabilities_and_endpoint_validation(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "openai")
    monkeypatch.setenv("AI_MODEL", "gpt-test")
    monkeypatch.setenv("AI_API_KEY", "test-secret")
    monkeypatch.setenv("AI_BASE_URL", "https://example.com/v1")
    config, _ = configured_provider()
    assert config.capabilities.structured_json == "schema"
    assert config.capabilities.token_parameter == "max_completion_tokens"
    assert not config.capabilities.reasoning
    monkeypatch.setenv("AI_BASE_URL", "https://example.com/v1?redirect=hosted")
    with pytest.raises(ProviderError) as caught:
        configured_provider()
    assert caught.value.code == "invalid_request"


def test_capability_specific_body_and_optional_authorization(monkeypatch):
    captured: list[tuple[str, dict, str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(
            (
                str(request.url),
                json.loads(request.content),
                request.headers.get("Authorization"),
            )
        )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "{}"}, "finish_reason": "stop"}]},
        )

    adapter = OpenAICompatibleAdapter()
    adapter._http.close()
    adapter._http = httpx.Client(transport=httpx.MockTransport(handler))
    try:
        monkeypatch.setenv("AI_PROVIDER", "local")
        monkeypatch.setenv("AI_MODEL", "local-model")
        monkeypatch.setenv("AI_BASE_URL", "http://127.0.0.1:1234/v1")
        local, _ = configured_provider()
        adapter.complete(
            local,
            messages=[],
            schema={"type": "object"},
            schema_name="lookup",
            max_tokens=50,
            deadline=time.monotonic() + 10,
        )
        monkeypatch.setenv("AI_PROVIDER", "groq")
        monkeypatch.setenv("AI_MODEL", "openai/gpt-oss-120b")
        monkeypatch.setenv("AI_API_KEY", "test-secret")
        monkeypatch.setenv("AI_BASE_URL", "https://api.groq.com/openai/v1")
        groq, _ = configured_provider()
        adapter.complete(
            groq,
            messages=[],
            schema={"type": "object"},
            schema_name="lookup",
            max_tokens=50,
            deadline=time.monotonic() + 10,
        )
    finally:
        adapter.close()
    assert captured[0][0] == "http://127.0.0.1:1234/v1/chat/completions"
    assert captured[0][2] is None
    assert "response_format" not in captured[0][1]
    assert captured[0][1]["max_tokens"] == 50
    assert captured[1][2] == "Bearer test-secret"
    assert captured[1][1]["response_format"]["type"] == "json_schema"
    assert captured[1][1]["max_completion_tokens"] == 50
    assert captured[1][1]["reasoning_effort"] == "low"
    assert "test-secret" not in groq.cache_identity


def test_local_failure_is_reported_without_hosted_fallback(monkeypatch):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(503)

    adapter = OpenAICompatibleAdapter()
    adapter._http.close()
    adapter._http = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setenv("AI_PROVIDER", "local")
    monkeypatch.setenv("AI_MODEL", "local-model")
    monkeypatch.setenv("AI_BASE_URL", "http://127.0.0.1:1234/v1")
    config, _ = configured_provider()
    try:
        with pytest.raises(ProviderError) as caught:
            adapter.complete(
                config,
                messages=[],
                schema={},
                schema_name="lookup",
                max_tokens=20,
                deadline=time.monotonic() + 10,
            )
    finally:
        adapter.close()
    assert caught.value.code == "provider_unreachable"
    assert seen == ["http://127.0.0.1:1234/v1/chat/completions"]


def test_provider_http_400_preserves_retry_metadata(monkeypatch):
    adapter = OpenAICompatibleAdapter()
    adapter._http.close()
    adapter._http = httpx.Client(
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(400, headers={"Retry-After": "0"})
        )
    )
    monkeypatch.setenv("AI_PROVIDER", "local")
    monkeypatch.setenv("AI_MODEL", "local-model")
    monkeypatch.setenv("AI_BASE_URL", "http://127.0.0.1:1234/v1")
    config, _ = configured_provider()
    try:
        with pytest.raises(ProviderError) as caught:
            adapter.complete(
                config,
                messages=[],
                schema={},
                schema_name="lookup",
                max_tokens=20,
                deadline=time.monotonic() + 10,
            )
    finally:
        adapter.close()

    assert caught.value.status_code == 502
    assert getattr(caught.value, "provider_status", None) == 400
    assert caught.value.retry_after == "0"
