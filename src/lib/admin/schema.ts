import "server-only";
import { getPool } from "@/lib/admin/db";

export async function existingTables(names: readonly string[]): Promise<Set<string>> {
  const result = await getPool().query<{ table_name: string; exists: boolean }>(
    `SELECT table_name, to_regclass('public.' || table_name) IS NOT NULL AS exists
     FROM unnest($1::text[]) AS t(table_name)`,
    [names],
  );
  return new Set(
    result.rows.filter((row) => row.exists).map((row) => row.table_name),
  );
}
