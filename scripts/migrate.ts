import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { existsSync } from "node:fs";
import path from "node:path";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main() {
  const url =
    process.env.DATABASE_URL ||
    "postgres://pariksha:pariksha@localhost:5432/pariksha";
  const client = postgres(url, { max: 1, onnotice: () => {} });
  const db = drizzle(client);
  const folder = path.resolve(process.cwd(), "packages/db/migrations");
  await migrate(db, { migrationsFolder: folder });
  await client.end();
  console.log(`[migrate] applied migrations from ${folder}`);
}

main().catch((err) => {
  console.error("[migrate] failed", err);
  process.exit(1);
});
