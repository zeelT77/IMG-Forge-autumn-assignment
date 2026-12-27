"""Turning Tracker's messages into small dictionaries that are easy to read."""

from typing import Any

from mcp.server.mcpserver.exceptions import ToolError

from forge.tracker.v1 import activity_pb2, github_pb2, project_pb2, task_pb2


def enum_number(enum: Any, prefix: str, word: str) -> int:
    """("TASK_STATE", "in_review") -> the number of TASK_STATE_IN_REVIEW."""
    return enum.Value(f"{prefix}_{word.upper()}")


def enum_word(enum: Any, prefix: str, number: int) -> str:
    try:
        return enum.Name(number).removeprefix(f"{prefix}_").lower()
    except ValueError:  # a newer Tracker may know more values than we do
        return "unknown"


def project(p: project_pb2.Project) -> dict[str, Any]:
    result = {
        "key": p.key,
        "name": p.name,
        "description": p.description,
        "lead": p.lead.name,
        "status": enum_word(project_pb2.ProjectStatus, "PROJECT_STATUS", p.status),
    }
    if p.HasField("github_repo"):
        result["github_repo"] = p.github_repo
    return result


def member(m: Any) -> dict[str, Any]:
    roles = [enum_word(project_pb2.ProjectRole, "PROJECT_ROLE", role) for role in m.roles]
    return {"id": m.person.member_id, "name": m.person.name, "roles": roles}


def task(t: task_pb2.Task) -> dict[str, Any]:
    """The short form, for lists."""
    return {
        "key": t.key,
        "title": t.title,
        "state": enum_word(task_pb2.TaskState, "TASK_STATE", t.state),
        "priority": enum_word(task_pb2.TaskPriority, "TASK_PRIORITY", t.priority),
        "type": enum_word(task_pb2.TaskType, "TASK_TYPE", t.type),
        "assignee": t.assignee.name if t.HasField("assignee") else None,
        "version": t.version,
    }


def pull_request(p: github_pb2.PullRequest) -> dict[str, Any]:
    return {
        "number": p.number,
        "title": p.title,
        "url": p.url,
        "branch": p.branch,
        "author": p.author,
        "state": enum_word(github_pb2.PullRequestState, "PULL_REQUEST_STATE", p.state),
        "checks": {c.name: enum_word(github_pb2.CheckState, "CHECK_STATE", c.state) for c in p.checks},
    }


def comment(c: activity_pb2.Comment) -> dict[str, Any]:
    return {
        "author": c.author.name,
        "body": c.body,
        "visibility": enum_word(activity_pb2.CommentVisibility, "COMMENT_VISIBILITY", c.visibility),
        "at": c.created_at.ToJsonString(),
    }


def activity(a: activity_pb2.Activity) -> dict[str, Any]:
    result: dict[str, Any] = {"at": a.created_at.ToJsonString(), "type": a.type}
    if a.HasField("actor"):
        result["by"] = a.actor.name
    result.update(a.data)
    if a.HasField("from_person"):
        result["from"] = a.from_person.name
    if a.HasField("to_person"):
        result["to"] = a.to_person.name
    if a.HasField("link_url"):
        result["link"] = a.link_url
    return result


def task_details(response: Any) -> dict[str, Any]:
    """Everything about one task."""
    t = response.task
    return {
        **task(t),
        "description": t.description,
        "acceptance_criteria": t.acceptance_criteria,
        "created_by": t.created_by.name,
        "created_at": t.created_at.ToJsonString(),
        "updated_at": t.updated_at.ToJsonString(),
        "pull_requests": [pull_request(p) for p in t.pull_requests],
        "comments": [comment(c) for c in response.comments],
        "timeline": [activity(a) for a in response.timeline],
    }


def pick_member(members: list[dict[str, Any]], wanted: str) -> dict[str, Any]:
    """Finds a member by ID or name. Never guesses between two people."""
    text = wanted.strip().casefold()
    exact = [m for m in members if text in (m["id"], m["name"].casefold())]
    matches = exact or [m for m in members if text and text in m["name"].casefold()]
    if len(matches) == 1:
        return matches[0]
    if not matches:
        names = ", ".join(m["name"] for m in members) or "nobody"
        raise ToolError(f"Nobody called {wanted!r} can take this task. Developers of the project: {names}.")
    options = ", ".join(f"{m['name']} ({m['id']})" for m in matches)
    raise ToolError(f"{wanted!r} matches several people: {options}. Ask the mentor which one, then use the ID.")
