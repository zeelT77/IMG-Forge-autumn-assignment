"""Calling Identity and Tracker over gRPC."""

import hashlib
import logging
import os
import time
import uuid
from functools import cache
from typing import Any

import grpc
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken, TokenVerifier
from mcp.server.mcpserver.exceptions import ToolError

from forge.identity.v1 import identity_service_pb2 as identity_pb
from forge.identity.v1.identity_service_pb2_grpc import IdentityServiceStub
from forge.tracker.v1.tracker_service_pb2_grpc import TrackerServiceStub

logger = logging.getLogger(__name__)
TIMEOUT_SECONDS = 10


# The connections are opened when first used, and then kept.
@cache
def identity() -> Any:
    target = os.environ.get("IDENTITY_TARGET", "127.0.0.1:50051")
    return IdentityServiceStub(grpc.aio.insecure_channel(target))


@cache
def tracker() -> Any:
    target = os.environ.get("TRACKER_TARGET", "127.0.0.1:50052")
    return TrackerServiceStub(grpc.aio.insecure_channel(target))


class PatVerifier(TokenVerifier):
    """Swaps the mentor's personal access token (PAT) for a short-lived one.

    The MCP library calls verify_token for every request. The short token is
    remembered until it expires, so Identity is asked once every few minutes.
    """

    def __init__(self) -> None:
        self._remembered: dict[str, AccessToken] = {}

    async def verify_token(self, token: str) -> AccessToken | None:
        now = time.time()
        self._remembered = {
            key: value for key, value in self._remembered.items() if (value.expires_at or 0) > now + 10
        }
        key = hashlib.sha256(token.encode()).hexdigest()  # do not keep the PAT itself
        if key in self._remembered:
            return self._remembered[key]

        request = identity_pb.ExchangePersonalAccessTokenRequest(secret=token)
        try:
            response = await identity().ExchangePersonalAccessToken(request, timeout=TIMEOUT_SECONDS)
        except grpc.aio.AioRpcError as error:
            if error.code() != grpc.StatusCode.UNAUTHENTICATED:
                logger.error("Identity could not check a token: %s", error.details())
            return None

        access = AccessToken(
            token=response.session.access_token,  # what we send to Tracker, not the PAT
            client_id="forge-pat",
            subject=response.session.member.member_id,
            scopes=list(response.scopes),
            expires_at=response.session.access_token_expires_at.seconds,
        )
        self._remembered[key] = access
        return access


async def ask_tracker(method: str, request: Any) -> Any:
    """Calls one Tracker rpc as the mentor. Tracker decides what they may do."""
    access = get_access_token()
    if access is None:
        raise ToolError("Not logged in to Forge.")
    correlation_id = str(uuid.uuid4())  # finds this call in the logs of the other services
    logger.info("%s correlation_id=%s", method, correlation_id)
    metadata = (("authorization", f"Bearer {access.token}"), ("x-correlation-id", correlation_id))
    try:
        return await getattr(tracker(), method)(request, metadata=metadata, timeout=TIMEOUT_SECONDS)
    except grpc.aio.AioRpcError as error:
        if error.code() in (grpc.StatusCode.UNAVAILABLE, grpc.StatusCode.DEADLINE_EXCEEDED):
            logger.error("Tracker did not answer: %s", error.details())
            raise ToolError("Forge's Tracker is not available right now.") from error
        # These messages are written for people, e.g. "only mentors can ...".
        raise ToolError(error.details() or "Tracker refused the request.") from error
