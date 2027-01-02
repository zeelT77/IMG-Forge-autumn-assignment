# ai (Python)

Two programs, and a script for GitHub. None of them has a database.

- **The MCP server** lets a mentor manage projects and tasks from Claude Code.
- **The agents** help the team by themselves: triage, standup and nudge.
- **The AI review** reads pull requests, in GitHub Actions.

```
generate.py              generates Python types from ../contracts/proto into gen/
forge_mcp/server.py      the tools, one function each
forge_mcp/services.py    checks tokens with Identity, and calls Tracker
forge_mcp/convert.py     turns Tracker's answers into small dictionaries
forge_agents/agents.py   the three agents: what they read, ask and write
forge_agents/team.py     when they work: on events and every morning
forge_agents/forge.py    logs in, and talks to Tracker and Chat
forge_agents/runs.py     logs every step of a run
forge_agents/model.py    asks the AI. Works with any service that understands "chat completions"
forge_agents/review.py   the AI review. Uses only Python's own library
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
python -m forge_agents # the agents, need also RabbitMQ and Chat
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

## The agents

| Agent | When | What it does |
|---|---|---|
| Triage | a task is created | Suggests type, priority and labels, and says what is unclear, in a comment that only mentors see |
| Standup | every morning | Writes in the project's chat what moved and what is stuck |
| Nudge | every morning | Mentions the assignee on a task that is late, blocked or quiet, with a next step |

They suggest, and people decide. All three are the member "Forge AI", and Tracker refuses when it tries
to change, assign or approve a task. Tracker keeps each step of each run (the input, the answer, the
time), and mentors see them on the page "AI agents".

## The AI review

`.github/workflows/ai-review.yml` runs `forge_agents/review.py` for each pull request that is not a draft.
The task's title and acceptance criteria are in a comment that Forge writes on the pull request.
The AI checks each criterion against the changed lines, and the answer appears on GitHub and in the
task's timeline. It only comments: a mentor approves in Forge.

On GitHub, under Settings, "Secrets and variables", "Actions", add the secret `AI_API_KEY`.

## Use another AI service

Change the settings, not the code: in `deploy/.env` for the agents, and on GitHub for the review.

| | `AI_BASE_URL` | `AI_MODEL` |
|---|---|---|
| Google Gemini (default) | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite` |
| Groq | `https://api.groq.com/openai/v1` | a model from its list |
| Ollama on this computer | `http://host.docker.internal:11434/v1` | a model you downloaded |

`AI_MODEL` can name several models, the best one first. If one is too busy (503), has reached its limit
(429) or is too slow, the next one is asked at once. "AI agents" shows which one answered.

The AI service receives the text of tasks and the changed code. Google may use what it receives with a
free key to improve its products, so do not put secrets into tasks.

## Settings

| Variable | Default |
|---|---|
| `MCP_HOST` | `127.0.0.1` |
| `MCP_PORT` | `8000` |
| `IDENTITY_TARGET` | `127.0.0.1:50051` |
| `TRACKER_TARGET` | `127.0.0.1:50052` |
| `CHAT_URL` | `ws://127.0.0.1:8081/api/chat` |
| `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` | as in the other services |
| `AGENT_TOKEN` | none. The same as at Identity |
| `AGENTS_HOUR` | `9`, when the morning work starts |
| `FORGE_TIME_ZONE` | `Asia/Kolkata` |
| `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` | no key, Gemini, and the three models above |
