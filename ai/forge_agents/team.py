"""When the agents work: triage when a task is new, the others once every morning."""

import asyncio
import logging
import os
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import aio_pika
from forge.events.v1 import envelope_pb2, task_events_pb2
from forge.tracker.v1 import agent_pb2, project_pb2
from forge.tracker.v1 import tracker_service_pb2 as pb

from forge_agents import agents
from forge_agents.forge import Forge, ForgeError
from forge_agents.model import Model
from forge_agents.runs import run_agent

logger = logging.getLogger(__name__)

EXCHANGE = "forge.events"
QUEUE = "agents.new-tasks"
SAMPLE_DATA = "sample-data"  # set by tracker/cmd/seed: nobody needs advice about samples
TOO_OLD = timedelta(hours=6)  # after a long break, do not comment on everything at once
PAUSE_SECONDS = 10
NUDGE_AGAIN_DAYS = 3


class Team:
    def __init__(self, forge: Forge, model: Model) -> None:
        self.forge, self.model = forge, model
        self.zone = ZoneInfo(os.environ.get("FORGE_TIME_ZONE") or "Asia/Kolkata")
        self.hour = int(os.environ.get("AGENTS_HOUR") or 9)

    def now(self) -> datetime:
        return datetime.now(self.zone)

    # ---- The three kinds of work ----

    async def triage(self, task_key: str, trigger: str, correlation_id: str = "") -> str:
        return await run_agent(
            self.forge,
            self.model,
            lambda run: agents.triage(run, task_key),
            agent="triage",
            trigger=trigger,
            project=task_key.rsplit("-", 1)[0],
            task=task_key,
            correlation_id=correlation_id,
        )

    async def standup(self, project_key: str, trigger: str) -> str:
        return await run_agent(
            self.forge,
            self.model,
            lambda run: agents.standup(run, project_key, self.now()),
            agent="standup",
            trigger=trigger,
            project=project_key,
        )

    async def nudge(self, project_key: str, trigger: str, *, everyone: bool = False) -> list[str]:
        """Nudges the tasks that need it most. One run for each task, so each can be checked."""
        recent = set() if everyone else await self._nudged_lately(project_key)
        waiting = await agents.to_nudge(self.forge, project_key, self.now())
        found = [(task, why) for task, why in waiting if task.key not in recent]
        results = []
        for task, why in found[: agents.MOST_NUDGES]:
            state = await run_agent(
                self.forge,
                self.model,
                lambda run, task=task, why=why: agents.nudge(run, task, why),
                agent="nudge",
                trigger=f"{trigger}:{task.key}",
                project=project_key,
                task=task.key,
            )
            results.append(f"{task.key} {state}")
        return results

    async def _nudged_lately(self, project_key: str) -> set[str]:
        request = pb.ListAgentRunsRequest(project_key=project_key, agent="nudge", limit=100)
        runs = (await self.forge.call("ListAgentRuns", request, str(uuid.uuid4()))).runs
        since = datetime.now(UTC) - timedelta(days=NUDGE_AGAIN_DAYS)
        return {
            run.task_key
            for run in runs
            if run.state == agent_pb2.AGENT_RUN_STATE_DONE and run.started_at.ToDatetime(tzinfo=UTC) > since
        }

    # ---- Every morning ----

    async def mornings(self) -> None:
        """Looks every minute if the morning work of today is done. Tracker remembers it,
        so a restart repeats nothing, and a late start catches up."""
        done = None
        while True:
            now = self.now()
            if now.hour >= self.hour and done != now.date():
                try:
                    await self._morning(f"{now:%Y-%m-%d}")
                    done = now.date()
                except ForgeError as error:
                    logger.warning("the morning work must wait: %s", error)
            await asyncio.sleep(60)

    async def _morning(self, day: str) -> None:
        response = await self.forge.call("ListProjects", pb.ListProjectsRequest(), str(uuid.uuid4()))
        for project in response.projects:
            if project.status == project_pb2.PROJECT_STATUS_ACTIVE:
                await self.standup(project.key, f"standup:{project.key}:{day}")
                await self.nudge(project.key, f"nudge:{day}")

    # ---- Every new task ----

    async def new_tasks(self) -> None:
        """Listens to RabbitMQ. The queue keeps the events while this program is off."""
        while True:
            try:
                await self._listen()
            except (OSError, aio_pika.exceptions.AMQPError) as error:
                logger.warning("cannot receive events now, trying again soon: %s", error)
            await asyncio.sleep(PAUSE_SECONDS)

    async def _listen(self) -> None:
        connection = await aio_pika.connect(
            host=os.environ.get("RABBITMQ_HOST", "127.0.0.1"),
            port=int(os.environ.get("RABBITMQ_PORT", "5672")),
            login=os.environ.get("RABBITMQ_USER", "forge"),
            password=os.environ["RABBITMQ_PASSWORD"],
        )
        async with connection:
            channel = await connection.channel()
            await channel.set_qos(prefetch_count=1)  # one after the other: free AI plans are slow
            exchange = await channel.declare_exchange(EXCHANGE, aio_pika.ExchangeType.TOPIC, durable=True)
            queue = await channel.declare_queue(QUEUE, durable=True)
            await queue.bind(exchange, "task.created")
            logger.info("listening to RabbitMQ, queue %s", QUEUE)
            async for message in queue:
                try:
                    await self.handle(message.body)
                    await message.ack()
                except ForgeError as error:  # Forge does not answer, so keep the event
                    logger.warning("the event must wait: %s", error)
                    await asyncio.sleep(PAUSE_SECONDS)
                    await message.nack(requeue=True)

    async def handle(self, body: bytes) -> str:
        envelope, event = envelope_pb2.EventEnvelope(), task_events_pb2.TaskEvent()
        try:
            envelope.ParseFromString(body)
            readable = envelope.payload.Unpack(event)
        except Exception:  # protobuf has its own kind of error
            readable = False
        if not readable:
            logger.error("dropped an event that cannot be read")
            return "unreadable"
        if envelope.correlation_id == SAMPLE_DATA:
            return "sample"
        if datetime.now(UTC) - envelope.occurred_at.ToDatetime(tzinfo=UTC) > TOO_OLD:
            return "too old"
        return await self.triage(event.task_key, envelope.event_id, envelope.correlation_id)

    async def work(self) -> None:
        async with asyncio.TaskGroup() as group:
            group.create_task(self.new_tasks())
            group.create_task(self.mornings())


def from_env() -> Team | str:
    """The team, or a sentence that says what is missing."""
    model, secret = Model.from_env(), os.environ.get("AGENT_TOKEN", "").strip()
    if model is None:
        return "AI_API_KEY is not set, so the agents are off. The rest of Forge works without them."
    if not secret:
        return "AGENT_TOKEN is not set, so the agents cannot log in."
    return Team(Forge(secret), model)


def by_hand() -> str:
    """A trigger for work that a person asked for, so it is always done."""
    return f"by-hand:{uuid.uuid4()}"
