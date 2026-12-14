# One container: web app + REST API + MCP for agents on port 3210.
#   docker build -t hatch .
#   docker run -p 3210:3210 -v hatch-data:/data hatch
FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY web ./web
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home /data app \
 && mkdir -p /data && chown app /data
COPY --from=build /src/target/release/hatch /usr/local/bin/hatch
ENV APP_SERVER_BIND=0.0.0.0:3210 \
    APP_SERVER_DATA_DIR=/data
USER app
VOLUME /data
EXPOSE 3210
ENTRYPOINT ["/usr/bin/tini", "--", "hatch"]
CMD ["serve"]
