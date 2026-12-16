import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Pool, type PoolClient } from "pg";

import { createLogger } from "../src/utils/logger";

const log = createLogger("NeonDB");
let pool: Pool | undefined;

function normalizeConnectionString(connectionString: string): string {
  const url = new URL(connectionString);
  url.searchParams.delete("sslmode");
  url.searchParams.delete("channel_binding");
  return url.toString().replace(/\?$/, "");
}

export function getPool(): Pool {
  if (pool) return pool;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString)
    throw new Error("DATABASE_URL is required by the API server");

  const url = new URL(connectionString);
  const allowLocalPlaintext =
    process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    url.searchParams.get("sslmode") === "disable";
  pool = new Pool({
    connectionString: normalizeConnectionString(connectionString),
    max: 10,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    ssl: allowLocalPlaintext ? false : { rejectUnauthorized: true },
  });

  pool.on("error", (error) =>
    log.error("Unexpected idle client error", { message: error.message }),
  );
  return pool;
}

export async function withTransaction<T>(
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function runMigrations(): Promise<void> {
  const migrationsDir = path.join(process.cwd(), "server/migrations");
  const files = (await readdir(migrationsDir)).filter((file) =>
    file.endsWith(".sql"),
  );
  await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(106117, 1)");
    await client.query(`CREATE TABLE IF NOT EXISTS recipe_schema_migrations (
      filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const applied = await client.query<{ filename: string }>(
      "SELECT filename FROM recipe_schema_migrations",
    );
    const appliedFiles = new Set(applied.rows.map((row) => row.filename));
    // Historical migrations are safe to apply once to existing installations.
    for (const file of files.sort()) {
      if (appliedFiles.has(file)) continue;
      const migration = await readFile(path.join(migrationsDir, file), "utf8");
      await client.query(migration);
      await client.query(
        "INSERT INTO recipe_schema_migrations (filename) VALUES ($1)",
        [file],
      );
    }
  });
  log.info("Recipe schema ready", { migrations: files.length });
}
