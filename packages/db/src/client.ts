import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { env } from "@ph/core";
import * as schema from "./schema";

let _sql: postgres.Sql | null = null;
let _db: PostgresJsDatabase<typeof schema> | null = null;

export function pg(): postgres.Sql {
  if (!_sql) {
    _sql = postgres(env().DATABASE_URL, {
      max: Number(process.env.DB_POOL_MAX || 20),
      idle_timeout: 20,
      connect_timeout: 15,
      onnotice: () => {},
    });
  }
  return _sql;
}

export function db(): PostgresJsDatabase<typeof schema> {
  if (!_db) {
    _db = drizzle(pg(), { schema });
  }
  return _db;
}

export async function closeDb(): Promise<void> {
  if (_sql) {
    await _sql.end({ timeout: 5 });
    _sql = null;
    _db = null;
  }
}
