import { describe, expect, test } from "bun:test";
import { benchmarkEnvironment, connectionProfile } from "../src/connection-profile";
import { initializeCloudSchema } from "../src/cloud-schema";
import { MongoStore } from "../src/mongo";

const cloud = { BENCHMARK_ENV: "cloud", AZURE_CONNECTION_STRING: "postgresql://azure:secret@azure.example/zoo?sslmode=disable&options=-c%20search_path=public", ATLAS_MONGODB_URI: "mongodb+srv://atlas:secret@atlas.example/production" };

describe("cloud connection profiles", () => {
  test("local mode is the default even when cloud credentials exist", () => {
    expect(connectionProfile({ ...cloud, BENCHMARK_ENV: undefined }).mode).toBe("local");
    expect(() => connectionProfile({ BENCHMARK_ENV: "typo" })).toThrow("local or cloud");
  });
  test("cloud mode requires both credentials and never falls back to local settings", () => {
    expect(() => connectionProfile({ BENCHMARK_ENV: "cloud" })).toThrow("requires");
    expect(() => connectionProfile({ ...cloud, ATLAS_MONGODB_URI: "" })).toThrow("requires");
    expect(() => connectionProfile({ ...cloud, AZURE_CONNECTION_STRING: "sensitive invalid value" })).toThrow("PostgreSQL connection URI");
    expect(() => connectionProfile({ ...cloud, ATLAS_MONGODB_URI: "https://invalid" })).toThrow("MongoDB connection URI");
  });
  test("cloud connections enforce TLS and a dedicated search path", () => {
    const profile = connectionProfile(cloud);
    if (profile.mode !== "cloud") throw new Error("Expected cloud");
    const url = new URL(profile.postgresUrl);
    expect(url.searchParams.get("sslmode")).toBe("verify-full");
    expect(url.searchParams.get("options")).toBe("-c search_path=zoo_benchmark");
    expect(profile.mongoDatabase).toBe("zoo_benchmark");
    expect(profile.mongoReferenceDatabase).toBe("zoo_benchmark_referenced");
    for (const name of ["public", "admin", "zoo_benchmark;drop", "zoo_benchmark_" + "a".repeat(60)]) {
      expect(() => connectionProfile({ ...cloud, CLOUD_POSTGRES_SCHEMA: name })).toThrow("namespaces");
      expect(() => connectionProfile({ ...cloud, CLOUD_MONGO_DATABASE: name })).toThrow("namespaces");
    }
    expect(() => connectionProfile({ ...cloud, CLOUD_MONGO_REFERENCE_DATABASE: "zoo_benchmark" })).toThrow("must differ");
  });
  test("rejects credentials truncated by dotenv comments and unescaped URI fragments", () => {
    for (const uri of ["postgresql://pgadmin", "postgresql://pgadmin:#password@azure.example/zoo"]) {
      expect(() => connectionProfile({ ...cloud, AZURE_CONNECTION_STRING: uri })).toThrow("Percent-encode");
    }
    const profile = connectionProfile({ ...cloud, AZURE_CONNECTION_STRING: "postgresql://pgadmin:pass%23word@azure.example/zoo" });
    if (profile.mode !== "cloud") throw new Error("Expected cloud");
    const uri = new URL(profile.postgresUrl);
    expect(uri.hostname).toBe("azure.example");
    expect(decodeURIComponent(uri.password)).toBe("pass#word");
  });
  test("browser and exported metadata contain provider labels but no credentials", () => {
    const metadata = benchmarkEnvironment(cloud);
    expect(metadata.labels.postgres).toBe("Azure PostgreSQL");
    expect(metadata.labels.mongo).toBe("Atlas embedded");
    expect(JSON.stringify(metadata)).not.toContain("secret");
    expect(JSON.stringify(metadata)).not.toContain("example");
  });
});

test("Atlas initialization avoids replica-set administration", async () => {
  const commands: any[] = [];
  const db = {
    command: async (command: any) => { commands.push(command); return { isWritablePrimary: true }; },
    createCollection: async () => {},
    collection: () => ({ createIndex: async () => {} }),
  };
  const store = new MongoStore({ db: () => db } as any);
  await store.init({ manageReplicaSet: false });
  expect(commands).toEqual([{ hello: 1 }]);
});

test("cloud schema initialization is transactional, repeatable and rejects partial schemas", async () => {
  for (const tables of [[], ["animals", "checkups", "employees", "enclosures"], ["animals"]]) {
    const statements: string[] = [];
    let released = false;
    const client = {
      query: async (sql: string) => { statements.push(sql); return { rows: tables.map(tablename => ({ tablename })) }; },
      release: () => { released = true; },
    };
    const result = initializeCloudSchema({ connect: async () => client } as any, "zoo_benchmark_test");
    if (tables.length === 1) await expect(result).rejects.toThrow("incomplete");
    else await result;
    expect(statements[0]).toBe("BEGIN");
    expect(statements.at(-1)).toBe(tables.length === 1 ? "ROLLBACK" : "COMMIT");
    expect(statements.some(sql => sql.includes("CREATE TABLE"))).toBe(tables.length === 0);
    expect(statements.some(sql => /DROP|TRUNCATE/.test(sql))).toBe(false);
    expect(released).toBe(true);
  }
});
