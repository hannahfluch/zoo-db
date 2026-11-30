import { expect, test } from "bun:test";
import { BenchmarkSamples, sampleStatistics } from "../src/benchmark-statistics";
import { benchmarkQueries } from "../src/benchmark-queries";

test("sample statistics match a known data set and Student-t interval", () => {
  const values = [1, 2, 3, 4, 5];
  const stats = sampleStatistics(values);
  expect(stats.n).toBe(5);
  expect(stats.mean).toBe(3);
  expect(stats.median).toBe(3);
  expect(stats.p95).toBeCloseTo(4.8, 10);
  expect(stats.standardDeviation).toBeCloseTo(Math.sqrt(2.5), 10);
  expect(stats.coefficientOfVariation).toBeCloseTo(Math.sqrt(2.5) / 3 * 100, 10);
  expect(stats.confidence95!.margin).toBeCloseTo(2.776445105 * Math.sqrt(2.5 / 5), 8);
  expect(stats.confidence95!.lower).toBeCloseTo(1.03675684, 6);
  expect(values).toEqual([1, 2, 3, 4, 5]);
});

test("empty, singleton, zero, noisy and concurrent samples do not imply unsupported certainty", () => {
  expect(sampleStatistics([]).mean).toBeNull();
  expect(sampleStatistics([12]).standardDeviation).toBeNull();
  expect(sampleStatistics([12]).confidence95).toBeNull();
  expect(sampleStatistics([0, 0]).coefficientOfVariation).toBeNull();
  expect(sampleStatistics([4, 4]).confidence95).toEqual({ lower: 4, upper: 4, margin: 0 });
  expect(sampleStatistics([1, 100]).confidence95!.lower).toBeLessThan(0);
  expect(sampleStatistics([1, 2, 3], false).confidence95).toBeNull();
  expect(sampleStatistics([1, 2, 3], false).standardDeviation).toBe(1);
  for (const value of [NaN, Infinity, -1]) expect(() => sampleStatistics([value])).toThrow();
});

test("variance remains stable with a large offset and critical values cover larger runs", () => {
  const stats = sampleStatistics([1, 2, 3, 4, 5].map(n => n + 1e9));
  expect(stats.standardDeviation).toBeCloseTo(Math.sqrt(2.5), 10);
  const larger = sampleStatistics(Array.from({ length: 32 }, (_, i) => i));
  const critical = larger.confidence95!.margin / (larger.standardDeviation! / Math.sqrt(32));
  expect(critical).toBeCloseTo(2.039513446396408, 5);
  const hundred = sampleStatistics(Array.from({ length: 100 }, (_, i) => i));
  expect(hundred.confidence95!.margin / (hundred.standardDeviation! / 10)).toBeCloseTo(1.984216951508683, 6);
});

test("sample collection isolates databases, operations and index phases", () => {
  const off = new BenchmarkSamples(), on = new BenchmarkSamples();
  off.record("postgres", "find-all", { databaseMs: 1, totalMs: 2 });
  off.record("postgres", "find-all", { databaseMs: 3, totalMs: 4 });
  off.record("mongoRef", "insert", { databaseMs: 100, totalMs: 110, generationMs: 5 });
  on.record("postgres", "find-all", { databaseMs: 8, totalMs: 9 });
  expect(off.analyze("postgres", "find-all", true).analysis.operationMs.mean).toBe(3);
  expect(off.analyze("postgres", "find-all", true).samples).toHaveLength(2);
  expect(off.analyze("mongo", "find-all", true).analysis.databaseMs.n).toBe(0);
  expect(off.analyze("mongoRef", "insert", true).samples[0].generationMs).toBe(5);
  expect(on.analyze("postgres", "find-all", true).analysis.databaseMs.mean).toBe(8);
});

test("frontend renders meaningful statistics and handles older results and concurrency", async () => {
  const source = await Bun.file(new URL("../../frontends/benchmark/app.js", import.meta.url)).text();
  const render = new Function("phase", "request", "catalog", "metric", source.slice(0, source.indexOf("async function api(")) + "\nqueries = catalog; comparisonMetric = metric; return statisticalAnalysis(phase, request);");
  const samples = new BenchmarkSamples();
  for (const database of ["postgres", "mongo", "mongoRef"]) for (const n of [1000, 2000, 3000]) samples.record(database, "find-all", { databaseMs: n, totalMs: n + 100 });
  const phase = { indexed: false, results: ["postgres", "mongo", "mongoRef"].map(database => ({ database, queryId: "find-all", ...samples.analyze(database, "find-all", true) })) };
  const html = render(phase, { iterations: 3, vus: 1 }, benchmarkQueries, "databaseMs");
  expect(html).toContain("Statistical analysis");
  expect(html).toContain("MongoDB referencing");
  expect(html).toContain("3 / 3");
  expect(html).toContain("2 s");
  expect(html.match(/class="confidence-mean /g)).toHaveLength(3);
  expect(html).not.toContain("NaN");
  const concurrent = { ...phase, results: phase.results.map(row => ({ ...row, ...samples.analyze(row.database, "find-all", false) })) };
  const concurrentHtml = render(concurrent, { iterations: 3, vus: 2 }, benchmarkQueries, "operationMs");
  expect(concurrentHtml).toContain("Confidence intervals are omitted");
  expect(concurrentHtml).not.toContain('class="confidence-interval');
  expect(render({ results: [{ database: "mongo" }] }, {}, benchmarkQueries, "databaseMs")).toContain("Run a new k6 suite");
});
