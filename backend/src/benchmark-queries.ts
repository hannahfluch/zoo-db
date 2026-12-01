import { randomUUID } from "node:crypto";
import type { Document } from "mongodb";
import type { PostgresStore } from "./postgres";
import type { ReferencedMongoStore } from "./mongo-referenced";
import type { MongoStore } from "./mongo";

export type Database = "postgres" | "mongo" | "mongoRef";
export type Target = Database | "both" | "all";
export type BenchmarkStores = { postgres: PostgresStore; mongo: MongoStore; mongoRef: ReferencedMongoStore };

type QueryRows = { rows: number; modified: number | null; preview: Document[] };
export enum QueryId {
  FindRelated = "find-related",
  FindAll = "find-all",
  FindFilter = "find-filter",
  FindProjection = "find-projection",
  FindSort = "find-sort",
  UpdateFilter = "update-filter",
  UpdateAll = "update-all",
  DeleteFilter = "delete-filter",
  UniqueEmail = "unique-email",
}

export const filterDate = "2026-01-01T00:00:00Z";
export const deleteDate = "2025-01-01T00:00:00Z";
export const reviewedNotes = "Benchmark reviewed";

// SQL and MongoDB syntax for the frontend. MongoDB execution uses the switch below.
export const benchmarkQueries = [
  {
    id: QueryId.FindRelated,
    title: "Find checkups with animal and employee names",
    kind: "find",
    sql: `SELECT c.checked_at AS "checkedAt", c.notes, a.name AS "animalName", e.first_name AS "employeeFirstName", e.last_name AS "employeeLastName" FROM checkups c JOIN animals a USING (animal_id) JOIN employees e USING (employee_id);`,
    mongo: 'db.checkups.aggregate([{ $project: { _id: 0, checkedAt: 1, notes: 1, animalName: "$animal.name", employeeFirstName: "$employee.firstName", employeeLastName: "$employee.lastName" } }])',
    mongoRef: 'db.checkups.aggregate([{ $lookup: { from: "animals", localField: "animalId", foreignField: "_id", as: "animal" } }, { $unwind: "$animal" }, { $lookup: { from: "employees", localField: "employeeId", foreignField: "_id", as: "employee" } }, { $unwind: "$employee" }, { $project: { _id: 0, checkedAt: 1, notes: 1, animalName: "$animal.name", employeeFirstName: "$employee.firstName", employeeLastName: "$employee.lastName" } }])',
  },
  {
    id: QueryId.FindAll,
    title: "Find without filter",
    kind: "find",
    sql: "SELECT * FROM checkups;",
    mongo: "db.checkups.find({})",
  },
  {
    id: QueryId.FindFilter,
    title: "Find with filter",
    kind: "find",
    sql: `SELECT * FROM checkups WHERE checked_at >= '${filterDate}';`,
    mongo: `db.checkups.find({ checkedAt: { $gte: ISODate("${filterDate}") } })`,
  },
  {
    id: QueryId.FindProjection,
    title: "Find with filter and projection",
    kind: "find",
    sql: `SELECT checked_at AS "checkedAt", notes FROM checkups WHERE checked_at >= '${filterDate}';`,
    mongo: `db.checkups.find({ checkedAt: { $gte: ISODate("${filterDate}") } }, { _id: 0, checkedAt: 1, notes: 1 })`,
  },
  {
    id: QueryId.FindSort,
    title: "Find with filter, projection and sort",
    kind: "find",
    sql: `
SELECT checked_at AS "checkedAt", notes
FROM checkups
WHERE checked_at >= '${filterDate}'
ORDER BY checked_at DESC, checkup_id::text DESC;
`.trim(),
    mongo: `
db.checkups.find(
  { checkedAt: { $gte: ISODate("${filterDate}") } },
  { _id: 0, checkedAt: 1, notes: 1 }
).sort({ checkedAt: -1, _id: -1 })
`.trim(),
  },
  {
    id: QueryId.UpdateFilter,
    title: "Update with filter",
    kind: "update",
    sql: `UPDATE checkups SET notes = '${reviewedNotes}' WHERE checked_at >= '${filterDate}';`,
    mongo: `
db.checkups.updateMany(
  { checkedAt: { $gte: ISODate("${filterDate}") } },
  { $set: { notes: "${reviewedNotes}" } }
)
`.trim(),
  },
  {
    id: QueryId.UpdateAll,
    title: "Update without filter",
    kind: "update",
    sql: `UPDATE checkups SET notes = '${reviewedNotes}';`,
    mongo: `db.checkups.updateMany({}, { $set: { notes: "${reviewedNotes}" } })`,
  },
  {
    id: QueryId.DeleteFilter,
    title: "Delete with filter",
    kind: "delete",
    sql: `DELETE FROM checkups WHERE checked_at < '${deleteDate}';`,
    mongo: `db.checkups.deleteMany({ checkedAt: { $lt: ISODate("${deleteDate}") } })`,
  },
  {
    id: QueryId.UniqueEmail,
    title: "Schema violation: duplicate employee email",
    kind: "constraint",
    sql: `
INSERT INTO employees (first_name, last_name, job_title, email)
VALUES
  ('Schema', 'Test A', 'Keeper', 'schema-test@example.com'),
  ('Schema', 'Test B', 'Keeper', 'schema-test@example.com');
`.trim(),
    mongo: `
db.employees.insertMany([
  { _id: "schema-test-a", firstName: "Schema", lastName: "Test A", jobTitle: "Keeper", email: "schema-test@example.com", checkups: [] },
  { _id: "schema-test-b", firstName: "Schema", lastName: "Test B", jobTitle: "Keeper", email: "schema-test@example.com", checkups: [] }
])
`.trim(),
    mongoRef: `
db.employees.insertMany([
  { _id: "schema-test-a", firstName: "Schema", lastName: "Test A", jobTitle: "Keeper", email: "schema-test@example.com" },
  { _id: "schema-test-b", firstName: "Schema", lastName: "Test B", jobTitle: "Keeper", email: "schema-test@example.com" }
])
`.trim(),
  },
] as const;

export interface QueryResult extends QueryRows {
  database: Database;
  queryId: QueryId;
  databaseMs: number;
  syncMs: number;
  totalMs: number;
  committed: boolean;
  expectedError?: { code: string; message: string };
}

class RolledBack extends Error {
  constructor(public result: QueryResult) {
    super("Benchmark rollback");
  }
}

export function databases(target: Target): Database[] {
  return target === "all" ? ["postgres", "mongo", "mongoRef"] : target === "both" ? ["postgres", "mongo"] : [target];
}

// Consume the complete result; keep only a small preview for the frontend.
async function readCursor(cursor: AsyncIterable<Document>, previewLimit: number): Promise<QueryRows> {
  let rows = 0;
  const preview: Document[] = [];
  for await (const document of cursor) {
    rows++;
    if (preview.length < previewLimit) preview.push(document);
  }
  return { rows, modified: null, preview };
}

export async function runQuery(
  stores: BenchmarkStores,
  database: Database,
  queryId: QueryId,
  commit = false,
  previewLimit = 25,
): Promise<QueryResult> {
  const query = benchmarkQueries.find(query => query.id === queryId)!;
  const started = performance.now();
  const constraintTest = queryId === QueryId.UniqueEmail;
  if (constraintTest) commit = false;
  let expectedError: QueryResult["expectedError"];
  let queryStarted = started;
  let databaseMs = 0;
  let syncMs = 0;
  let result: QueryRows = { rows: 0, modified: null, preview: [] };

  if (database === "postgres") {
    const client = await stores.postgres.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '120s'");

      queryStarted = performance.now();
      const response = await client.query(query.sql);
      databaseMs = performance.now() - queryStarted;
      if (constraintTest) throw new Error("The database accepted duplicate employee emails.");
      result = {
        rows: response.rowCount ?? 0,
        modified: null,
        preview: response.rows.slice(0, previewLimit),
      };

      await client.query(commit && query.kind !== "find" ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      databaseMs = performance.now() - queryStarted;
      await client.query("ROLLBACK");
      if (constraintTest && (error as { code?: string }).code === "23505") {
        expectedError = { code: "23505", message: (error as Error).message };
      } else {
        throw error;
      }
    } finally {
      client.release();
    }
  } else {
    const session = stores[database].client.startSession();
    try {
      try {
        await session.withTransaction(async () => {
          queryStarted = performance.now();
          const checkups = stores[database].collection("checkups");
          const options = { session, maxTimeMS: 120000 };
          switch (queryId) {
            case QueryId.FindRelated: {
              const joins = database === "mongoRef" ? stores.mongoRef.lookups("checkups") : [];
              result = await readCursor(checkups.aggregate([...joins, { $project: { _id: 0, checkedAt: 1, notes: 1, animalName: "$animal.name", employeeFirstName: "$employee.firstName", employeeLastName: "$employee.lastName" } }], options), previewLimit);
              break;
            }
            case QueryId.FindAll: {
              result = await readCursor(checkups.find({}, options), previewLimit);
              break;
            }
            case QueryId.FindFilter: {
              const cursor = checkups.find(
                { checkedAt: { $gte: new Date(filterDate) } },
                options,
              );
              result = await readCursor(cursor, previewLimit);
              break;
            }
            case QueryId.FindProjection: {
              const cursor = checkups.find(
                { checkedAt: { $gte: new Date(filterDate) } },
                { ...options, projection: { _id: 0, checkedAt: 1, notes: 1 } },
              );
              result = await readCursor(cursor, previewLimit);
              break;
            }
            case QueryId.FindSort: {
              const cursor = checkups.find(
                { checkedAt: { $gte: new Date(filterDate) } },
                { ...options, projection: { _id: 0, checkedAt: 1, notes: 1 } },
              ).sort({ checkedAt: -1, _id: -1 });
              result = await readCursor(cursor, previewLimit);
              break;
            }
            case QueryId.UpdateFilter: {
              const response = await checkups.updateMany(
                { checkedAt: { $gte: new Date(filterDate) } },
                { $set: { notes: reviewedNotes } },
                options,
              );
              result = { rows: response.matchedCount, modified: response.modifiedCount, preview: [] };
              break;
            }
            case QueryId.UpdateAll: {
              const response = await checkups.updateMany(
                {},
                { $set: { notes: reviewedNotes } },
                options,
              );
              result = { rows: response.matchedCount, modified: response.modifiedCount, preview: [] };
              break;
            }
            case QueryId.UniqueEmail: {
              try {
                await stores[database].collection("employees").insertMany(["Test A", "Test B"].map(lastName => ({
                  _id: randomUUID(), firstName: "Schema", lastName, jobTitle: "Keeper", email: "schema-test@example.com",
                  ...(database === "mongo" ? { checkups: [] } : {}),
                })), { session });
              } finally {
                databaseMs = performance.now() - queryStarted;
              }
              throw new Error("The database accepted duplicate employee emails.");
            }
            case QueryId.DeleteFilter: {
              const response = await checkups.deleteMany(
                { checkedAt: { $lt: new Date(deleteDate) } },
                options,
              );
              result = { rows: response.deletedCount, modified: null, preview: [] };
              break;
            }
          }
          databaseMs = performance.now() - queryStarted;

          // Managed writes also maintain the duplicated histories in both collections.
          const syncStarted = performance.now();
          if (database === "mongo" && query.kind === "update") {
            const entryFilter = queryId === QueryId.UpdateAll
              ? { "entry.id": { $exists: true } }
              : { "entry.checkedAt": { $gte: new Date(filterDate) } };

            for (const entity of ["animals", "employees"] as const) {
              await stores[database].collection(entity).updateMany(
                {},
                { $set: { "checkups.$[entry].notes": reviewedNotes } },
                { session, arrayFilters: [entryFilter] },
              );
            }
          }
          if (database === "mongo" && query.kind === "delete") {
            // Only oldest checkups are deleted, so remaining recent histories are complete.
            for (const entity of ["animals", "employees"] as const) {
              await stores[database].collection(entity).updateMany(
                {},
                { $pull: { checkups: { checkedAt: { $lt: new Date(deleteDate) } } } } as Document,
                { session },
              );
            }
          }
          syncMs = database === "mongo" && ["update", "delete"].includes(query.kind) ? performance.now() - syncStarted : 0;

          if (!commit) {
            throw new RolledBack({
              database, queryId, ...result, databaseMs, syncMs,
              totalMs: 0, committed: false,
            });
          }
        });
      } catch (error) {
        if (constraintTest && (error as { code?: number }).code === 11000) {
          expectedError = { code: "11000", message: (error as Error).message };
        } else if (!(error instanceof RolledBack)) {
          throw error;
        }
      }
    } finally {
      await session.endSession();
    }
  }

  return {
    database,
    queryId,
    ...result,
    expectedError,
    databaseMs,
    syncMs,
    totalMs: performance.now() - started,
    committed: commit && query.kind !== "find",
  };
}
