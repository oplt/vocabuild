"""Provider registry for optional backend generation."""

from __future__ import annotations

import ipaddress
import os
from dataclasses import dataclass
from typing import Literal, Protocol
from urllib.parse import urlparse

from .openai_compatible import Completion, OpenAICompatibleAdapter


@dataclass(frozen=True)
class ProviderCapabilities:
    structured_json: Literal["schema", "object", "none"]
    streaming: bool
    reasoning: bool
    token_parameter: str


@dataclass(frozen=True)
class ProviderConfig:
    provider: str
    endpoint: str
    model: str
    api_key: str
    capabilities: ProviderCapabilities

    @property
    def cache_identity(self) -> tuple[str, ...]:
        return (
            self.provider,
            self.endpoint,
            self.model,
            self.capabilities.structured_json,
            str(self.capabilities.streaming),
            str(self.capabilities.reasoning),
            self.capabilities.token_parameter,
        )


class ProviderError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = 502,
        retry_after: str | None = None,
        provider_status: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.retry_after = retry_after
        self.provider_status = provider_status


class ProviderAdapter(Protocol):
    def complete(
        self,
        config: ProviderConfig,
        *,
        messages: list[dict[str, str]],
        schema: dict,
        schema_name: str,
        max_tokens: int,
        deadline: float,
        reasoning_effort: str = "low",
        temperature: float = 0.4,
    ) -> Completion: ...

    def close(self) -> None: ...


GROQ_ENDPOINT = "https://api.groq.com/openai/v1"
LOCAL_ENDPOINT = "http://127.0.0.1:11434/v1"
DEFAULT_MODEL = "openai/gpt-oss-120b"

_adapter = OpenAICompatibleAdapter()
REGISTRY: dict[str, ProviderAdapter] = {
    "groq": _adapter,
    "local": _adapter,
    "openai": _adapter,
}


def configured_provider(
    *, require_key: bool = True
) -> tuple[ProviderConfig, ProviderAdapter]:
    provider = os.getenv("AI_PROVIDER", "groq").strip().lower()
    adapter = REGISTRY.get(provider)
    if adapter is None:
        raise ProviderError(
            "provider_unsupported", f"Provider {provider} has no adapter.", 400
        )
    defaults = {
        "groq": (GROQ_ENDPOINT, DEFAULT_MODEL),
        "local": (LOCAL_ENDPOINT, ""),
        "openai": ("https://api.openai.com/v1", ""),
    }
    default_endpoint, default_model = defaults[provider]
    endpoint = (
        (
            os.getenv("AI_BASE_URL")
            or (os.getenv("GROQ_BASE_URL") if provider == "groq" else "")
            or default_endpoint
        )
        .strip()
        .rstrip("/")
    )
    if (
        provider == "groq"
        and not os.getenv("AI_BASE_URL")
        and os.getenv("GROQ_BASE_URL")
        and not endpoint.endswith("/openai/v1")
    ):
        endpoint = f"{endpoint}/openai/v1"
    model = (
        os.getenv("AI_MODEL")
        or (os.getenv("GROQ_MODEL") if provider == "groq" else "")
        or default_model
    ).strip()
    api_key = (
        os.getenv("AI_API_KEY")
        or (os.getenv("GROQ_API_KEY") if provider == "groq" else "")
        or ""
    ).strip()
    parsed = urlparse(endpoint)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.netloc
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise ProviderError("invalid_request", "Invalid provider endpoint.", 400)
    if provider != "local" and parsed.scheme != "https":
        raise ProviderError(
            "invalid_request", "Hosted provider endpoint must use HTTPS.", 400
        )
    hostname = parsed.hostname or ""
    try:
        private_address = ipaddress.ip_address(hostname).is_private
    except ValueError:
        private_address = False
    if provider == "local" and not (
        hostname == "localhost" or hostname.endswith(".local") or private_address
    ):
        raise ProviderError(
            "invalid_request", "Local provider must use a loopback endpoint.", 400
        )
    if not model or len(model) > 200 or any(char.isspace() for char in model):
        raise ProviderError("invalid_model", "Invalid provider model.", 400)
    if provider != "local" and not api_key and require_key:
        raise ProviderError(
            "not_configured", "Provider API key is not configured.", 503
        )
    capabilities = ProviderCapabilities(
        structured_json="none"
        if provider == "local"
        else (
            "schema"
            if provider == "openai" or model.startswith("openai/gpt-oss")
            else "object"
        ),
        streaming=False,
        reasoning=provider == "groq" and model.startswith("openai/gpt-oss"),
        token_parameter="max_completion_tokens"
        if provider in ("groq", "openai")
        else "max_tokens",
    )
    return ProviderConfig(provider, endpoint, model, api_key, capabilities), adapter


def close_providers() -> None:
    for adapter in set(REGISTRY.values()):
        adapter.close()
