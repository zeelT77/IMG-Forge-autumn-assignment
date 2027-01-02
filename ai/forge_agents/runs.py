"""Writes down what an agent does, step by step, so that people can check it."""

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from forge.tracker.v1 import agent_pb2
from forge.tracker.v1 import tracker_service_pb2 as pb

from forge_agents.forge import Forge
from forge_agents.model import Model, ModelError

logger = logging.getLogger(__name__)
LONGEST_TEXT = 4_000  # of one input or output in the log


class NothingToDo(Exception):
    """Ends a run early, without an error. The text says why."""


class Run:
    """One run of one agent. Everything it does goes through call, ask or say."""

    def __init__(self, forge: Forge, model: Model, trigger: str, correlation_id: str) -> None:
        self.forge, self.model = forge, model
        self.trigger, self.correlation_id = trigger, correlation_id
        self.steps: list[agent_pb2.AgentStep] = []
        self.answered_by = ""

    async def _step(self, name: str, shown: str, work: Awaitable[Any], show: Callable[[Any], str]) -> Any:
        step = agent_pb2.AgentStep(name=name, input=_short(shown))
        self.steps.append(step)
        start = time.monotonic()
        try:
            result = await work
            step.output = _short(show(result))
            return result
        except Exception as error:
            step.failed, step.output = True, _short(str(error))
            raise
        finally:
            step.milliseconds = round((time.monotonic() - start) * 1000)
            logger.info("step=%s failed=%s correlation_id=%s", name, step.failed, self.correlation_id)

    async def call(self, method: str, request: Any, show: Callable[[Any], str] = lambda _: "ok") -> Any:
        """Asks Tracker."""
        shown = " ".join(str(request).split())
        return await self._step(method, shown, self.forge.call(method, request, self.correlation_id), show)

    async def ask(self, instructions: str, question: str, schema: dict[str, Any]) -> dict[str, Any]:
        """Asks the AI. It runs in a thread, because it can take a minute."""
        self.answered_by = ", ".join(self.model.names)  # if none of them answers, this is who we asked
        work = asyncio.to_thread(self.model.ask, instructions, question, schema)
        answer, self.answered_by = await self._step(
            "ask_model", question, work, lambda found: json.dumps(found[0], ensure_ascii=False)
        )
        return answer

    async def say(self, project_key: str, text: str, message_id: uuid.UUID) -> None:
        """Writes into a chat room."""
        await self._step("say_in_chat", text, self.forge.say(project_key, text, message_id), lambda _: "ok")


async def run_agent(
    forge: Forge,
    model: Model,
    work: Callable[[Run], Awaitable[str]],
    *,
    agent: str,
    trigger: str,
    project: str,
    task: str = "",
    correlation_id: str = "",
) -> str:
    """Does the work once for each trigger. Returns what came out, as one word.

    Raises ForgeError only if Tracker does not answer at all: then nothing has
    happened yet, and the caller may try again.
    """
    correlation_id = correlation_id or str(uuid.uuid4())
    request = pb.StartAgentRunRequest(agent=agent, trigger_id=trigger, project_key=project, task_key=task)
    started = await forge.call("StartAgentRun", request, correlation_id)
    if started.already_done:
        return "already done"

    run = Run(forge, model, trigger, correlation_id)
    try:
        summary, state = await work(run), "done"
    except NothingToDo as reason:
        summary, state = str(reason), "skipped"
    except ModelError as error:  # not a mistake in our code, so the reason is enough
        summary, state = str(error), "failed"
    except Exception as error:
        logger.exception("%s failed, correlation_id=%s", agent, correlation_id)
        summary, state = str(error) or type(error).__name__, "failed"
    await forge.call(
        "FinishAgentRun",
        pb.FinishAgentRunRequest(
            run_id=started.run_id,
            state=agent_pb2.AgentRunState.Value(f"AGENT_RUN_STATE_{state.upper()}"),
            summary=_short(summary, 500),
            model=run.answered_by,
            steps=run.steps,
        ),
        correlation_id,
    )
    logger.info("%s %s %s: %s (correlation_id=%s)", agent, task or project, state, summary, correlation_id)
    return state


def _short(text: str, longest: int = LONGEST_TEXT) -> str:
    return text if len(text) <= longest else text[:longest] + "..."
