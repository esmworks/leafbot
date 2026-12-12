# syntax=docker/dockerfile:1
# The server image. The agent CLIs are not in it: they are installed into the data volume, so an image update
# keeps them and their logins.

FROM rust:1.96-trixie AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY apps/server apps/server
# Only its manifest is needed: it is a workspace member, but this image runs the server alone.
COPY apps/account apps/account
COPY apps/computer apps/computer
# One job at a time per crate keeps the build from taking the whole machine.
ARG JOBS=4
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -j ${JOBS} -p openrustbot-server -p openrustbot-computer \
    && install -m 0755 target/release/openrustbot-server /usr/local/bin/openrustbot-server \
    && install -m 0755 target/release/openrustbot-computer /usr/local/bin/orb-docker

# Trixie for its C library: the pinned codezal build needs glibc 2.39 or newer.
FROM debian:trixie-slim
ARG DEBIAN_FRONTEND=noninteractive
# The agents' shell tools: git, ripgrep and the usual commands a bot runs. Chromium is the bots' own browser (the
# `browser_*` tools), with fonts that draw Turkish, other scripts and emoji on the pages it reads and shows. poppler
# draws a PDF's pages for `pdf_read`, so a scanned page is read as a picture. libssl3t64 holds the libcrypto the
# server's SQLCipher encrypts the database file with; named so it stays when curl no longer brings it.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends \
       bash ca-certificates curl git less procps ripgrep tini unzip xz-utils poppler-utils libssl3t64 \
       chromium fonts-liberation fonts-noto-color-emoji fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*
# The server and the agents run as one user; the container is the boundary. Codezal, which runs its tools in its own
# process, is kept out of /data but for the chat's folders by Landlock, which needs no privilege here.
# /data starts empty (no shell profile files), so `restore` can fill a new volume.
RUN useradd --uid 1000 --user-group --home-dir /data --no-create-home --shell /bin/bash leafbot \
    && install -d -o leafbot -g leafbot -m 0700 /data /run/orb-computer
COPY --from=build /usr/local/bin/openrustbot-server /usr/local/bin/openrustbot-server
# The server's name while the product was named Leaf Bot, which an installer from then runs to link the server.
RUN ln -s openrustbot-server /usr/local/bin/leafbot-server
# The bots' computers: `orb-docker` takes the docker commands the server gives and hands them to the computer service
# (docker/computer.Dockerfile) through the socket in /run/orb-computer, a volume the two share. Without that service
# it answers that there is none, and bots browse with the Chromium above.
COPY --from=build /usr/local/bin/orb-docker /usr/local/bin/orb-docker
# Claude Code strips login secrets from the environment of a bot's commands, and keeps those commands in its sandbox,
# only through bubblewrap, which the container's default limits do not let run; without this it does not start. Codex's own sandbox needs it as well,
# and every command would fail in it. The container is the boundary, and the server passes the CLIs no secrets in
# their environment. Chromium's own sandbox needs user namespaces, which those limits refuse too, and a larger
# /dev/shm than the container's: the browser runs without both, inside the same boundary.
# The image gives its settings under the names they had while the product was named Leaf Bot, which the server takes
# only where the new name is not given (`protocol::env`): so a setting given to the container under either name wins
# over the image's own, as one given as LEAFBOT_* by a server set up then would not if these were OPENRUSTBOT_*.
ENV LANG=C.UTF-8 \
    LEAFBOT_BROWSER_SANDBOX=false \
    LEAFBOT_CLAUDE_ENV_SCRUB=false \
    LEAFBOT_CLAUDE_SANDBOX=false \
    LEAFBOT_CODEX_SANDBOX=false \
    LEAFBOT_DATA_DIR=/data \
    LEAFBOT_DRAIN_SECS=1500 \
    LEAFBOT_DOCKER=/usr/local/bin/orb-docker \
    LEAFBOT_COMPUTER_SOCKET=/run/orb-computer/sock \
    LEAFBOT_LISTEN=0.0.0.0:7420 \
    PATH=/data/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER leafbot
WORKDIR /data
VOLUME /data
EXPOSE 7420
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS http://127.0.0.1:7420/api/health || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "openrustbot-server"]
