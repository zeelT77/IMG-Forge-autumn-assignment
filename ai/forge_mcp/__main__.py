"""Starts the server:  python -m forge_mcp"""

import os

from forge_mcp.server import server

server.run(
    "streamable-http",
    host=os.environ.get("MCP_HOST", "127.0.0.1"),
    port=int(os.environ.get("MCP_PORT", "8000")),
    # Every request stands alone, so the server can restart at any time.
    stateless_http=True,
    json_response=True,
)
