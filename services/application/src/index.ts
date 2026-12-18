import { createApp, getLogger, optionalAuth } from "@ph/core";
import { Bus } from "@ph/bus";
import { pg } from "@ph/db";
import { router } from "./routes";
import { registerConsumers } from "./consumers";

const logger = getLogger("application");
const port = Number(process.env.PORT || 4001);

async function main() {
  await waitForDb();
  const app = createApp("application", (app) => {
    app.use((req, res, next) => optionalAuth(req, res, next));
    app.use(router);
  });

  const bus = new Bus("application");
  await bus.connect();
  await registerConsumers(bus);

  const server = app.listen(port, () => {
    logger.info({ port }, "application service listening");
  });

  const shutdown = async () => {
    logger.info("shutting down application service");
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
    } catch (err) {
      logger.warn({ attempt }, "database not ready");
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error("database unavailable");
}

main().catch((err) => {
  logger.error({ err }, "application service failed to start");
  process.exit(1);
});
