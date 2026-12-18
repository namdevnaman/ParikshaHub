import { authenticate, createApp, getLogger } from "@ph/core";
import { Bus } from "@ph/bus";
import { pg } from "@ph/db";
import { router } from "./routes";
import { registerConsumers } from "./consumers";

const logger = getLogger("payment");
const port = Number(process.env.PORT || 4002);

async function main() {
  await waitForDb();
  const app = createApp("payment", (app) => {
    app.use((req, res, next) => {
      if (req.path.startsWith("/api/pay/") && !req.path.startsWith("/api/pay/webhooks")) {
        return authenticate(req, res, next);
      }
      next();
    });
    app.use(router);
  });

  const bus = new Bus("payment");
  await bus.connect();
  await registerConsumers(bus);

  const server = app.listen(port, () => {
    logger.info({ port }, "payment service listening");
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
  logger.error({ err }, "payment service failed to start");
  process.exit(1);
});
