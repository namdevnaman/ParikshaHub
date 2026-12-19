FROM node:24-bookworm-slim AS workspace
RUN npm install --global pnpm@12.10.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY packages/bus/package.json packages/bus/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
COPY services/application/package.json services/application/package.json
COPY services/assessment/package.json services/assessment/package.json
COPY services/examination/package.json services/examination/package.json
COPY services/gateway/package.json services/gateway/package.json
COPY services/notification/package.json services/notification/package.json
COPY services/payment/package.json services/payment/package.json
COPY services/result/package.json services/result/package.json
COPY simulators/department-simulator/package.json simulators/department-simulator/package.json
COPY simulators/hub-simulator/package.json simulators/hub-simulator/package.json
COPY simulators/payment-gateway/package.json simulators/payment-gateway/package.json
COPY simulators/vendor-simulator/package.json simulators/vendor-simulator/package.json
COPY workers/package.json workers/package.json
RUN --mount=type=cache,target=/root/.local/share/pnpm/store/v11 pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
ENV NODE_ENV=development
CMD ["node", "services/gateway/dist/index.js"]

# The one-container Render demonstration retains the real stores and HTTP
# services. Docker Compose explicitly builds the workspace stage above.
FROM chrislusf/seaweedfs@sha256:f26673b1a6c7545d8b68f70513ebe07b71d2c5d1173357039e5b679bcb5ea168 AS seaweed
FROM workspace AS render-demo
RUN apt-get update && apt-get install -y --no-install-recommends \
    postgresql rabbitmq-server redis-server curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=seaweed /usr/bin/weed /usr/local/bin/weed
RUN pnpm exec tsc --target ES2022 --module commonjs --esModuleInterop --skipLibCheck \
    --rootDir /app --outDir /app/render-compiled scripts/migrate.ts scripts/seed.ts scenarios/run.ts
ENV NODE_ENV=production LOG_LEVEL=warn
EXPOSE 10000
CMD ["bash", "deploy/render/start.sh"]
