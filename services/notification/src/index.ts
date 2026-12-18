import { createApp, getLogger, optionalAuth } from "@ph/core";
import { Bus } from "@ph/bus";
import { pg } from "@ph/db";
import { createRouter } from "./routes";
import { registerConsumers } from "./consumers";

const logger = getLogger("notification");
const port = Number(process.env.PORT || 4006);

async function main() {
  await waitForDb();
  const bus = new Bus("notification");
  await bus.connect();
  await registerConsumers(bus);
  const router = createRouter(bus);

  const app = createApp("notification", (app) => {
    app.use((req, res, next) => optionalAuth(req, res, next));
    app.use(router);
  });

  const server = app.listen(port, () => {
    logger.info({ port }, "notification service listening");
  });
  const shutdown = async () => {
    server.close();
    await bus.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

async function waitForDb(): Promise<void> {
  for (let attempt = 1; attempt <= 30; attempt++) {
    try {
      await pg()`select 1`;
      return;
    } catch {
      logger.warn({ attempt }, "database not ready");
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error("database unavailable");
}

main().catch((err) => {
  logger.error({ err }, "notification service failed to start");
  process.exit(1);
});
