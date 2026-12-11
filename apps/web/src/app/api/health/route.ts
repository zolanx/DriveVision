import { NextResponse } from "next/server";
import { queryOne } from "@/lib/db.server";
import { getRuntimeEnvStatus } from "@/lib/env.server";

export async function GET() {
  let database = false;
  try {
    const result = await queryOne<{ ok: number }>("select 1 as ok");
    database = result?.ok === 1;
  } catch {
    database = false;
  }
  const env = getRuntimeEnvStatus();
  const configured = env.every((item) => item.configured);
  return NextResponse.json(
    {
      ok: database && configured,
      database,
      env,
      timestamp: new Date().toISOString()
    },
    { status: database && configured ? 200 : 503 }
  );
}
