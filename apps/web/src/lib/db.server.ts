import "server-only";
import { Pool, types, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { AppError } from "@drivevision/core";

declare global {
  // eslint-disable-next-line no-var
  var driveVisionPool: Pool | undefined;
}

types.setTypeParser(20, (value) => Number(value));
types.setTypeParser(1700, (value) => Number(value));
// Domain helpers compare dates lexically, so keep `date` columns as YYYY-MM-DD strings.
types.setTypeParser(1082, (value) => value);

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new AppError("INTERNAL_ERROR", "缺少环境变量 DATABASE_URL。");
  }
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000
  });
}

export function getPool(): Pool {
  globalThis.driveVisionPool ??= createPool();
  return globalThis.driveVisionPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  try {
    return await getPool().query<T>(text, params);
  } catch (error) {
    throw new AppError("INTERNAL_ERROR", "数据库操作失败。", { cause: error, retryable: true });
  }
}

export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<T | null> {
  const result = await query<T>(text, params);
  return result.rows[0] ?? null;
}

export async function withTransaction<T>(
  callback: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const result = await callback(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
