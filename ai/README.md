# ai (Python)

The MCP server that lets a mentor manage projects and tasks from Claude Code.
It has no database: it only calls Identity and Tracker. The agents come later.

```
generate.py              generates Python types from ../contracts/proto into gen/
forge_mcp/server.py      the tools, one function each
forge_mcp/services.py    checks tokens with Identity, and calls Tracker
forge_mcp/convert.py     turns Tracker's answers into small dictionaries
examples/try_mcp.py      uses the server the way Claude Code does
tests/                   run without Docker and without the other services
```

## Set up (once)

Keep the virtual environment outside OneDrive, because it has thousands of files.

```powershell
python -m venv "$env:LOCALAPPDATA\forge-ai-venv"
& "$env:LOCALAPPDATA\forge-ai-venv\Scripts\Activate.ps1"
pip install -r requirements-dev.txt
python generate.py    # again whenever a contract changes
```

## Run (from `ai/`, with the environment active)

```bash
python -m forge_mcp    # http://127.0.0.1:8000/mcp, needs Identity and Tracker
python -m pytest
```

## Connect Claude Code

```bash
cd ../identity
cargo run --example create_pat -- ravi@example.com forge-dev
```

This prints a personal access token (PAT) and the `claude mcp add` command.

## How a request is checked

1. Claude Code sends the PAT to this server.
2. The server swaps it at Identity for a token that lasts 5 minutes.
3. Tracker checks that token, its scopes and the mentor's role, as for any other request.

So a revoked PAT stops working within 5 minutes. No tool can approve a task.

## Settings

| Variable | Default |
|---|---|
| `MCP_HOST` | `127.0.0.1` |
| `MCP_PORT` | `8000` |
| `IDENTITY_TARGET` | `127.0.0.1:50051` |
| `TRACKER_TARGET` | `127.0.0.1:50052` |
