ARG NODE_BUILD_IMAGE=node:22-bookworm-slim
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_BUILD_IMAGE} AS toolchain
USER root
WORKDIR /workspace
RUN command -v cc >/dev/null && command -v python3 >/dev/null && test -x /usr/bin/tini || (apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev python3 tini ca-certificates && rm -rf /var/lib/apt/lists/*)
FROM toolchain AS locked-runtime
COPY scripts/build_runtime.py scripts/__init__.py ./scripts/
COPY upstream/runtime-amd64.lock.json ./upstream/
COPY packages/runtime ./packages/runtime/
COPY inputs/*.deb inputs/*.whl ./inputs/
COPY LICENSE ./
RUN python3 -m scripts.build_runtime stage --inputs inputs --destination /opt/duplicity
COPY docker/install-rclone.py docker/rclone.lock.json ./docker/
COPY licenses/rclone-COPYING ./licenses/
COPY inputs/rclone-*.zip ./inputs/
RUN python3 docker/install-rclone.py
FROM toolchain AS build
COPY package.json package-lock.json ./
COPY inputs/npm-*.tgz /tmp/npm-inputs/
RUN npm cache add --ignore-scripts --no-audit /tmp/npm-inputs/*.tgz && npm ci --offline --ignore-scripts --no-audit
COPY . .
COPY --from=locked-runtime /opt/duplicity /opt/duplicity
COPY --from=locked-runtime /usr/bin/rclone /usr/bin/rclone
RUN npm run build && node scripts/build-native-helper.mjs && node docker/package-runtime.mjs && chown -R 1000:1000 /workspace
FROM build AS test
# Compose the staged server with its runtime dependencies for module smoke tests.
# Production copies its own dependency layer into /app and remains unchanged.
RUN ln -s /workspace/node_modules /opt/application/node_modules
USER 1000:1000
CMD ["npm", "test", "--", "--test-concurrency=1"]
FROM ${NODE_IMAGE} AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY inputs/npm-*.tgz /tmp/npm-inputs/
RUN npm cache add --ignore-scripts --no-audit /tmp/npm-inputs/*.tgz && npm ci --offline --omit=dev --ignore-scripts --no-audit
FROM ${NODE_IMAGE} AS runtime
LABEL org.opencontainers.image.title="Duplicity Backup" org.opencontainers.image.source="https://github.com/Timandes/duplicity-backup"
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=locked-runtime /opt/duplicity /opt/duplicity
COPY --from=locked-runtime /usr/bin/rclone /usr/bin/rclone
COPY --from=toolchain /usr/bin/tini /usr/bin/tini
COPY --from=toolchain /usr/share/doc/tini /usr/share/doc/tini
COPY --from=build /opt/application/ /app/
COPY --from=locked-runtime /opt/duplicity/app/runtime/ca-bundle.crt /etc/ssl/certs/ca-certificates.crt
RUN mkdir /data /shares && chown 1000:1000 /data && chmod 0700 /data \
 && chmod 0755 /app/bin /app/bin/* \
 && /opt/duplicity/app/bin/duplicity-backup-worker --version && /usr/bin/rclone version
USER 1000:1000
EXPOSE 4173
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD ["node", "docker/healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "node", "docker/entrypoint.mjs"]
