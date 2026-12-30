# Built from the root of the repo:  docker build -f identity/Dockerfile .

# 1. A big image with the Rust compiler. It is thrown away afterwards.
FROM rust:1-slim-trixie AS build
WORKDIR /forge/identity
COPY contracts/proto ../contracts/proto
COPY identity ./
# The caches make the next build much faster.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/forge/identity/target \
    cargo build --release --locked --bin identity --example seed \
    && mkdir /out && cp target/release/identity target/release/examples/seed /out/

# 2. A small image with only the finished program.
FROM debian:trixie-slim
COPY --from=build /out/ /usr/local/bin/
# The signing key lives here, on a volume, so a new container keeps the same key.
RUN mkdir /keys && chown 10001 /keys
VOLUME /keys
# Not root: a mistake in the program then harms less.
USER 10001
ENV IDENTITY_ADDR=0.0.0.0:50051 IDENTITY_SIGNING_KEY_FILE=/keys/signing-key.pem
EXPOSE 50051
# Identity stops cleanly on Ctrl+C, so Docker sends the same signal.
STOPSIGNAL SIGINT
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s \
    CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/50051"]
CMD ["identity"]
