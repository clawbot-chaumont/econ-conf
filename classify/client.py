"""HTTP client for the Vercel AI Gateway OpenAI-compatible Decisions API."""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Self

import httpx

DEFAULT_BASE_URL = "https://ai-gateway.vercel.sh/v1"
DEFAULT_MODEL = "perplexity/pplx-decider-v1.3"
_RETRY_STATUS = {408, 409, 425, 429, 500, 502, 503, 504}


class DecisionError(RuntimeError):
    """Raised when a decision request fails or returns an unusable answer."""


@dataclass(frozen=True)
class Decision:
    answers: dict[str, dict]
    usage: dict
    model: str
    raw: dict


class DecisionClient:
    def __init__(
        self,
        api_key: str | None = None,
        base_url: str = DEFAULT_BASE_URL,
        model: str = DEFAULT_MODEL,
        timeout: float = 120.0,
        retries: int = 4,
        backoff: float = 2.0,
    ) -> None:
        self.api_key = api_key or os.environ.get("AI_GATEWAY_API_KEY", "")
        if not self.api_key:
            raise DecisionError(
                "AI_GATEWAY_API_KEY is not set (or pass --api-key / use --dry-run)."
            )
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.retries = max(1, retries)
        self.backoff = backoff
        self.total_usage = {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
        self._client = httpx.Client(timeout=timeout)

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def decide(self, state: dict, questions: list[dict]) -> Decision:
        payload = {
            "model": self.model,
            "input": [
                {
                    "role": "user",
                    "content": [
                        {"type": "input_text", "text": state["task"]},
                        {"type": "input_json", "data": state["data"]},
                    ],
                }
            ],
            "questions": questions,
        }
        response = self._post(payload)
        answers = response.get("answers")
        if not isinstance(answers, list):
            raise DecisionError(f"response has no answers list: {response!r}")
        by_name = {answer.get("name"): answer for answer in answers if answer.get("name")}
        missing = [q["name"] for q in questions if q["name"] not in by_name]
        if missing:
            raise DecisionError(f"missing answers for {len(missing)} questions: {missing[:5]}")
        usage = response.get("usage") or {}
        for key in self.total_usage:
            self.total_usage[key] += int(usage.get(key, 0) or 0)
        return Decision(
            answers=by_name,
            usage=usage,
            model=response.get("model", self.model),
            raw=response,
        )

    def _post(self, payload: dict) -> dict:
        url = f"{self.base_url}/decisions"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        last_error: Exception | None = None
        for attempt in range(1, self.retries + 1):
            try:
                response = self._client.post(url, headers=headers, json=payload)
            except httpx.HTTPError as error:
                last_error = error
            else:
                if response.status_code in _RETRY_STATUS:
                    last_error = DecisionError(
                        f"HTTP {response.status_code}: {response.text[:300]}"
                    )
                elif response.status_code >= 400:
                    raise DecisionError(
                        f"HTTP {response.status_code}: {response.text[:500]}"
                    )
                else:
                    return response.json()
            if attempt < self.retries:
                time.sleep(self.backoff ** attempt)
        raise DecisionError(f"decision request failed after {self.retries} attempts: {last_error}")
