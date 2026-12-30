# Built from the root of the repo:  docker build -f gateway/Dockerfile .

FROM bufbuild/buf:1.76.0 AS buf

FROM node:24-trixie-slim AS build
COPY --from=buf /usr/local/bin/buf /usr/local/bin/buf
WORKDIR /forge/gateway
COPY gateway/package.json gateway/package-lock.json ./
RUN npm ci
COPY contracts/proto ../contracts/proto
COPY gateway ./
# Afterwards, the tools that were only needed for building go away.
RUN buf generate && npm prune --omit=dev

FROM node:24-trixie-slim
WORKDIR /forge/gateway
COPY --from=build /forge/gateway ./
USER node
ENV NODE_ENV=production GATEWAY_HOST=0.0.0.0
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then((r) => process.exit(r.ok ? 0 : 1))"]
CMD ["node", "src/main.ts"]
