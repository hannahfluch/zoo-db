// Two-sided 95% Student-t critical values (df 1..30). Above 30, the
// inverse-t expansion is accurate well beyond the precision displayed by the UI.
const t95 = [12.706204736, 4.30265273, 3.182446305, 2.776445105, 2.570581836, 2.446911851, 2.364624252, 2.306004135, 2.262157163, 2.228138852, 2.20098516, 2.17881283, 2.160368656, 2.144786688, 2.131449546, 2.119905299, 2.109815578, 2.10092204, 2.093024054, 2.085963447, 2.079613845, 2.073873068, 2.06865761, 2.063898562, 2.059538553, 2.055529439, 2.051830516, 2.048407142, 2.045229642, 2.042272456];
function critical95(df: number) {
  if (df <= 30) return t95[df - 1];
  const z = 1.959963984540054;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2) + (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * df ** 3);
}

export function sampleStatistics(values: number[], confidenceIntervals = true) {
  if (values.some(value => !Number.isFinite(value) || value < 0)) throw new Error("Timings must be finite and nonnegative");
  const n = values.length;
  if (!n) return { n: 0, mean: null, median: null, p95: null, min: null, max: null, standardDeviation: null, coefficientOfVariation: null, confidence95: null };
  // Welford's algorithm avoids cancellation in the sample variance.
  let mean = 0, m2 = 0;
  values.forEach((value, index) => { const delta = value - mean; mean += delta / (index + 1); m2 += delta * (value - mean); });
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => { const position = (n - 1) * p, lower = Math.floor(position); return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower); };
  const standardDeviation = n > 1 ? Math.sqrt(Math.max(0, m2 / (n - 1))) : null;
  const margin = confidenceIntervals && standardDeviation !== null ? critical95(n - 1) * standardDeviation / Math.sqrt(n) : null;
  return {
    n, mean, median: percentile(0.5), p95: percentile(0.95), min: sorted[0], max: sorted[n - 1], standardDeviation,
    coefficientOfVariation: mean > 0 && standardDeviation !== null ? standardDeviation / mean * 100 : null,
    confidence95: margin === null ? null : { lower: mean - margin, upper: mean + margin, margin },
  };
}

export type TimingSample = { databaseMs: number; operationMs: number; generationMs?: number };
export class BenchmarkSamples {
  private values = new Map<string, TimingSample[]>();
  record(database: string, operation: string, result: { databaseMs: number; totalMs: number; generationMs?: number }) {
    const key = `${database}:${operation}`;
    const samples = this.values.get(key) || [];
    samples.push({ databaseMs: result.databaseMs, operationMs: result.totalMs, ...(result.generationMs === undefined ? {} : { generationMs: result.generationMs }) });
    this.values.set(key, samples);
  }
  analyze(database: string, operation: string, confidenceIntervals: boolean) {
    const samples = this.values.get(`${database}:${operation}`) || [];
    return {
      samples,
      analysis: {
        databaseMs: sampleStatistics(samples.map(sample => sample.databaseMs), confidenceIntervals),
        operationMs: sampleStatistics(samples.map(sample => sample.operationMs), confidenceIntervals),
      },
    };
  }
}
