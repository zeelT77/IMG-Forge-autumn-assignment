"""Runs the real MCP server against a pretend Identity and Tracker, so these
tests need neither Docker nor the other services."""

import os
import socket
import subprocess
import sys
import time
from concurrent import futures
from contextlib import asynccontextmanager
from pathlib import Path

import grpc
import httpx2
import pytest
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

import forge_mcp  # noqa: F401  (puts gen/ on the path)
from forge.identity.v1 import identity_service_pb2 as identity_pb
from forge.identity.v1 import identity_service_pb2_grpc as identity_grpc
from forge.tracker.v1 import github_pb2, project_pb2, task_pb2
from forge.tracker.v1 import tracker_service_pb2 as pb
from forge.tracker.v1 import tracker_service_pb2_grpc as tracker_grpc

ROOT = Path(__file__).parent.parent


class FakeIdentity(identity_grpc.IdentityServiceServicer):
    """Accepts the PATs "pat-ravi" and "pat-meera"."""

    def __init__(self):
        self.exchanges = []

    def ExchangePersonalAccessToken(self, request, context):
        self.exchanges.append(request.secret)
        if request.secret not in ("pat-ravi", "pat-meera"):
            context.abort(grpc.StatusCode.UNAUTHENTICATED, "token is wrong, expired or revoked")
        name = request.secret.removeprefix("pat-")
        response = identity_pb.ExchangePersonalAccessTokenResponse(scopes=["tasks:read", "tasks:write"])
        response.session.access_token = f"short-{name}"
        response.session.access_token_expires_at.seconds = int(time.time()) + 300
        response.session.member.member_id = name
        return response


class FakeTracker(tracker_grpc.TrackerServiceServicer):
    """Knows one task, CHK-1, and remembers what it was asked."""

    def __init__(self):
        self.calls = []

    def _note(self, request, context):
        self.calls.append((type(request).__name__, request, dict(context.invocation_metadata())["authorization"]))

    def _task(self, **changes):
        return task_pb2.Task(
            **{
                "key": "CHK-1",
                "title": "Dark mode",
                "acceptance_criteria": "- A switch",
                "state": task_pb2.TASK_STATE_IN_REVIEW,
                "priority": task_pb2.TASK_PRIORITY_HIGH,
                "type": task_pb2.TASK_TYPE_FEATURE,
                "version": 3,
                "pull_requests": [
                    github_pb2.PullRequest(
                        number=12,
                        url="https://github.com/img/chakra/pull/12",
                        state=github_pb2.PULL_REQUEST_STATE_OPEN,
                        checks=[github_pb2.Check(name="CI", state=github_pb2.CHECK_STATE_FAILED)],
                    )
                ],
                **changes,
            }
        )

    def ListProjects(self, request, context):
        self._note(request, context)
        time.sleep(0.05)  # lets requests from two people overlap
        caller = dict(context.invocation_metadata())["authorization"].removeprefix("Bearer short-")
        return pb.ListProjectsResponse(projects=[project_pb2.Project(key="CHK", name=f"seen by {caller}")])

    def ListProjectMembers(self, request, context):
        developer, mentor = project_pb2.PROJECT_ROLE_DEVELOPER, project_pb2.PROJECT_ROLE_MENTOR
        people = [("1", "Ravi", mentor), ("2", "Meera K", developer), ("3", "Meera S", developer), ("4", "Omar", developer)]
        return pb.ListProjectMembersResponse(
            members=[
                pb.ProjectMember(person=project_pb2.Person(member_id=i, name=name), roles=[role])
                for i, name, role in people
            ]
        )

    def GetTask(self, request, context):
        if request.task != "CHK-1":
            context.abort(grpc.StatusCode.NOT_FOUND, f'no task "{request.task}"')
        response = pb.GetTaskResponse(task=self._task())
        response.timeline.add(type="handoff", data={"note": "Hi"}).to_person.name = "Omar"
        response.timeline.add(type="something_new", data={"x": "1"})
        return response

    def HandoffTask(self, request, context):
        self._note(request, context)
        return pb.HandoffTaskResponse(task=self._task(version=4))

    def UpdateTask(self, request, context):
        self._note(request, context)
        return pb.UpdateTaskResponse(task=self._task(version=5))

    def CreateTask(self, request, context):
        self._note(request, context)
        if not request.title:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, "title is required")
        return pb.CreateTaskResponse(task=self._task(state=task_pb2.TASK_STATE_BACKLOG))


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Forge:
    def __init__(self, port, identity, tracker):
        self.url = f"http://127.0.0.1:{port}/mcp"
        self.identity = identity
        self.tracker = tracker

    @asynccontextmanager
    async def connect(self, pat="pat-ravi"):
        async with httpx2.AsyncClient(headers={"Authorization": f"Bearer {pat}"}) as http:
            async with Client(streamable_http_client(self.url, http_client=http)) as client:
                yield client


@pytest.fixture
def forge():
    identity, tracker = FakeIdentity(), FakeTracker()
    backend = grpc.server(futures.ThreadPoolExecutor(max_workers=8))
    identity_grpc.add_IdentityServiceServicer_to_server(identity, backend)
    tracker_grpc.add_TrackerServiceServicer_to_server(tracker, backend)
    target = f"127.0.0.1:{backend.add_insecure_port('127.0.0.1:0')}"
    backend.start()

    port = free_port()
    env = {**os.environ, "IDENTITY_TARGET": target, "TRACKER_TARGET": target, "MCP_PORT": str(port)}
    process = subprocess.Popen([sys.executable, "-m", "forge_mcp"], cwd=ROOT, env=env)
    try:
        for _ in range(150):
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", port)) == 0:
                    break
            assert process.poll() is None, "the MCP server stopped"
            time.sleep(0.1)
        yield Forge(port, identity, tracker)
    finally:
        process.terminate()
        process.wait(timeout=10)
        backend.stop(None)
