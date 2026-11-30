import type { Job } from "./benchmark";

const escapeTag = (value: string) => value.replace(/[\r\n]/g, " ").replace(/\\/g, "\\\\").replace(/([ ,=])/g, "\\$1");
export function metricLine(measurement: string, tags: Record<string, string>, value: number) {
  if (!Number.isFinite(value)) throw new Error("Metric must be finite");
  return `${measurement},${Object.entries(tags).map(([key, value]) => `${escapeTag(key)}=${escapeTag(value)}`).join(",")} value=${value}`;
}

// Separate from the measured stores. Disabled outside Compose unless explicitly configured.
export class BenchmarkTelemetry {
  constructor(public url = process.env.BENCHMARK_INFLUX_URL || "", private send: typeof fetch = fetch) {}
  get enabled() { return !!this.url; }
  k6Environment(job: Job, indexed: boolean) {
    return {
      ...(this.enabled ? { K6_OUT: `influxdb=${this.url}`, K6_INFLUXDB_PUSH_INTERVAL: "1s" } : {}),
      RUN_ID: job.id, INDEX_MODE: indexed ? "on" : "off",
      INSERT_COUNT: String(job.result?.request.insertCount ?? 0), SEED: String(job.result?.request.seed ?? 0),
    };
  }
  private async write(job: Job, lines: string[]) {
    if (!this.enabled || !lines.length) return;
    try {
      const target = new URL(this.url);
      const database = decodeURIComponent(target.pathname.slice(1));
      target.pathname = "/write";
      target.search = new URLSearchParams({ db: database }).toString();
      const response = await this.send(target, { method: "POST", body: lines.join("\n"), signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error(`Metrics storage returned HTTP ${response.status}`);
    } catch (error) {
      // A reporting outage must not invalidate a successful database benchmark.
      job.telemetryError = error instanceof Error ? error.message : "Metrics could not be saved";
      console.error("Benchmark telemetry:", job.telemetryError);
    }
  }
  async state(job: Job, status = job.status) {
    await this.write(job, [metricLine("zoo_run_state", { run_id: job.id, action: job.action }, status === "running" ? 0 : status === "completed" ? 1 : 2)]);
  }
  async operation(job: Job, result: { database: string; queryId?: string; databaseMs?: number; totalMs?: number; durationMs?: number; generationMs?: number; rows?: number; indexEnabled?: boolean; recordsPerEntity?: number }) {
    const tags = {
      run_id: job.id, source: "manual", action: job.action, database: result.database,
      operation: result.queryId || job.action,
      index_mode: result.indexEnabled === undefined ? "unknown" : result.indexEnabled ? "on" : "off",
      insert_count: String(result.recordsPerEntity ?? 0), seed: String(job.result?.request.seed ?? 0),
    };
    const values: Record<string, number | undefined> = {
      zoo_database_duration: result.databaseMs,
      zoo_operation_duration: result.totalMs ?? result.durationMs,
      zoo_generation_duration: result.generationMs,
      zoo_rows: result.rows,
      zoo_requests: 1,
      zoo_success: 1,
    };
    await this.write(job, Object.entries(values).flatMap(([name, value]) => value !== undefined && Number.isFinite(value) ? [metricLine(name, tags, value)] : []));
  }
}
