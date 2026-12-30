# Built from the root of the repo:  docker build -f tracker/Dockerfile .

FROM bufbuild/buf:1.76.0 AS buf

FROM golang:1.26-alpine AS build
COPY --from=buf /usr/local/bin/buf /usr/local/bin/buf
WORKDIR /forge/tracker
# First only the list of packages. While it stays the same, Docker skips this step.
COPY tracker/go.mod tracker/go.sum ./
RUN go mod download
COPY contracts/proto ../contracts/proto
COPY tracker ./
RUN buf generate \
    && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ ./cmd/tracker ./cmd/seed

FROM alpine:3.23
COPY --from=build /out/ /usr/local/bin/
USER 10001
ENV TRACKER_ADDR=0.0.0.0:50052
EXPOSE 50052
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s CMD ["nc", "-z", "127.0.0.1", "50052"]
CMD ["tracker"]
