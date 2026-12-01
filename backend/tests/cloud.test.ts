import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { connect } from "../src/connections";
import { batchIds, generateBatch, insertMongo, insertPostgres } from "../src/benchmark-data";
import { benchmarkQueries, runQuery } from "../src/benchmark-queries";
import { runCustomQuery } from "../src/custom-queries";
import { verifyMongoValidation } from "./helpers/mongo-validation";

// Small, opt-in live test. All fixtures live in fresh benchmark-only namespaces.
describe.skipIf(process.env.RUN_CLOUD_TESTS !== "1")("Azure / Atlas query parity", () => {
  // Leave room for suffixes under Atlas shared-tier's 38-byte database limit.
  const namespace = `zoo_benchmark_test_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const keys = ["BENCHMARK_ENV", "CLOUD_POSTGRES_SCHEMA", "CLOUD_MONGO_DATABASE", "CLOUD_MONGO_REFERENCE_DATABASE"] as const;
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let connection: Awaited<ReturnType<typeof connect>> | undefined;
  beforeAll(async () => {
    process.env.BENCHMARK_ENV = "cloud";
    process.env.CLOUD_POSTGRES_SCHEMA = namespace;
    process.env.CLOUD_MONGO_DATABASE = namespace;
    process.env.CLOUD_MONGO_REFERENCE_DATABASE = `${namespace}_ref`;
    connection = await connect();
    const batch = generateBatch(100, 42);
    const ids = await insertPostgres(connection.stores.postgres.pool, batch, () => {});
    expect(ids).not.toEqual(batchIds(batch));
    for (const store of [connection.stores.mongo, connection.stores.mongoRef]) await insertMongo(store, batch, ids, () => {});
  }, 60000);
  afterAll(async () => {
    try {
      if (connection) {
        await connection.stores.mongo.db.dropDatabase();
        await connection.stores.mongoRef.db.dropDatabase();
        await connection.stores.postgres.pool.query(`DROP SCHEMA "${namespace}" CASCADE`);
      }
    } finally {
      await connection?.close();
      for (const key of keys) {
        if (original[key] === undefined) delete process.env[key];
        else process.env[key] = original[key];
      }
    }
  }, 60000);
  test("Atlas enforces both persisted schemas on raw writes and existing collections", async () => {
    await verifyMongoValidation(connection!.stores.mongo.client, namespace);
  }, 60000);
  test("every preset agrees on counts; projected and joined reads agree on values", async () => {
    const stores = connection!.stores;
    const before = await stores.postgres.stats();
    for (const query of benchmarkQueries) {
      const results = [];
      for (const database of ["postgres", "mongo", "mongoRef"] as const) results.push(await runQuery(stores, database, query.id, false, 1000));
      expect(results.map(result => result.rows)).toEqual([results[0].rows, results[0].rows, results[0].rows]);
      expect(results.every(result => !result.committed)).toBe(true);
      if (["find-related", "find-projection", "find-sort"].includes(query.id)) {
        const normalized = results.map(result => JSON.parse(JSON.stringify(result.preview)).sort((a: any, b: any) => a.notes.localeCompare(b.notes)));
        expect(normalized[1]).toEqual(normalized[0]);
        expect(normalized[2]).toEqual(normalized[0]);
      }
    }
    for (const store of Object.values(stores)) expect(await store.stats()).toEqual(before);
  }, 120000);
  test("custom editors execute on both cloud providers", async () => {
    for (const database of ["postgres", "mongo", "mongoRef"] as const) {
      const source = database === "postgres" ? "SELECT notes FROM checkups LIMIT 3" : "db.checkups.find({}, { _id: 0, notes: 1 }).limit(3)";
      const result = await runCustomQuery(connection!.stores, database, source, false);
      expect(result.rows).toBe(3);
      expect(result.committed).toBe(false);
    }
  }, 30000);
});
