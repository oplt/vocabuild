"""Transport for OpenAI-compatible chat-completion endpoints."""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import httpx

if TYPE_CHECKING:
    from . import ProviderConfig


@dataclass(frozen=True)
class Completion:
    content: str
    finish_reason: str | None
    refusal: str | None


class OpenAICompatibleAdapter:
    def __init__(self) -> None:
        self._http = httpx.Client(follow_redirects=False)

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
    ) -> Completion:
        from . import ProviderError

        remaining = deadline - time.monotonic()
        if remaining < 1:
            raise ProviderError("timeout", "Provider deadline exceeded.", 504)
        if self._http.is_closed:
            self._http = httpx.Client(follow_redirects=False)
        body: dict[str, Any] = {
            "model": config.model,
            "messages": messages,
            "stream": False,
            "temperature": temperature,
            config.capabilities.token_parameter: min(max_tokens, 4096),
        }
        mode = config.capabilities.structured_json
        if mode == "schema":
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": schema_name,
                    "strict": True,
                    "schema": schema,
                },
            }
        elif mode == "object":
            body["response_format"] = {"type": "json_object"}
        if config.capabilities.reasoning:
            body["reasoning_effort"] = reasoning_effort
            body["include_reasoning"] = False
        headers = {"Content-Type": "application/json"}
        if config.api_key:
            headers["Authorization"] = f"Bearer {config.api_key}"
        try:
            response = self._http.post(
                f"{config.endpoint}/chat/completions",
                json=body,
                headers=headers,
                timeout=min(9.0, remaining),
            )
        except httpx.TimeoutException as error:
            raise ProviderError("timeout", "Provider timed out.", 504) from error
        except httpx.HTTPError as error:
            raise ProviderError(
                "provider_unreachable", "Could not reach the provider."
            ) from error
        if response.status_code == 429:
            raise ProviderError(
                "rate_limited",
                "Provider rate limit reached.",
                429,
                response.headers.get("Retry-After"),
            )
        if response.status_code in (401, 403):
            raise ProviderError(
                "provider_auth_failed", "Provider rejected credentials.", 503
            )
        if response.status_code >= 500:
            raise ProviderError("provider_unreachable", "Provider is unavailable.")
        if response.status_code >= 400:
            raise ProviderError(
                "generation_failed",
                "Provider rejected the generation request.",
                retry_after=response.headers.get("Retry-After"),
                provider_status=response.status_code,
            )
        try:
            data = response.json()
            choice = data["choices"][0]
            message = choice["message"]
            content = message.get("content")
            if not isinstance(content, str) or not content.strip():
                raise ValueError("empty content")
            return Completion(
                content, choice.get("finish_reason"), message.get("refusal")
            )
        except (ValueError, KeyError, IndexError, TypeError, AttributeError) as error:
            raise ProviderError(
                "bad_response", "Provider returned an invalid response."
            ) from error

    def close(self) -> None:
        self._http.close()
