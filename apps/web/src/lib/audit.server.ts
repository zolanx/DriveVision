import "server-only";
import type { PoolClient } from "pg";

export type AuditAction =
  | "subscribe"
  | "cancel"
  | "rematch"
  | "merge"
  | "resolve_conflict";

export interface AuditLogInput {
  entityType: string;
  entityId: string | number;
  action: AuditAction;
  actor: string;
  detail: unknown;
}

export async function writeAuditLog(
  client: Pick<PoolClient, "query">,
  input: AuditLogInput
): Promise<void> {
  await client.query(
    `insert into audit_log (entity_type, entity_id, action, actor, detail)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [
      input.entityType,
      String(input.entityId),
      input.action,
      input.actor,
      JSON.stringify(input.detail ?? {})
    ]
  );
}
