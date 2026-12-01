export function connectionProfile(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.BENCHMARK_ENV || "local";
  if (mode !== "local" && mode !== "cloud") throw new Error("BENCHMARK_ENV must be local or cloud");
  if (mode === "local") return { mode, labels: { postgres: "PostgreSQL", mongo: "MongoDB embedded", mongoRef: "MongoDB referencing" } } as const;
  if (!env.AZURE_CONNECTION_STRING || !env.ATLAS_MONGODB_URI) throw new Error("Cloud mode requires AZURE_CONNECTION_STRING and ATLAS_MONGODB_URI");
  const schema = env.CLOUD_POSTGRES_SCHEMA || "zoo_benchmark";
  const mongoDatabase = env.CLOUD_MONGO_DATABASE || "zoo_benchmark";
  const mongoReferenceDatabase = env.CLOUD_MONGO_REFERENCE_DATABASE || "zoo_benchmark_referenced";
  // Restrict namespaces to dedicated benchmark names, including custom run namespaces.
  for (const name of [schema, mongoDatabase, mongoReferenceDatabase]) {
    if (!/^zoo_benchmark(?:_[a-z0-9_]+)?$/.test(name) || name.length > 63) throw new Error("Cloud namespaces must start with zoo_benchmark and contain only lowercase letters, digits and underscores (max 63 characters)");
  }
  if (mongoDatabase === mongoReferenceDatabase) throw new Error("Embedded and referencing databases must differ");
  let azure: URL;
  try { azure = new URL(env.AZURE_CONNECTION_STRING); }
  catch { throw new Error("AZURE_CONNECTION_STRING must be a PostgreSQL connection URI"); }
  if (!["postgres:", "postgresql:"].includes(azure.protocol) || !azure.hostname) throw new Error("AZURE_CONNECTION_STRING must be a PostgreSQL connection URI");
  if (!azure.username || azure.hash) throw new Error("AZURE_CONNECTION_STRING has missing or malformed credentials. Percent-encode special characters in the username/password (for example # as %23), and quote the full .env value.");
  if (!/^mongodb(?:\+srv)?:\/\//.test(env.ATLAS_MONGODB_URI)) throw new Error("ATLAS_MONGODB_URI must be a MongoDB connection URI");
  // URI parameters take precedence over pool options in node-postgres.
  azure.searchParams.set("sslmode", "verify-full");
  azure.searchParams.set("options", `-c search_path=${schema}`);
  return {
    mode, schema, mongoDatabase, mongoReferenceDatabase,
    postgresUrl: azure.toString(), mongoUrl: env.ATLAS_MONGODB_URI,
    labels: { postgres: "Azure PostgreSQL", mongo: "Atlas embedded", mongoRef: "Atlas referencing" },
  } as const;
}

// Only this metadata may be returned to browsers or exported with results.
export function benchmarkEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const profile = connectionProfile(env);
  return {
    mode: profile.mode, labels: profile.labels,
    ...(profile.mode === "cloud" ? { postgresSchema: profile.schema, mongoDatabase: profile.mongoDatabase, mongoReferenceDatabase: profile.mongoReferenceDatabase } : {}),
  };
}
