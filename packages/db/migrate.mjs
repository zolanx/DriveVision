import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";
import { loadRuntimeConfig } from "../../scripts/config.mjs";

const { Client } = pg;
const CONNECT_ATTEMPTS = 30;
const CONNECT_RETRY_DELAY_MS = 2_000;
const RETRYABLE_CONNECT_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT"
]);

try {
  loadRuntimeConfig({ allowCreate: process.env.NODE_ENV !== "production" });
} catch (error) {
  console.error(
    `[drivevision] ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");
const files = (await readdir(migrationsDir))
  .filter((file) => file.endsWith(".sql"))
  .sort();

async function connect() {
  for (let attempt = 1; ; attempt += 1) {
    const client = new Client({ connectionString: databaseUrl });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      if (attempt >= CONNECT_ATTEMPTS || !RETRYABLE_CONNECT_CODES.has(error?.code)) {
        throw error;
      }
      console.warn(
        `Database is not ready (${error.code}). Retrying in ${CONNECT_RETRY_DELAY_MS / 1_000}s (${attempt}/${CONNECT_ATTEMPTS}).`
      );
      await delay(CONNECT_RETRY_DELAY_MS);
    }
  }
}

const client = await connect();

try {
  await client.query(`
    create table if not exists schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    )
  `);
  for (const file of files) {
    const existing = await client.query("select 1 from schema_migrations where name = $1", [file]);
    if (existing.rowCount) {
      console.log(`skip ${file}`);
      continue;
    }
    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
      console.log(`applied ${file}`);
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }
} finally {
  await client.end();
}
