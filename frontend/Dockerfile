# The website and the door in front of everything (Caddy).
# Built from the root of the repo:  docker build -f frontend/Dockerfile .

FROM node:24-trixie-slim AS build
WORKDIR /forge/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend ./
RUN npm run build

FROM caddy:2-alpine
COPY deploy/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /forge/frontend/dist /srv
EXPOSE 80
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s \
    CMD ["wget", "-q", "--spider", "http://127.0.0.1:2019/config/"]
