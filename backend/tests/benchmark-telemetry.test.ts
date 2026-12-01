import { expect, test } from "bun:test";
import { BenchmarkTelemetry, metricLine } from "../src/benchmark-telemetry";
import type { Job } from "../src/benchmark";

const job = (): Job => ({ id: "example-run", action: "suite", status: "running", startedAt: "2026-01-01T00:00:00Z", progress: "Running", result: { request: { insertCount: 1000, seed: 42 } } });
const fetcher = (fn: (url: any, init: any) => Promise<Response>) => fn as typeof fetch;

test("telemetry is opt-in and keeps the same run ID across index phases", async () => {
  let calls = 0;
  const disabled = new BenchmarkTelemetry("", fetcher(async () => { calls++; return new Response(); }));
  await disabled.state(job());
  await disabled.operation(job(), { database: "mongo", totalMs: 20 });
  expect(calls).toBe(0);
  expect(disabled.k6Environment(job(), true)).not.toHaveProperty("K6_OUT");
  const telemetry = new BenchmarkTelemetry("http://influxdb:8086/zoo_benchmarks");
  const on = telemetry.k6Environment(job(), true), off = telemetry.k6Environment(job(), false);
  expect(on.K6_OUT).toBe("influxdb=http://influxdb:8086/zoo_benchmarks");
  expect(on.K6_INFLUXDB_PUSH_INTERVAL).toBe("1s");
  expect(on.RUN_ID).toBe(off.RUN_ID);
  expect(on.INDEX_MODE).toBe("on");
  expect(off.INDEX_MODE).toBe("off");
  expect(on.INSERT_COUNT).toBe("1000");
});

test("lifecycle and completed operations are published in milliseconds", async () => {
  const requests: { url: URL; body: string }[] = [];
  const telemetry = new BenchmarkTelemetry("http://influxdb:8086/zoo_benchmarks", fetcher(async (url, init) => {
    requests.push({ url, body: init.body }); return new Response(null, { status: 204 });
  }));
  const run = job();
  await telemetry.state(run);
  await telemetry.operation(run, { database: "mongoRef", queryId: "find-related", databaseMs: 20000, totalMs: 21000, rows: 100, indexEnabled: false });
  await telemetry.state(run, "completed");
  expect(requests[0].url.pathname).toBe("/write");
  expect(requests[0].url.searchParams.get("db")).toBe("zoo_benchmarks");
  expect(requests[0].body).toEndWith("value=0");
  expect(requests[2].body).toEndWith("value=1");
  expect(requests[1].body).toContain("zoo_database_duration,");
  expect(requests[1].body).toContain("value=20000");
  expect(requests[1].body).toContain("database=mongoRef,operation=find-related,index_mode=off");
  expect(requests[1].body).not.toContain("zoo_generation_duration");
});

test("reporting failures do not invalidate a benchmark", async () => {
  const run = job();
  const telemetry = new BenchmarkTelemetry("http://influxdb:8086/zoo_benchmarks", fetcher(async () => new Response(null, { status: 503 })));
  await telemetry.state(run);
  expect(run.telemetryError).toContain("503");
  expect(run.error).toBeUndefined();
  expect(run.status).toBe("running");
});

test("metric tags escape delimiters and reject invalid values", () => {
  expect(metricLine("zoo_rows", { operation: "a,b c=d" }, 1)).toBe("zoo_rows,operation=a\\,b\\ c\\=d value=1");
  expect(() => metricLine("zoo_rows", {}, NaN)).toThrow();
});

// Run the actual k6 script against mocks: no project services or sockets needed.
test("k6 publishes completed requests live and preserves existing summary metrics", async () => {
  const samples: { name: string; value: any; tags: any }[] = [];
  class Metric {
    constructor(private name: string) {}
    add(value: any, tags: any) { samples.push({ name: this.name, value, tags }); }
  }
  let calls = 0;
  const http = { post: () => ++calls === 1 ? { status: 200, json: () => ({ databaseMs: 20000, totalMs: 21000, generationMs: 5, rows: 400 }) } : { status: 503 } };
  const source = (await Bun.file(new URL("../benchmarks/queries.js", import.meta.url)).text())
    .replace(/^import .*;\n/gm, "").replace("export const options", "const options").replace("export default function ()", "function run()").replace("export function handleSummary", "function handleSummary");
  const execute = new Function("http", "check", "Trend", "Counter", "Rate", "__ENV", "const __VU = 1, __ITER = 0;\n" + source + "\nreturn {run, options, handleSummary};");
  const script = execute(http, (response: any) => response.status === 200, Metric, Metric, Metric, { DATABASES: "postgres,mongoRef", OPERATIONS: "insert", RUN_ID: "live-run", INDEX_MODE: "off", INSERT_COUNT: "100", ITERATIONS: "1", VUS: "1", SUMMARY_PATH: "/tmp/result.json" });
  script.run();
  expect(script.options.tags.run_id).toBe("live-run");
  expect(samples.filter(s => s.name === "zoo_requests")).toHaveLength(2);
  expect(samples.filter(s => s.name === "zoo_success").map(s => s.value)).toEqual([true, false]);
  expect(samples.filter(s => s.name === "zoo_database_duration")).toEqual([{ name: "zoo_database_duration", value: 20000, tags: { database: "postgres", operation: "insert" } }]);
  expect(samples.some(s => s.name === "db_postgres_insert")).toBe(true);
  expect(samples.some(s => s.name === "db_mongoRef_insert")).toBe(false);
  expect(script.handleSummary({ metrics: {} })["/tmp/result.json"]).toBe('{"metrics":{}}');
});

test("provisioned panels and frontend links use matching metrics and run IDs", async () => {
  const dashboard = await Bun.file(new URL("../../monitoring/grafana/dashboards/zoo-benchmarks.json", import.meta.url)).json();
  expect(dashboard.uid).toBe("zoo-benchmarks");
  expect(dashboard.refresh).toBe("");
  expect(dashboard.liveNow).toBe(false);
  expect(dashboard.timepicker.refresh_intervals).not.toContain("5s");
  expect(dashboard.templating.list.map((v: any) => v.name)).toEqual(["run_id", "operation", "metric"]);
  for (const variable of dashboard.templating.list) {
    expect(variable.multi).toBe(false);
    expect(variable.includeAll).toBe(false);
    if (variable.type === "query") expect(variable.refresh).toBe(1);
  }
  expect(dashboard.panels.filter((panel: any) => panel.targets?.length)).toHaveLength(3);
  expect(dashboard.panels.find((panel: any) => panel.type === "row").collapsed).toBe(true);
  const measurements = new Set(["zoo_run_state", "zoo_database_duration", "zoo_operation_duration", "zoo_requests", "zoo_success", "zoo_generation_duration"]);
  const panels = dashboard.panels.flatMap((panel: any) => [panel, ...(panel.panels || [])]);
  for (const panel of panels) for (const target of panel.targets || []) {
    const measurement = target.query.match(/FROM "([^"]+)"/)?.[1];
    expect(measurement ? measurements.has(measurement) : target.query.includes('FROM /^${metric:regex}$/')).toBe(true);
    expect(target.query).toContain("${run_id:regex}");
    if (measurement !== "zoo_run_state") {
      expect(target.query).toContain("${operation:regex}");
      expect(target.query).toContain('GROUP BY');
      expect(target.query).toContain('"database", "index_mode"');
      expect(target.alias).not.toContain("run_id");
      if (panel.type === "bargauge") expect(panel.fieldConfig.defaults.fieldMinMax).toBe(false);
    }
  }
  const frontend = await Bun.file(new URL("../../frontends/benchmark/app.js", import.meta.url)).text();
  const fn = frontend.slice(frontend.indexOf("function grafanaRunUrl"), frontend.indexOf("function renderJob"));
  const urlFor = new Function('basePath', fn + "; return grafanaRunUrl;")('');
  const live = new URL(urlFor(job()), "http://localhost:8081");
  expect(live.searchParams.get("var-run_id")).toBe("example-run");
  expect(live.searchParams.get("to")).toBe("now");
  expect(live.searchParams.get("refresh")).toBe("");
  expect(live.searchParams.get("var-operation")).toBe("find-all");
  const finished = new URL(urlFor({ ...job(), finishedAt: "2026-01-01T00:01:00Z" }), "http://localhost:8081");
  expect(finished.searchParams.get("to")).toBe(String(Date.parse("2026-01-01T00:01:00Z") + 10000));
  expect(finished.searchParams.get("refresh")).toBe("");
  expect(new URL(urlFor({ ...job(), result: { request: { workload: "inserts" } } }), "http://test").searchParams.get("var-operation")).toBe("insert");
  const cloudUrlFor = new Function('basePath', fn + "; return grafanaRunUrl;")('/cloud');
  expect(new URL(cloudUrlFor(job()), "http://localhost:8081").pathname).toBe("/cloud/grafana/d/zoo-benchmarks/zoo-benchmarks");
});

// Optional transport check with real k6 and a temporary local metrics receiver.
// It starts no containers and touches no project databases.
test.skipIf(!process.env.K6_BIN && !Bun.which("k6"))("real k6 delivers samples before the run finishes", async () => {
  const { unlink } = await import("node:fs/promises");
  const writes: string[] = [];
  let liveWrite = false, finished = false;
  const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/write") {
      const bytes = new Uint8Array(await request.arrayBuffer());
      const body = new TextDecoder().decode(request.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(bytes) : bytes);
      writes.push(body);
      if (!finished && body.includes("zoo_operation_duration")) liveWrite = true;
      return new Response(null, { status: 204 });
    }
    if (path === "/query") return Response.json({ results: [{}] });
    if (path === "/api/benchmark/k6-query") {
      await Bun.sleep(250);
      return Response.json({ databaseMs: 20000, totalMs: 21000, rows: 25 });
    }
    return new Response(null, { status: 404 });
  } });
  const summary = `/tmp/zoo-live-test-${crypto.randomUUID()}.json`;
  const telemetry = new BenchmarkTelemetry(`${receiver.url.origin}/zoo_benchmarks`);
  const child = Bun.spawn([process.env.K6_BIN || "k6", "run", "--quiet", new URL("../benchmarks/queries.js", import.meta.url).pathname], {
    env: { ...Bun.env, ...telemetry.k6Environment(job(), false), BASE_URL: receiver.url.origin, DATABASES: "postgres,mongoRef", OPERATIONS: "find-all", ITERATIONS: "8", VUS: "1", SUMMARY_PATH: summary },
    stdout: "pipe", stderr: "pipe",
  });
  const timeout = setTimeout(() => child.kill(), 15000);
  try {
    const [, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited.then(code => { finished = true; return code; })]);
    expect({ code, stderr: code ? stderr : "" }).toEqual({ code: 0, stderr: "" });
    expect(liveWrite).toBe(true);
    const lines = writes.join("\n").split("\n").filter(line => line.startsWith("zoo_operation_duration,"));
    expect(lines).toHaveLength(16);
    expect(lines.every(line => line.includes("run_id=example-run") && line.includes("index_mode=off") && line.includes("value=21000"))).toBe(true);
    expect(lines.some(line => line.includes("database=mongoRef"))).toBe(true);
  } finally {
    clearTimeout(timeout);
    child.kill();
    await child.exited;
    await receiver.stop(true);
    await unlink(summary).catch(() => {});
  }
}, 20000);
