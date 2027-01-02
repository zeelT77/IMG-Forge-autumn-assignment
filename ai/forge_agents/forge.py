"""How the agents talk to Forge: to Tracker over gRPC, and to Chat like a browser.

They log in as the bot member "Forge AI". Its token allows only reading,
commenting and writing the log, and Tracker checks that, not this program.
"""

import json
import os
import uuid
from typing import Any

import grpc
from websockets.asyncio.client import connect

from forge_mcp.services import PatVerifier, tracker

TIMEOUT_SECONDS = 15


class ForgeError(Exception):
    """Forge refused something, or did not answer."""


class Forge:
    def __init__(self, secret: str) -> None:
        self._secret = secret
        self._verifier = PatVerifier()  # swaps the secret for a token that lasts 5 minutes

    async def _token(self) -> str:
        access = await self._verifier.verify_token(self._secret)
        if access is None:
            raise ForgeError("Identity did not accept AGENT_TOKEN. Is it the same for Identity and the agents?")
        return access.token

    async def call(self, method: str, request: Any, correlation_id: str) -> Any:
        metadata = (("authorization", f"Bearer {await self._token()}"), ("x-correlation-id", correlation_id))
        try:
            return await getattr(tracker(), method)(request, metadata=metadata, timeout=TIMEOUT_SECONDS)
        except grpc.aio.AioRpcError as error:
            raise ForgeError(f"{method}: {error.details()}") from error

    async def say(self, project_key: str, text: str, message_id: uuid.UUID) -> None:
        """Writes into the chat room of a project. The same message_id is saved only once."""
        url = os.environ.get("CHAT_URL", "ws://127.0.0.1:8081/api/chat")
        cookie = {"Cookie": f"forge_token={await self._token()}"}
        try:
            async with connect(url, additional_headers=cookie, proxy=None, open_timeout=TIMEOUT_SECONDS) as chat:

                async def ask(number: int, what: str, **body: Any) -> Any:
                    await chat.send(json.dumps({"id": number, "do": what, **body}))
                    async for text in chat:
                        answer = json.loads(text)
                        if answer.get("re") == number:
                            if "error" in answer:
                                raise ForgeError(f"Chat: {answer['error']['message']}")
                            return answer["ok"]
                    raise ForgeError("Chat closed the connection")

                opened = await ask(1, "open", kind="project", key=project_key)
                await ask(2, "send", roomId=opened["room"]["id"], text=text, clientId=str(message_id), mentions=[])
        except (OSError, TimeoutError) as error:
            raise ForgeError(f"cannot reach Chat: {error}") from error
