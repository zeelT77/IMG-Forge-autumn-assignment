# Built from the root of the repo:  docker build -f chat/Dockerfile .

FROM bufbuild/buf:1.76.0 AS buf

FROM node:24-trixie-slim AS build
COPY --from=buf /usr/local/bin/buf /usr/local/bin/buf
WORKDIR /forge/chat
COPY chat/package.json chat/package-lock.json ./
RUN npm ci
COPY contracts/proto ../contracts/proto
COPY chat ./
# Afterwards, the tools that were only needed for building go away.
RUN buf generate && npm prune --omit=dev

FROM node:24-trixie-slim
WORKDIR /forge/chat
COPY --from=build /forge/chat ./
USER node
ENV NODE_ENV=production CHAT_HOST=0.0.0.0
EXPOSE 8081
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8081/health').then((r) => process.exit(r.ok ? 0 : 1))"]
CMD ["node", "src/main.ts"]
