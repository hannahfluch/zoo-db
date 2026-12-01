import pg from "pg";
import { MongoClient } from "mongodb";
import { PostgresStore } from "./postgres";
import { ReferencedMongoStore } from "./mongo-referenced";
import { MongoStore } from "./mongo";
import { connectionProfile } from "./connection-profile";
import { initializeCloudSchema } from "./cloud-schema";

export async function connect() {
  const profile = connectionProfile();
  const cloud = profile.mode === "cloud";
  const pool = new pg.Pool({
    ...(cloud ? { connectionString: profile.postgresUrl } : {
      connectionString: process.env.POSTGRES_URL,
      host: process.env.PGHOST || "localhost", port: Number(process.env.PGPORT || 5432),
      database: process.env.PGDATABASE || "zoo", user: process.env.PGUSER || "zoo",
      password: process.env.PGPASSWORD || "zoo_local_password",
    }),
    max: 10, connectionTimeoutMillis: cloud ? 15000 : 5000,
  });
  pool.on("error", error => console.error("PostgreSQL pool error:", error.message));
  const client = new MongoClient(cloud ? profile.mongoUrl : process.env.MONGO_URL || "mongodb://localhost:27017/zoo?directConnection=true", {
    serverSelectionTimeoutMS: cloud ? 15000 : 5000,
    ...(cloud ? { tls: true, tlsAllowInvalidCertificates: false, tlsAllowInvalidHostnames: false } :
      !process.env.MONGO_URL || process.env.MONGO_PASSWORD ? {
        auth: { username: process.env.MONGO_USERNAME || "zoo", password: process.env.MONGO_PASSWORD || "zoo_mongo_local_password" },
        authSource: "admin",
      } : {}),
  });
  try {
    await client.connect();
    if (cloud) await initializeCloudSchema(pool, profile.schema);
    const stores = {
      postgres: new PostgresStore(pool),
      mongo: new MongoStore(client, cloud ? profile.mongoDatabase : process.env.MONGO_DATABASE || "zoo"),
      mongoRef: new ReferencedMongoStore(client, cloud ? profile.mongoReferenceDatabase : process.env.MONGO_REFERENCE_DATABASE || `${process.env.MONGO_DATABASE || "zoo"}_referenced`),
    };
    await stores.postgres.ping();
    await stores.mongo.init({ manageReplicaSet: !cloud });
    if (stores.mongo.db.databaseName === stores.mongoRef.db.databaseName) throw new Error("Embedded and referencing databases must differ");
    await stores.mongoRef.init({ manageReplicaSet: !cloud });
    return { stores, close: async () => { await Promise.all([pool.end(), client.close()]); } };
  } catch (error) { await Promise.all([pool.end(), client.close()]); throw error; }
}
