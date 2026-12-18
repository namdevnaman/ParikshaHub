import { afterAll, describe, it } from "vitest";
import { closeDb } from "@ph/db";
import { scenarios, scenarioOrder } from "../scenarios/run";
afterAll(() => closeDb());
describe.sequential("live examination scenarios", () => {
  for (const id of scenarioOrder) it("scenario " + id, scenarios[id], 180000);
});
