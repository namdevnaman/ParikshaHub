const { setMaxListeners } = require("node:events");
const { writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

// The free Render demonstration uses one Node process to reduce duplicated
// module heaps. Each domain service retains its own HTTP listener and broker
// consumer. Compose remains the independently restartable service topology.
setMaxListeners(32);
const root = resolve(__dirname, "../..");
const publicPort = Number(process.env.PORT || 10000);
const services = [
  ["services/application", 4001],
  ["services/payment", 4002],
  ["services/examination", 4003],
  ["services/assessment", 4004],
  ["services/result", 4005],
  ["services/notification", 4006],
  ["simulators/payment-gateway", 4100],
  ["simulators/vendor-simulator", 4101],
  ["simulators/hub-simulator", 4102],
  ["simulators/department-simulator", 4103],
  ["workers", 4110],
  ["services/gateway", publicPort],
];

for (const [directory, port] of services) {
  process.env.PORT = String(port);
  require(resolve(root, directory, "dist/index.js"));
}
process.env.PORT = String(publicPort);

async function initialiseDemo() {
  const internalOrigin = `http://127.0.0.1:${publicPort}`;
  process.env.SEED_BASE_URL = internalOrigin;
  process.env.SCENARIO_BASE_URL = internalOrigin;
  const { seedDemo } = require(resolve(root, "render-compiled/scripts/seed.js"));
  const { scenarios } = require(resolve(root, "render-compiled/scenarios/run.js"));
  // Warm the broker consumers and all internal listeners before the seed emits
  // events, especially on low-CPU instances.
  for (let attempt = 0; attempt < 180; attempt++) {
    const health = await Promise.all(services.filter(([name]) => name !== "services/gateway").map(async ([, port]) => {
      try {
        return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })).ok;
      } catch {
        return false;
      }
    }));
    if (health.every(Boolean)) break;
    if (attempt === 179) throw new Error("Internal services did not become ready");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  await seedDemo(false);
  if (process.env.DEMO_PUBLISH === "true") {
    // Populate the applicant's full workflow in a fresh disposable database.
    await scenarios["1"]();
    await scenarios["12"]();
  }
  writeFileSync(process.env.DEMO_READY_FILE, "ready\n");
  console.log("Public demonstration ready");
}
initialiseDemo().catch((error) => {
  console.error("Demo initialisation failed", error);
  process.exit(1);
});
