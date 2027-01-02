"""The agents and the review, against a pretend AI, a pretend Forge and a pretend GitHub."""

import asyncio
import json
import threading
import time
import urllib.error
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest
from forge.events.v1 import envelope_pb2, task_events_pb2
from forge.tracker.v1 import activity_pb2, agent_pb2, project_pb2, task_pb2
from forge.tracker.v1 import tracker_service_pb2 as pb

import forge_mcp  # noqa: F401  (puts gen/ on the path)
from forge_agents import agents, review
from forge_agents.forge import ForgeError
from forge_agents.model import TEXT, Model, ModelError, an_object
from forge_agents.team import Team

NOW = datetime(2027, 1, 2, 9, tzinfo=UTC)


class Web:
    """A web server that gives the prepared answers, and remembers the questions."""

    def __init__(self):
        self.answers = []  # (status, headers, body), the next one first
        self.asked = []
        web = self

        class Handler(BaseHTTPRequestHandler):
            def answer(self):
                size = int(self.headers.get("Content-Length", 0))
                body = json.loads(self.rfile.read(size)) if size else None
                web.asked.append(SimpleNamespace(path=self.path, headers=self.headers, body=body))
                status, headers, text = web.respond(self.path, body)
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(text if isinstance(text, bytes) else json.dumps(text).encode())

            do_GET = do_POST = answer

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def respond(self, path, body):
        return self.answers.pop(0)

    def says(self, answer, status=200, **headers):
        text = answer if isinstance(answer, str) else json.dumps(answer)
        body = {"choices": [{"message": {"content": text}}]} if status == 200 else {"error": text}
        self.answers.append((status, headers, body))


@pytest.fixture
def web():
    server = Web()
    yield server
    server.server.shutdown()


@pytest.fixture
def model(web):
    return Model(names=("test-1",), url=web.url, key="secret-key", pause=0.01)


SCHEMA = an_object(word=TEXT)


# ---- Asking the AI ----


def test_a_normal_answer(web, model):
    web.says({"word": "hi"})
    assert model.ask("Be nice", "Hello", SCHEMA) == ({"word": "hi"}, "test-1")
    asked = web.asked[0]
    assert asked.path == "/chat/completions"
    assert asked.headers["Authorization"] == "Bearer secret-key"
    assert asked.body["model"] == "test-1"
    assert asked.body["response_format"]["json_schema"]["schema"] == SCHEMA
    assert "secret-key" not in repr(model)


def test_it_waits_when_there_are_too_many_requests(web, model):
    web.says("slow down", status=429, **{"Retry-After": "0"})
    web.says("busy", status=503)
    web.says({"word": "hi"})
    assert model.ask("", "", SCHEMA)[0] == {"word": "hi"}
    for _ in range(5):
        web.says("slow down", status=429)
    with pytest.raises(ModelError, match="too many requests"):
        model.ask("", "", SCHEMA)


def test_another_model_helps_when_one_is_busy(web, model):
    model = replace(model, names=("best", "older", "small"), pause=60)  # it must not wait for this
    web.says("busy", status=503)
    web.says("never heard of it", status=404)
    web.says({"word": "hi"})
    assert model.ask("", "", SCHEMA) == ({"word": "hi"}, "small")
    assert [asked.body["model"] for asked in web.asked] == ["best", "older", "small"]


def test_too_slow_and_no_network(monkeypatch, model):
    model, asked = replace(model, names=("best", "older")), []
    problem = urllib.error.URLError("Name or service not known")

    def urlopen(request, timeout):
        asked.append(json.loads(request.data)["model"])
        raise problem

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    with pytest.raises(ModelError, match="Name or service not known"):
        model.ask("", "", SCHEMA)
    assert set(asked) == {"best"}  # without a network, no other model can help
    asked.clear()
    problem = TimeoutError("The read operation timed out")
    with pytest.raises(ModelError, match="older did not answer within 30 s"):
        model.ask("", "", SCHEMA)
    assert asked[:2] == ["best", "older"]


def test_a_wrong_key_is_not_tried_again(web, model):
    web.says("bad key", status=401)
    with pytest.raises(ModelError, match="401"):
        model.ask("", "", SCHEMA)
    assert len(web.asked) == 1


def test_a_service_without_response_format(web, model):
    web.says("unknown field", status=400)
    web.says('```json\n{"word": "hi"}\n```')
    assert model.ask("", "", SCHEMA)[0] == {"word": "hi"}
    assert "response_format" not in web.asked[1].body


def test_an_unusable_answer_gets_a_second_chance(web, model):
    web.says("I think...")
    web.says({"word": "hi"})
    assert model.ask("", "", SCHEMA)[0] == {"word": "hi"}
    web.says({"word": 5})
    web.says({"other": "x"})
    with pytest.raises(ModelError, match="word is missing"):
        model.ask("", "", SCHEMA)


def test_settings(monkeypatch):
    for name in ("AI_API_KEY", "AI_BASE_URL", "AI_MODEL"):
        monkeypatch.setenv(name, "")  # this is how Docker passes on a missing setting
    assert Model.from_env() is None
    monkeypatch.setenv("AI_API_KEY", "k")
    assert "googleapis" in Model.from_env().url
    monkeypatch.setenv("AI_BASE_URL", "https://api.groq.com/openai/v1/")
    monkeypatch.setenv("AI_MODEL", "other, more")
    assert (Model.from_env().url, Model.from_env().names) == ("https://api.groq.com/openai/v1", ("other", "more"))


# ---- The agents ----


def person(number, name):
    return project_pb2.Person(member_id=str(number), name=name)


def make_task(key, **changes):
    task = task_pb2.Task(
        **{"key": key, "title": f"Title of {key}", "state": task_pb2.TASK_STATE_IN_PROGRESS,
           "priority": task_pb2.TASK_PRIORITY_MEDIUM, "type": task_pb2.TASK_TYPE_FEATURE,
           "assignee": person(3, "Meera"), **changes}
    )  # fmt: skip
    if not task.HasField("updated_at"):
        task.updated_at.FromDatetime(NOW.replace(tzinfo=None))
    return task


class FakeForge:
    """Remembers what the agents do. Like Tracker, it finishes each trigger once."""

    def __init__(self):
        self.tasks = [make_task("CHK-1")]
        self.activities, self.comments, self.runs, self.chat = [], [], {}, []
        self.task_comments = []
        self.down = False

    async def call(self, method, request, correlation_id):
        if self.down:
            raise ForgeError("no answer")
        match method:
            case "StartAgentRun":
                done = self.runs.get(request.trigger_id)
                if done and done.state != agent_pb2.AGENT_RUN_STATE_FAILED:
                    return pb.StartAgentRunResponse(already_done=True)
                self.started = request
                return pb.StartAgentRunResponse(run_id="r")
            case "FinishAgentRun":
                self.runs[self.started.trigger_id] = request
                return pb.FinishAgentRunResponse()
            case "ListAgentRuns":
                runs = [
                    agent_pb2.AgentRun(task_key=trigger.rsplit(":", 1)[-1], state=run.state)
                    for trigger, run in self.runs.items()
                ]
                for run in runs:
                    run.started_at.GetCurrentTime()
                return pb.ListAgentRunsResponse(runs=runs)
            case "GetTask":
                task = next(t for t in self.tasks if t.key == request.task)
                return pb.GetTaskResponse(task=task, comments=self.task_comments)
            case "GetProject":
                return pb.GetProjectResponse(labels=[project_pb2.Label(name="Frontend")])
            case "ListTasks":
                return pb.ListTasksResponse(tasks=self.tasks)
            case "ListProjectActivity":
                return pb.ListProjectActivityResponse(activities=self.activities)
            case "AddComment":
                self.comments.append(request)
                return pb.AddCommentResponse()
        raise AssertionError(method)

    async def say(self, project_key, text, message_id):
        self.chat.append((project_key, text, message_id))


@pytest.fixture
def forge():
    return FakeForge()


@pytest.fixture
def team(forge, model):
    crew = Team(forge, model)
    crew.now = lambda: NOW
    return crew


TRIAGE = {
    "type": "bug",
    "priority": "high",
    "labels": ["frontend", "Invented"],
    "reason": "It is broken.",
    "missing": "",
}


def new_task(correlation_id="c1", minutes_ago=0):
    event = envelope_pb2.EventEnvelope(event_id="e1", type="task.created", correlation_id=correlation_id)
    event.occurred_at.FromDatetime((datetime.now(UTC) - timedelta(minutes=minutes_ago)).replace(tzinfo=None))
    event.payload.Pack(task_events_pb2.TaskEvent(task_key="CHK-1", project_key="CHK"))
    return event.SerializeToString()


def test_triage_suggests_and_writes_everything_down(web, forge, team):
    web.says(TRIAGE)
    assert asyncio.run(team.handle(new_task())) == "done"
    [comment] = forge.comments
    assert comment.visibility == activity_pb2.COMMENT_VISIBILITY_INTERNAL
    assert "**bug** (now feature)" in comment.body and "Frontend" in comment.body
    assert "Invented" not in comment.body  # not a label of this project
    run = forge.runs["e1"]
    assert [s.name for s in run.steps] == ["GetTask", "GetProject", "ask_model", "AddComment"]
    assert run.model == "test-1" and "It is broken" in run.steps[2].output
    # RabbitMQ may bring the same event again.
    assert asyncio.run(team.handle(new_task())) == "already done"
    assert len(forge.comments) == 1


def test_events_that_need_no_triage(forge, team):
    assert asyncio.run(team.handle(new_task("sample-data"))) == "sample"
    assert asyncio.run(team.handle(new_task(minutes_ago=60 * 7))) == "too old"
    assert asyncio.run(team.handle(b"\xff\xff nonsense")) == "unreadable"
    assert not forge.comments


def test_a_failure_is_written_down_too(web, forge, team):
    web.says("bad key", status=401)
    assert asyncio.run(team.handle(new_task())) == "failed"
    run = forge.runs["e1"]
    assert run.state == agent_pb2.AGENT_RUN_STATE_FAILED and run.steps[-1].failed and "401" in run.summary
    assert not forge.comments
    forge.down = True
    with pytest.raises(ForgeError):  # then the event goes back into the queue
        asyncio.run(team.handle(new_task()))


def happened(task, kind, **data):
    activity = activity_pb2.Activity(type=kind, actor=person(3, "Meera"), data=data)
    return pb.ProjectActivity(task_key=task, task_title="Dark mode", activity=activity)


def test_standup(web, forge, team):
    forge.activities = [happened("CHK-1", "state_changed", to="in_review")]
    forge.tasks.append(make_task("CHK-2", open_blockers=1))
    web.says({
        "moved": [{"task": "CHK-1", "text": "Meera sent dark mode to review."}, {"task": "CHK-9", "text": "Invented."}],
        "blocked": [{"task": "CHK-2", "text": "It waits for CHK-1."}],
    })  # fmt: skip
    assert asyncio.run(team.standup("CHK", "standup:CHK:2027-01-02")) == "done"
    [(room, text, _)] = forge.chat
    assert room == "CHK"
    assert text == (
        "Standup for 2 January\n\nMoved\n• CHK-1: Meera sent dark mode to review."
        "\n\nBlocked\n• CHK-2: It waits for CHK-1."
    )
    assert asyncio.run(team.standup("CHK", "standup:CHK:2027-01-02")) == "already done"


def test_a_quiet_day_needs_no_standup_and_no_ai(web, forge, team):
    assert asyncio.run(team.standup("CHK", "s")) == "skipped"
    assert not forge.chat and not web.asked


def test_who_needs_a_nudge():
    old = make_task("CHK-1")
    old.updated_at.FromDatetime((NOW - timedelta(days=4)).replace(tzinfo=None))
    late = make_task("CHK-2", due_date="2026-12-31")
    for task, expected in [
        (make_task("CHK-1"), ""),
        (old, "This task has not moved for 4 days."),
        (late, "This task was due on 31 December."),
        (make_task("CHK-1", due_date="2027-01-02"), ""),  # today is not too late
        (make_task("CHK-1", state=task_pb2.TASK_STATE_BLOCKED), "This task is blocked."),
        (make_task("CHK-1", due_date="2026-12-31", state=task_pb2.TASK_STATE_IN_REVIEW), ""),  # the mentor's turn
        (task_pb2.Task(key="CHK-1", state=task_pb2.TASK_STATE_TODO, due_date="2026-12-31"), ""),  # nobody has it
        (make_task("CHK-1", due_date="2026-12-31", assignee=project_pb2.Person(name="Omar", has_left=True)), ""),
    ]:
        assert agents.why_nudge(task, NOW) == expected


def test_nudge_is_public_mentions_the_developer_and_keeps_secrets(web, forge, team):
    forge.tasks = [make_task("CHK-1", due_date="2026-12-31"), make_task("CHK-2")]
    forge.task_comments = [
        activity_pb2.Comment(body="Hello", visibility=activity_pb2.COMMENT_VISIBILITY_PUBLIC),
        activity_pb2.Comment(body="Only for mentors", visibility=activity_pb2.COMMENT_VISIBILITY_INTERNAL),
    ]
    web.says({"next_step": "Open a draft pull request."})
    assert asyncio.run(team.nudge("CHK", "nudge:2027-01-02")) == ["CHK-1 done"]
    [comment] = forge.comments
    assert comment.visibility == activity_pb2.COMMENT_VISIBILITY_PUBLIC
    assert list(comment.mentioned_member_ids) == ["3"]
    assert comment.body == ("@Meera This task was due on 31 December. A possible next step: Open a draft pull request.")
    question = web.asked[0].body["messages"][1]["content"]
    assert "Hello" in question and "Only for mentors" not in question
    assert asyncio.run(team.nudge("CHK", "nudge:2027-01-03")) == []  # not every day


# ---- The review on GitHub ----

PATCH = "@@ -1,3 +1,4 @@\n a\n-b\n+B\n+new\n c\n\\ No newline at end of file"


def test_line_numbers():
    text, lines = review.with_line_numbers(PATCH)
    assert lines == {1, 2, 3, 4}
    assert "    3 +new" in text and "      -b" in text


def test_what_is_left_out():
    files = [
        {"filename": "a.py", "status": "modified", "patch": PATCH},
        {"filename": "web/package-lock.json", "status": "modified", "patch": PATCH},
        {"filename": "photo.png", "status": "added"},
        {"filename": "big.py", "status": "added", "patch": "@@ -0,0 +1 @@\n+" + "x" * 500},
    ]
    text, lines, left_out = review.describe(files, 400)
    assert list(lines) == ["a.py"] and left_out == ["photo.png", "big.py"]
    assert "package-lock" not in text


class PretendGitHub(Web):
    def __init__(self, comments, refuse_lines=False):
        super().__init__()
        self.comments, self.refuse_lines, self.reviews = comments, refuse_lines, []

    def respond(self, path, body):
        if "/chat/completions" in path:
            return self.answers.pop(0)
        if "/issues/12/comments" in path:
            return 200, {}, self.comments
        if "/pulls/12/files" in path:
            return 200, {}, [{"filename": "a.py", "status": "modified", "patch": PATCH}]
        if path.endswith("/pulls/12/reviews"):
            if self.refuse_lines and body["comments"]:
                return 422, {}, {"message": "line must be part of the diff"}
            self.reviews.append(body)
            return 200, {}, {"id": 1}
        raise AssertionError(path)


FORGE_COMMENT = {"user": {"type": "Bot"}, "body": review.BRIEF + "\n### CHK-1: Dark mode\n\n- A switch"}
ANSWER = {
    "summary": "Adds a switch. Ask @ravi.",
    "criteria": [{"text": "A switch", "met": "yes", "why": "It is in a.py"}],
    "notes": [
        {"file": "a.py", "line": 3, "kind": "bug", "text": "This fails."},
        {"file": "a.py", "line": 99, "kind": "risk", "text": "No such line."},
    ],
}


def run_review(monkeypatch, tmp_path, github):
    event = {
        "repository": {"full_name": "img/chakra"},
        "pull_request": {"number": 12, "title": "Dark mode", "head": {"sha": "abc"}},
    }
    (tmp_path / "event.json").write_text(json.dumps(event))
    for name, value in {
        "GITHUB_EVENT_PATH": str(tmp_path / "event.json"), "GITHUB_API_URL": github.url, "GITHUB_TOKEN": "t",
        "AI_API_KEY": "k", "AI_BASE_URL": github.url, "AI_MODEL": "test-1",
    }.items():  # fmt: skip
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(review, "WAIT_FOR_BRIEF_SECONDS", 0)
    monkeypatch.setattr(time, "sleep", lambda _: None)
    return review.main()


def test_the_review(monkeypatch, tmp_path):
    github = PretendGitHub([FORGE_COMMENT])
    github.says(ANSWER)
    assert run_review(monkeypatch, tmp_path, github) == 0
    [written] = github.reviews
    assert written["event"] == "COMMENT"  # it can never approve
    assert written["commit_id"] == "abc"
    assert written["comments"] == [{"path": "a.py", "line": 3, "side": "RIGHT", "body": "**Bug:** This fails."}]
    assert written["body"].startswith("## AI review\n")  # Forge's website looks for this
    assert "✅ A switch: It is in a.py" in written["body"] and "No such line" in written["body"]
    assert "@ravi" not in written["body"]  # nobody gets a message from the AI
    question = next(a for a in github.asked if "chat" in a.path).body["messages"][1]["content"]
    assert "- A switch" in question


def test_a_forged_task_is_ignored_and_bad_lines_do_no_harm(monkeypatch, tmp_path):
    forged = {**FORGE_COMMENT, "user": {"type": "User"}}
    github = PretendGitHub([forged], refuse_lines=True)
    github.says(ANSWER)
    assert run_review(monkeypatch, tmp_path, github) == 0
    [written] = github.reviews
    assert "I found no task from Forge" in written["body"] and "✅" not in written["body"]
    assert "`a.py` line 3: **Bug:** This fails." in written["body"]


def test_without_a_key_there_is_no_review(monkeypatch, capsys):
    monkeypatch.setenv("AI_API_KEY", "")
    assert review.main() == 0
    assert "no AI review" in capsys.readouterr().out
