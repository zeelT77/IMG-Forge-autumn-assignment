"""Asks an AI, and insists on an answer that our code can use.

Most AI services understand the same request ("chat completions", invented by
OpenAI). So changing to another one means changing three settings, not the code:

    AI_BASE_URL   e.g. https://generativelanguage.googleapis.com/v1beta/openai
    AI_API_KEY    the secret key. Never write it anywhere else
    AI_MODEL      e.g. gemini-3.8-flash. Several, with commas: if one is busy, the next one helps

This file uses only Python's own library, because the review on GitHub runs
without installing anything.
"""

import json
import logging
import os
import random
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai"
GEMINI_MODELS = "gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite"
ROUNDS = 4
LONGEST_WAIT = 60
WORTH_ANOTHER_TRY = {408, 429, 500, 502, 503, 504}
MEANINGS = {429: ", which means too many requests for now", 503: ", which means too busy for now"}


class ModelError(Exception):
    """The AI did not give a usable answer."""


@dataclass(frozen=True)
class Model:
    names: tuple[str, ...]  # the best one first
    url: str
    key: str = field(repr=False)  # so that it never appears in a log
    pause: float = 5
    timeout: float = 30

    @classmethod
    def from_env(cls) -> "Model | None":
        """None if there is no key: then Forge works without an AI."""
        key = os.environ.get("AI_API_KEY", "").strip()
        if not key:
            return None
        return cls(
            names=tuple(n.strip() for n in (os.environ.get("AI_MODEL") or "").split(",") if n.strip())
            or tuple(GEMINI_MODELS.split(",")),
            url=(os.environ.get("AI_BASE_URL", "").strip() or GEMINI).rstrip("/"),
            key=key,
        )

    def ask(self, instructions: str, question: str, schema: dict[str, Any]) -> tuple[dict[str, Any], str]:
        """Returns an object that fits the schema, and the name of the model that wrote it.
        Raises ModelError if there is none."""
        body: dict[str, Any] = {
            "messages": [
                {
                    "role": "system",
                    "content": f"{instructions}\n\nAnswer only with JSON that fits this schema:\n{json.dumps(schema)}",
                },
                {"role": "user", "content": question},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "answer", "strict": True, "schema": schema},
            },
        }
        problem = ""
        for _ in range(2):  # an AI sometimes needs a second chance
            text, name = self._send(body)
            try:
                answer = json.loads(_without_fence(text))
            except json.JSONDecodeError:
                problem = "it was not JSON"
                continue
            problem = _misfit(answer, schema)
            if not problem:
                return answer, name
        raise ModelError(f"the AI's answer could not be used: {problem}")

    def _send(self, body: dict[str, Any]) -> tuple[str, str]:
        """Returns the text and the name of the model that wrote it. If one model is too
        busy, it asks the next one at once. It waits only when none of them answered."""
        names, problem = list(self.names), ""
        for round_ in range(ROUNDS):
            wait = min(LONGEST_WAIT, self.pause * 2**round_) * random.uniform(0.8, 1.2)
            for name in tuple(names):
                try:
                    return self._request(name, body), name
                except urllib.error.HTTPError as error:
                    details = error.read(500).decode(errors="replace")
                    if error.code == 404 and len(names) > 1:  # this key cannot use that model
                        names.remove(name)
                        problem = f"the AI service does not know {name}"
                    elif error.code in WORTH_ANOTHER_TRY:
                        meaning = MEANINGS.get(error.code, "")
                        problem = f"the AI service answered {error.code} for {name}{meaning}"
                        asked_to_wait = error.headers.get("Retry-After", "")
                        if asked_to_wait.isdigit():
                            wait = min(LONGEST_WAIT, int(asked_to_wait))
                    else:
                        raise ModelError(f"the AI service answered {error.code}: {details}") from None
                except (KeyError, IndexError, TypeError, json.JSONDecodeError):
                    raise ModelError("the AI service sent something unexpected") from None
                except OSError as error:
                    if not _too_slow(error):  # no network, so another model does not help
                        problem = f"cannot reach the AI service: {error}"
                        break
                    problem = f"{name} did not answer within {self.timeout:g} s"
                logger.warning("%s", problem)
            if round_ < ROUNDS - 1:
                logger.warning("no answer yet (%s), trying again in %.0f s", problem, wait)
                time.sleep(wait)
        raise ModelError(problem)

    def _request(self, name: str, body: dict[str, Any]) -> str:
        request = urllib.request.Request(
            f"{self.url}/chat/completions",
            json.dumps({"model": name, **body}).encode(),
            {"Authorization": f"Bearer {self.key}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                answer = json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 400 and body.pop("response_format", None):
                return self._request(name, body)  # it does not know that setting. The text asks for JSON, too
            raise
        return answer["choices"][0]["message"]["content"] or ""


def _too_slow(error: OSError) -> bool:
    return isinstance(error, TimeoutError) or isinstance(getattr(error, "reason", None), TimeoutError)


def _without_fence(text: str) -> str:
    """Some models put ```json around their answer."""
    found = re.fullmatch(r"\s*```(?:json)?\s*(.*?)\s*```\s*", text, re.DOTALL)
    return found[1] if found else text


TYPES = {"object": dict, "array": list, "string": str, "integer": int}


def _misfit(value: Any, schema: dict[str, Any], where: str = "the answer") -> str:
    """Says what is wrong, or returns "". Knows only the parts of JSON Schema that we use."""
    if not isinstance(value, TYPES[schema["type"]]) or isinstance(value, bool):
        return f"{where} is not of type {schema['type']}"
    if "enum" in schema and value not in schema["enum"]:
        return f"{where} is {value!r}"
    if isinstance(value, dict):
        for name, part in schema["properties"].items():
            if name not in value:
                return f"{name} is missing"
            if problem := _misfit(value[name], part, name):
                return problem
    if isinstance(value, list):
        for item in value:
            if problem := _misfit(item, schema["items"], f"an item of {where}"):
                return problem
    return ""


def an_object(**properties: dict[str, Any]) -> dict[str, Any]:
    """A short way to write the schema of an object that needs all its parts."""
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def a_list(items: dict[str, Any]) -> dict[str, Any]:
    return {"type": "array", "items": items}


TEXT = {"type": "string"}
NUMBER = {"type": "integer"}
