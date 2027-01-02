# Built from the root of the repo:  docker build -f ai/Dockerfile .

FROM python:3.13-slim-trixie AS build
WORKDIR /forge/ai
COPY ai/requirements.txt ai/requirements-dev.txt ./
RUN pip install --no-cache-dir -r requirements-dev.txt
COPY contracts/proto ../contracts/proto
COPY ai ./
RUN python generate.py

FROM python:3.13-slim-trixie
WORKDIR /forge/ai
COPY ai/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY ai/forge_mcp ./forge_mcp
COPY ai/forge_agents ./forge_agents
COPY --from=build /forge/ai/gen ./gen
USER 10001
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 MCP_HOST=0.0.0.0
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s \
    CMD ["python", "-c", "import socket; socket.create_connection(('127.0.0.1', 8000), 2)"]
CMD ["python", "-m", "forge_mcp"]
