"""Starts the agents:  python -m forge_agents

Or lets one of them work right now:
    python -m forge_agents standup CHK
    python -m forge_agents nudge CHK
    python -m forge_agents triage CHK-3
"""

import asyncio
import contextlib
import logging
import sys

import forge_mcp  # noqa: F401  (puts the generated code on the path)
from forge_agents import team
from forge_agents.forge import ForgeError


async def main(words: list[str]) -> int:
    crew = team.from_env()
    if isinstance(crew, str):
        print(crew, flush=True)
        if words:
            return 1
        await asyncio.Event().wait()  # do nothing until somebody stops us
    match words:
        case []:
            print(f"The agents are ready and use {', '.join(crew.model.names)}", flush=True)
            await crew.work()
        case ["standup", project]:
            print(await crew.standup(project.upper(), team.by_hand()))
        case ["nudge", project]:
            print(", ".join(await crew.nudge(project.upper(), team.by_hand(), everyone=True)) or "nobody needs a nudge")
        case ["triage", task]:
            print(await crew.triage(task.upper(), team.by_hand()))
        case _:
            print(__doc__)
            return 2
    return 0


logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logging.getLogger("aiormq").setLevel(logging.ERROR)
with contextlib.suppress(KeyboardInterrupt):
    try:
        sys.exit(asyncio.run(main(sys.argv[1:])))
    except ForgeError as error:
        sys.exit(str(error))
