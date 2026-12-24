"""Uses the MCP server the way Claude Code does. With all services running:

python examples/try_mcp.py <personal access token>
"""

import asyncio
import sys

import httpx2
from mcp import Client
from mcp.client.streamable_http import streamable_http_client


async def main(token: str) -> None:
    async with httpx2.AsyncClient(headers={"Authorization": f"Bearer {token}"}) as http:
        async with Client(streamable_http_client("http://127.0.0.1:8000/mcp", http_client=http)) as forge:

            async def use(tool: str, **arguments: object) -> dict:
                result = await forge.call_tool(tool, arguments)
                if result.is_error:
                    print(f"{tool}: refused: {result.content[0].text}")
                    return {}
                return result.structured_content

            tools = await forge.list_tools()
            print("tools:", ", ".join(tool.name for tool in tools.tools))

            task = await use(
                "create_task",
                project="CHK",
                title="Show unread chat count",
                acceptance_criteria="- Updates live\n- Clears when the room is read",
                priority="high",
            )
            print("created:", task)
            print("handoff:", await use("handoff", task=task["key"], assignee="meera", note="Reuse the badge"))
            await use("add_comment", task=task["key"], body="Ask me about the design", visibility="internal")
            await use("handoff", task=task["key"], assignee="Nobody")

            details = await use("get_task", task=task["key"])
            print("timeline:")
            for line in details["timeline"]:
                print("  ", line)


if len(sys.argv) != 2:
    raise SystemExit(__doc__)
asyncio.run(main(sys.argv[1]))
