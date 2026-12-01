import type pg from "pg";

export async function initializeCloudSchema(pool: pg.Pool, schema: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize first-start initialization across backend processes.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`zoo-cloud-init:${schema}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = $1", [schema]);
    if (!rows.length) {
      const sql = await Bun.file(new URL("../../sql/01_schema.sql", import.meta.url)).text();
      await client.query(sql.replace(/^BEGIN;\s*/, "").replace(/COMMIT;\s*$/, ""));
    } else if (rows.length !== 4 || !["animals", "checkups", "employees", "enclosures"].every(name => rows.some(row => row.tablename === name))) {
      throw new Error("Cloud benchmark schema is incomplete or contains unexpected tables; choose a fresh CLOUD_POSTGRES_SCHEMA");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
