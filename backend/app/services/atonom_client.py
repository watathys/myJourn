"""Thin client for the parts of Atonom's Public API (beta) that Wren's calls use.

Reference: https://api.atonom.ai/openapi.json. Requests authenticate with the
X-Api-Key header; failures come back as RFC 9457 problem details.
"""

from __future__ import annotations

from typing import Any, Optional, Protocol

import httpx

DEFAULT_TIMEOUT_S = 30.0


class AtonomError(RuntimeError):
    """A failed Atonom request, carrying the problem details Atonom sent back."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(f"Atonom request failed ({status_code}): {message}")
        self.status_code = status_code
        self.message = message


class AtonomAPI(Protocol):
    """The calls the app makes, so tests and services can swap in a fake."""

    def update_cloud_employee(self, employee_id: str, changes: dict[str, Any]) -> dict: ...

    def start_outbound_call(self, employee_id: str, to_e164: str) -> None: ...

    def list_conversations(self, *, channel: str, limit: int = 20) -> list[dict]: ...

    def get_conversation(self, conversation_id: str) -> dict: ...


class AtonomClient:
    def __init__(
        self,
        api_key: str,
        base_url: str = "https://api.atonom.ai",
        *,
        transport: Optional[httpx.BaseTransport] = None,
        timeout_s: float = DEFAULT_TIMEOUT_S,
    ) -> None:
        if not api_key:
            raise ValueError("An Atonom API key is required")
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"),
            headers={"X-Api-Key": api_key, "Accept": "application/json"},
            timeout=timeout_s,
            transport=transport,
        )

    def close(self) -> None:
        self._http.close()

    # --- generic -------------------------------------------------------------

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        try:
            response = self._http.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise AtonomError(0, f"could not reach Atonom: {exc.__class__.__name__}") from exc
        if response.status_code >= 400:
            raise AtonomError(response.status_code, _problem_message(response))
        if not response.content:
            return None
        return response.json()

    # --- cloud employees -----------------------------------------------------

    def list_cloud_employees(self) -> list[dict]:
        return self._request("GET", "/beta/cloud-employees", params={"limit": 100})["items"]

    def create_cloud_employee(self, payload: dict[str, Any]) -> dict:
        return self._request("POST", "/beta/cloud-employees", json=payload)

    def update_cloud_employee(self, employee_id: str, changes: dict[str, Any]) -> dict:
        return self._request("PATCH", f"/beta/cloud-employees/{employee_id}", json=changes)

    def put_outbound_phone_channel(self, employee_id: str, settings: dict[str, Any]) -> dict:
        return self._request(
            "PUT", f"/beta/cloud-employees/{employee_id}/channels/outbound-phone", json=settings
        )

    def start_outbound_call(self, employee_id: str, to_e164: str) -> None:
        self._request(
            "POST",
            f"/beta/cloud-employees/{employee_id}/channels/outbound-phone/calls",
            json={"to_e164": to_e164},
        )

    # --- phone numbers -------------------------------------------------------

    def list_phone_numbers(self) -> list[dict]:
        return self._request("GET", "/beta/phone-numbers", params={"limit": 100})["items"]

    def buy_phone_number(self, area_code: str, name: str, employee_id: str) -> dict:
        """Purchase a phone number. Costs money: only for explicit setup, never the app."""

        return self._request(
            "POST",
            "/beta/phone-numbers",
            json={"area_code": area_code, "name": name, "outbound_cloud_employee_id": employee_id},
        )

    def assign_outbound_phone_number(self, phone_number_id: str, employee_id: str) -> dict:
        return self._request(
            "PATCH",
            f"/beta/phone-numbers/{phone_number_id}",
            json={"outbound_cloud_employee_id": employee_id},
        )

    # --- conversations -------------------------------------------------------

    def list_conversations(self, *, channel: str, limit: int = 20) -> list[dict]:
        params = {"channel": channel, "limit": limit, "include_channel_data": "true"}
        return self._request("GET", "/beta/conversations", params=params)["items"]

    def get_conversation(self, conversation_id: str) -> dict:
        params = {"include_transcript": "true", "include_channel_data": "true"}
        return self._request("GET", f"/beta/conversations/{conversation_id}", params=params)


def _problem_message(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return response.reason_phrase or "unknown error"
    if isinstance(body, dict):
        parts = [str(body[key]) for key in ("title", "detail") if body.get(key)]
        if parts:
            return " - ".join(parts)
    return response.reason_phrase or "unknown error"
