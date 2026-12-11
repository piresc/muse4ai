FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY desktop/package.json desktop/package-lock.json desktop/
RUN cd desktop && npm ci --ignore-scripts --no-audit --no-fund
COPY desktop/scripts/build-main.mjs desktop/scripts/
COPY desktop/src desktop/src
COPY content content
COPY agent-kit agent-kit
RUN cd desktop && npm run build:main

FROM debian:bookworm-slim AS release
ADD --checksum=sha256:22db47e9a8b5f94deba96d55c0b392dec4a9e2aa0779045d0aa0b0c746ff8634 https://github.com/andrew-babo/muse4ai/releases/download/v2.1.0-beta.3/Muse4AI-2.1.0-beta.3-linux-x64.tar.gz /tmp/muse.tar.gz
RUN mkdir /app && tar -xzf /tmp/muse.tar.gz --strip-components=1 -C /app
COPY --from=build /src/desktop/node_modules /tmp/node_modules
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /src/desktop/dist/main/main.cjs /tmp/main.cjs
RUN node /tmp/node_modules/@electron/asar/bin/asar.mjs extract /app/resources/app.asar /tmp/app \
    && cp /tmp/main.cjs /tmp/app/dist/main/main.cjs \
    && node /tmp/node_modules/@electron/asar/bin/asar.mjs pack /tmp/app /app/resources/app.asar

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
ARG APP_UID=1000
ARG APP_GID=1000
ARG APP_HOME=/home/muse
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates fonts-liberation libasound2 libgbm1 libgtk-3-0 libnss3 libxss1 \
    python3 xvfb && rm -rf /var/lib/apt/lists/* \
    && (getent group "$APP_GID" >/dev/null || groupadd -g "$APP_GID" muse) \
    && useradd -m -d "$APP_HOME" -u "$APP_UID" -g "$APP_GID" muse
COPY --from=release /app/ /opt/Muse4AI/
COPY desktop/src/renderer/assets/logo.png /opt/desktop/src/renderer/assets/logo.png
COPY --chmod=0644 web-dashboard/accounts.js web-dashboard/index.html web-dashboard/server.py web-dashboard/entrypoint.sh /opt/web-dashboard/
RUN chmod 0755 /opt/web-dashboard && chmod 0644 /opt/desktop/src/renderer/assets/logo.png
ENV HOME=${APP_HOME} XDG_CONFIG_HOME=${APP_HOME}/.config XDG_RUNTIME_DIR=/run/muse4ai MUSE4AI_DASHBOARD_RUNTIME=/run/muse4ai MUSE4AI_CONTAINER=1
USER ${APP_UID}:${APP_GID}
ENTRYPOINT ["bash", "/opt/web-dashboard/entrypoint.sh"]
