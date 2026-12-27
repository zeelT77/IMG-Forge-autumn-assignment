import asyncio

import httpx2
import pytest
from mcp.server.mcpserver.exceptions import ToolError

from forge.tracker.v1 import task_pb2
from forge_mcp.convert import pick_member

PEOPLE = [{"id": "2", "name": "Meera K"}, {"id": "3", "name": "Meera S"}, {"id": "4", "name": "Omar"}]


def text(result) -> str:
    return result.content[0].text


@pytest.mark.parametrize(("wanted", "found"), [("omar", "4"), ("Meera K", "2"), ("  meera s ", "3"), ("3", "3"), ("om", "4")])
def test_pick_member(wanted, found):
    assert pick_member(PEOPLE, wanted)["id"] == found


@pytest.mark.parametrize("wanted", ["Meera", "Asha", "", " "])
def test_pick_member_never_guesses(wanted):
    with pytest.raises(ToolError):
        pick_member(PEOPLE, wanted)


def test_every_tool_from_the_assignment_exists(forge):
    async def run():
        async with forge.connect() as client:
            tools = {tool.name for tool in (await client.list_tools()).tools}
            prompts = {prompt.name for prompt in (await client.list_prompts()).prompts}
            return tools, prompts

    tools, prompts = asyncio.run(run())
    assert {"list_projects", "list_tasks", "my_tasks", "get_task", "search"} <= tools
    assert {"create_task", "update_task", "add_comment", "handoff"} <= tools
    assert not any("approve" in tool for tool in tools)  # approval is always a person
    assert prompts == {"review_task"}


def test_requests_without_a_valid_pat_are_refused(forge):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    for headers in ({}, {"Authorization": "Bearer wrong"}, {"Authorization": "pat-ravi"}):
        headers["Accept"] = "application/json, text/event-stream"
        assert httpx2.post(forge.url, json=body, headers=headers).status_code == 401


def test_two_people_at_once_keep_their_own_identity(forge):
    async def ask(pat):
        async with forge.connect(pat) as client:
            results = await asyncio.gather(*(client.call_tool("list_projects", {}) for _ in range(10)))
            return {result.structured_content["projects"][0]["name"] for result in results}

    async def run():
        return await asyncio.gather(ask("pat-ravi"), ask("pat-meera"))

    assert asyncio.run(run()) == [{"seen by ravi"}, {"seen by meera"}]
    # The PAT is exchanged and then remembered. Tracker never sees it.
    assert len(forge.identity.exchanges) <= 10
    assert all(token.startswith("Bearer short-") for _, _, token in forge.tracker.calls)


def test_handoff_by_name(forge):
    async def run():
        async with forge.connect() as client:
            unclear = await client.call_tool("handoff", {"task": "CHK-1", "assignee": "Meera"})
            mentor = await client.call_tool("handoff", {"task": "CHK-1", "assignee": "Ravi"})
            good = await client.call_tool("handoff", {"task": "CHK-1", "assignee": "omar", "note": "Go", "version": 3})
            return unclear, mentor, good

    unclear, mentor, good = asyncio.run(run())
    assert unclear.is_error and "Meera K (2)" in text(unclear) and "Meera S (3)" in text(unclear)
    assert mentor.is_error  # Ravi is only a mentor
    assert good.structured_content["version"] == 4
    [(_, request, _)] = forge.tracker.calls  # the first two never reached Tracker
    assert (request.assignee_id, request.note, request.expected_version) == ("4", "Go", 3)


def test_update_sends_only_what_was_given(forge):
    async def run():
        async with forge.connect() as client:
            await client.call_tool("update_task", {"task": "CHK-1", "state": "todo", "description": ""})
            await client.call_tool("update_task", {"task": "CHK-1", "assignee": "Omar", "priority": "low", "version": 3})
            await client.call_tool("update_task", {"task": "CHK-1", "assignee": "Omar"})
            return await client.call_tool("update_task", {"task": "CHK-1", "state": "done"})

    refused = asyncio.run(run())
    assert refused.is_error  # done needs an approval
    first, handoff, second, only_handoff = [request for _, request, _ in forge.tracker.calls]
    assert first.state == task_pb2.TASK_STATE_TODO and first.HasField("description")
    assert not first.HasField("title") and not first.HasField("priority") and not first.HasField("expected_version")
    # The handoff made version 4, so the update that follows expects 4.
    assert (handoff.expected_version, second.expected_version) == (3, 4)
    assert only_handoff.DESCRIPTOR.name == "HandoffTaskRequest"


def test_reading_and_errors(forge):
    async def run():
        async with forge.connect() as client:
            task = await client.call_tool("get_task", {"task": "CHK-1"})
            missing = await client.call_tool("get_task", {"task": "CHK-9"})
            prompt = await client.get_prompt("review_task", {"task": "CHK-1"})
            return task.structured_content, missing, prompt.messages[0].content.text

    task, missing, prompt = asyncio.run(run())
    assert (task["state"], task["priority"], task["assignee"]) == ("in_review", "high", None)
    assert task["timeline"][0]["to"] == "Omar" and task["timeline"][0]["note"] == "Hi"
    assert task["timeline"][1]["type"] == "something_new"  # unknown types still show
    assert task["pull_requests"][0]["checks"] == {"CI": "failed"}
    assert "#12 (open): https://github.com/img/chakra/pull/12, checks: CI failed" in prompt
    assert missing.is_error and 'no task "CHK-9"' in text(missing)
    assert "Dark mode" in prompt and "- A switch" in prompt
