const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const syntax = {
  postgres: /(?<comment>--[^\n]*|\/\*[\s\S]*?\*\/)|(?<string>'(?:''|[^'])*'|"(?:""|[^"])*")|(?<keyword>\b(?:SELECT|FROM|WHERE|AND|OR|NOT|NULL|TRUE|FALSE|IS|IN|AS|JOIN|ON|LEFT|RIGHT|INNER|OUTER|GROUP|HAVING|BY|ORDER|ASC|DESC|LIMIT|OFFSET|WITH|INSERT|INTO|VALUES|UPDATE|SET|DELETE|RETURNING|EXPLAIN|DISTINCT|BETWEEN|LIKE|ILIKE|DATE|INTERVAL|CASE|WHEN|THEN|ELSE|END|UNION|ALL|DEFAULT|EXISTS)\b)|(?<number>\b\d+(?:\.\d+)?\b)|(?<function>\b\w+(?=\s*\())/gi,
  mongo: /(?<comment>\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?<string>"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|(?<keyword>\$[\w]+|\b(?:db|true|false|null)\b)|(?<number>\b\d+(?:\.\d+)?\b)|(?<function>\b\w+(?=\s*\())/g,
  json: /(?<key>"(?:\\.|[^"\\])*"(?=\s*:))|(?<string>"(?:\\.|[^"\\])*")|(?<number>-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)|(?<keyword>\b(?:true|false|null)\b)/gi,
};
function highlight(source, language) {
  let html = '', offset = 0;
  for (const match of source.matchAll(syntax[language === "mongoRef" ? "mongo" : language])) {
    const token = Object.keys(match.groups).find(name => match.groups[name] !== undefined);
    html += escape(source.slice(offset, match.index));
    html += `<span class="syntax-${token}">${escape(match[0])}</span>`;
    offset = match.index + match[0].length;
  }
  return html + escape(source.slice(offset));
}
function codeBlock(source, language) {
  return `<pre class="code-block"><code>${highlight(source, language)}</code></pre>`;
}
function resultPreview(preview, expanded = false) {
  return `<details${expanded ? ' open' : ''}><summary>Result preview (${preview.length})</summary>${codeBlock(JSON.stringify(preview, null, 2), 'json')}</details>`;
}
const names = { postgres: 'PostgreSQL', mongo: 'MongoDB embedded', mongoRef: 'MongoDB referencing' };
function formatDuration(value) {
  if (!Number.isFinite(value)) return '—';
  const seconds = Math.abs(value) >= 1000;
  return `${(seconds ? value / 1000 : value).toLocaleString(undefined, { maximumFractionDigits: 3 })} ${seconds ? 's' : 'ms'}`;
}
const operationTitle = row => row.queryId === 'insert' ? `Insert ${row.recordsPerEntity.toLocaleString()} per entity` : queries.find(query => query.id === row.queryId)?.title || row.queryId;
let queries = [], jobs = [], busy = false, polling = null;
let comparisonMetric = 'operationMs', comparisonStatistic = 'avg';
const analysisOperations = { on: '', off: '' };
const statistics = { avg: 'Mean', med: 'Median', 'p(95)': 'p95', 'p(99)': 'p99', min: 'Minimum', max: 'Maximum' };
function pairedResults(results) {
  const pairs = new Map();
  for (const row of results) {
    if (!pairs.has(row.queryId)) pairs.set(row.queryId, { title: operationTitle(row) });
    pairs.get(row.queryId)[row.database] = row;
  }
  return [...pairs.values()];
}
function timingCell(database, value, maximum, faster) {
  if (!Number.isFinite(value)) return `<td class="timing-cell muted" data-label="${names[database]}">—</td>`;
  const width = maximum > 0 ? Math.min(100, value / maximum * 100) : 0;
  return `<td class="timing-cell ${faster ? 'faster' : ''}" data-label="${names[database]}"><strong>${formatDuration(value)}</strong><div class="timing-track" aria-hidden="true"><span class="timing-bar ${database}" style="width:${width}%"></span></div></td>`;
}
function databaseComparison(results) {
  const targets = Object.keys(names).filter(db => results.some(row => row.database === db));
  return `<div class="scroll"><table class="comparison-table"><thead><tr><th>Operation</th>${targets.map(db => `<th>${names[db]}</th>`).join('')}<th>Fastest in this run</th></tr></thead><tbody>${pairedResults(results).map(pair => {
    const values = targets.map(db => pair[db]?.[comparisonMetric]?.[comparisonStatistic]);
    const valid = values.filter(Number.isFinite);
    const minimum = Math.min(...valid), maximum = Math.max(...valid);
    const winners = targets.filter((db, i) => Number.isFinite(values[i]) && Math.abs(values[i] - minimum) < 0.0005);
    return `<tr><th scope="row">${escape(pair.title)}</th>${targets.map((db, i) => timingCell(db, values[i], maximum, valid.length > 1 && winners.includes(db))).join('')}<td class="difference-cell">${valid.length > 1 ? winners.map(db => names[db]).join(' / ') : 'Multiple databases needed'}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function statisticalAnalysis(phase, request = {}) {
  if (!phase.results?.some(row => row.analysis)) return '<p class="muted">Run a new k6 suite to collect individual timings for statistical analysis.</p>';
  const mode = phase.indexed ? 'on' : 'off';
  const operations = [...new Map(phase.results.map(row => [row.queryId, operationTitle(row)])).entries()];
  const selected = operations.some(([id]) => id === analysisOperations[mode]) ? analysisOperations[mode] : operations[0][0];
  const rows = phase.results.filter(row => row.queryId === selected);
  const available = rows.map(row => row.analysis?.[comparisonMetric]).filter(stats => stats?.n > 0);
  const minimum = Math.min(0, ...available.map(stats => stats.confidence95?.lower ?? stats.mean));
  const maximum = Math.max(0, ...available.map(stats => stats.confidence95?.upper ?? stats.mean));
  const position = value => maximum > minimum ? (value - minimum) / (maximum - minimum) * 100 : 50;
  const concurrent = request.vus > 1;
  const note = concurrent ? 'Confidence intervals are omitted for concurrent runs because requests can affect each other. Use one virtual user to estimate an interval for the mean.' : available.some(stats => stats.n < 2) ? 'At least two measurements per database are needed to estimate variability and a confidence interval.' : available.some(stats => stats.n < 10) ? 'Few measurements: variability and confidence intervals can be unstable. Increase iterations and repeat the run before drawing conclusions.' : 'These are estimates from repeated requests within this run, not independent benchmark runs.';
  return `<section class="statistical-analysis"><div class="section-header"><h3>Statistical analysis</h3><label class="inline">Operation<select data-analysis-mode="${mode}">${operations.map(([id, title]) => `<option value="${escape(id)}" ${id === selected ? 'selected' : ''}>${escape(title)}</option>`).join('')}</select></label></div>
    <p class="muted">${comparisonMetric === 'operationMs' ? 'Full operation' : 'Database calls only'} · warm-up excluded · ${request.vus || 1} virtual user(s). ${note}</p>
    <div class="confidence-chart" aria-label="Mean durations and approximate 95 percent confidence intervals on a shared scale">
      ${rows.map(row => {
        const stats = row.analysis?.[comparisonMetric];
        if (!stats?.n) return `<div class="confidence-row"><span>${names[row.database]}</span><span>No samples</span></div>`;
        const interval = stats.confidence95;
        return `<div class="confidence-row"><span>${names[row.database]}</span><div class="confidence-track" aria-hidden="true">${interval ? `<span class="confidence-interval ${row.database}" style="left:${position(interval.lower)}%;width:${position(interval.upper) - position(interval.lower)}%"></span>` : ''}<span class="confidence-mean ${row.database}" style="left:${position(stats.mean)}%"></span></div><span>${formatDuration(stats.mean)}${interval ? ` ± ${formatDuration(interval.margin)}` : ' · mean only'}</span></div>`;
      }).join('')}
    </div>
    <p class="muted">Dot = mean; line = approximate 95% confidence interval for the mean. All rows share the same scale (${formatDuration(minimum)} to ${formatDuration(maximum)}).</p>
    <div class="scroll"><table class="analysis-table"><thead><tr><th>Database</th><th>Samples</th><th>Mean</th><th>Median</th><th>Sample SD</th><th>CV</th><th>95% interval for mean</th><th>p95</th></tr></thead><tbody>${rows.map(row => {
      const stats = row.analysis?.[comparisonMetric];
      if (!stats) return `<tr><th>${names[row.database]}</th><td colspan="7">No sample data</td></tr>`;
      return `<tr><th scope="row">${names[row.database]}</th><td>${stats.n}${request.iterations ? ` / ${request.iterations}` : ''}</td><td>${formatDuration(stats.mean)}</td><td>${formatDuration(stats.median)}</td><td>${formatDuration(stats.standardDeviation)}</td><td>${Number.isFinite(stats.coefficientOfVariation) ? `${stats.coefficientOfVariation.toLocaleString(undefined, { maximumFractionDigits: 1 })}%` : '—'}</td><td>${stats.confidence95 ? `${formatDuration(stats.confidence95.lower)} to ${formatDuration(stats.confidence95.upper)}` : concurrent ? 'Use 1 virtual user' : 'Need ≥2 samples'}</td><td>${formatDuration(stats.p95)}</td></tr>`;
    }).join('')}</tbody></table></div>
    <details><summary>How to read these statistics</summary><p>Sample SD describes how much individual timings vary. CV is SD divided by the mean; a larger percentage means more relative variation. p95 describes the slower end of measured requests, while the confidence interval estimates uncertainty about the mean.</p><p>The approximate Student-t interval assumes independent timings and an approximately normal sampling distribution of the mean. Caching, fixed database order, skew and shared system load can affect that assumption. A negative lower limit can occur with small, noisy samples; it does not imply negative execution time. These intervals do not establish a statistically significant winner. Samples and calculated statistics are included in the result JSON.</p></details>
  </section>`;
}
async function api(path, body) {
  let response;
  try {
    response = await fetch(`${basePath}/api/benchmark/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  } catch {
    throw new Error('Connection to the benchmark server was interrupted. Wait for the containers to finish starting, then click Refresh to reconnect.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error([data.error || 'Request failed', ...(data.issues || []).map(issue => `${issue.field}: ${issue.message}`)].join('\n'));
  return data;
}
function fail(error) { const box = document.querySelector('#error'); box.textContent = error.message; box.hidden = false; }
function lock(value) { busy = value; document.querySelectorAll('[data-action]').forEach(button => button.disabled = value); }
function renderHistory() {
  const latest = jobs.find(job => ['suite', 'insert', 'query', 'custom'].includes(job.action));
  if (latest) document.querySelector('#open-grafana').href = grafanaRunUrl(latest);
  document.querySelector('#history').innerHTML = jobs.length ? `<div class="scroll"><table><thead><tr><th>Started</th><th>Operation</th><th>Status</th><th>Total runtime</th><th></th></tr></thead><tbody>${jobs.map(job => `<tr><td>${escape(new Date(job.startedAt).toLocaleString())}</td><td>${escape(job.action)}</td><td>${escape(job.status)}</td><td>${formatDuration(job.durationMs)}</td><td><button data-job="${job.id}">View result</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No runs recorded.</p>';
  document.querySelectorAll('[data-job]').forEach(button => button.onclick = () => { renderJob(jobs.find(job => job.id === button.dataset.job)); document.querySelector('#job-panel').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
}
function grafanaRunUrl(job) {
  const params = new URLSearchParams({ orgId: '1', 'var-run_id': job.id, from: String(Date.parse(job.startedAt) - 10000), to: job.finishedAt ? String(Date.parse(job.finishedAt) + 10000) : 'now', refresh: '' });
  const request = job.result?.request || {};
  const operation = request.queryId || (job.action === 'suite' ? (request.workload === 'inserts' ? 'insert' : 'find-all') : job.action);
  params.set('var-operation', operation);
  return `${basePath}/grafana/d/zoo-benchmarks/zoo-benchmarks?${params}`;
}
function renderJob(job) {
  document.querySelector('#job-grafana').href = grafanaRunUrl(job);
  document.querySelector('#job-panel').hidden = false;
  document.querySelector('#job-title').textContent = `${job.action} · ${job.status}`;
  document.querySelector('#job-progress').textContent = `${job.progress}${job.durationMs !== undefined ? ` · ${formatDuration(job.durationMs)} total` : ''}`;
  const result = job.result || {};
  let html = job.error ? `<div class="error">${escape(job.error)}<p>Inspect the recorded operations below for any completed writes.</p></div>` : '';
  if (job.telemetryError) html += `<p class="error">Grafana reporting: ${escape(job.telemetryError)}. Benchmark results remain available here.</p>`;
  if (result.generationMs !== undefined) html += `<p class="muted">Data generation: ${formatDuration(result.generationMs)} · Planner statistics: ${formatDuration(result.analyzeMs)}</p>`;
  if (job.action === 'custom') html += '<p class="muted">Custom query results</p><div class="custom-results">';
  for (const operation of result.operations || []) {
    html += `<div class="operation"><h3>${names[operation.database]}</h3>`;
    if (operation.queryId) {
      const custom = operation.queryId === 'custom';
      html += `<p>${operation.rows.toLocaleString()} ${custom ? 'rows / documents' : operation.queryId.startsWith('find') ? 'rows / documents returned' : 'rows / documents matched'} · Database: <strong>${formatDuration(operation.databaseMs)}</strong>${custom ? '' : ` · Embedded sync: ${formatDuration(operation.syncMs)}`} · Total: ${formatDuration(operation.totalMs)}</p><p class="muted">${custom ? `Command: ${escape(operation.command)} · ${operation.committed ? 'Changes saved.' : 'No changes kept.'}` : operation.committed ? 'Changes committed.' : 'No changes kept.'}${operation.modified !== null ? ` MongoDB modified ${operation.modified} documents.` : ''}${custom ? '' : ` · Benchmark index ${operation.indexEnabled ? 'on' : 'off'}`}</p>`;
      if (operation.expectedError) html += `<p><strong>Rejected as expected (${escape(operation.expectedError.code)})</strong></p><pre>${escape(operation.expectedError.message)}</pre>`;
      if (custom) {
        const source = result.request[operation.database === 'postgres' ? 'sql' : operation.database] ?? result.request.mongo;
        html += `<details><summary>Executed query</summary>${codeBlock(source, operation.database)}</details>`;
      }
      if (operation.preview.length) html += resultPreview(operation.preview);
      renderQueryResult(operation);
    } else html += `<p><strong>${formatDuration(operation.durationMs)}</strong>${operation.totalRecords ? ` · ${operation.recordsPerEntity.toLocaleString()} per entity / ${operation.totalRecords.toLocaleString()} total records` : ''}${operation.enabled !== undefined ? ` · Benchmark index ${operation.enabled ? 'enabled' : 'disabled'}` : ''}</p>`;
    html += '</div>';
  }
  if (job.action === 'custom') html += '</div>';
  if (result.phases?.some(phase => phase.results?.length)) {
    html += `<div class="comparison-controls"><h3>PostgreSQL vs MongoDB embedded vs referencing</h3><div class="actions"><label>Timing<select id="comparison-metric"><option value="operationMs" ${comparisonMetric === 'operationMs' ? 'selected' : ''}>Full operation</option><option value="databaseMs" ${comparisonMetric === 'databaseMs' ? 'selected' : ''}>Database calls only</option></select></label><label>Statistic<select id="comparison-statistic">${Object.entries(statistics).map(([value, title]) => `<option value="${value}" ${comparisonStatistic === value ? 'selected' : ''}>${title}</option>`).join('')}</select></label></div></div><p class="muted comparison-note">${comparisonMetric === 'operationMs' ? 'Includes transaction handling, data preparation and embedded maintenance; inserts also include generation.' : 'Measures driver calls and result consumption; query embedded-maintenance time is excluded.'} Lower is faster. Each group of bars has its own scale.</p>`;
  }
  for (const phase of result.phases || []) {
    html += `<h3>${phase.indexed ? 'With' : 'Without'} benchmark index</h3><p class="muted">Index setup: ${formatDuration((phase.indexOperations || []).reduce((sum, operation) => sum + operation.durationMs, 0))} · Planner statistics: ${formatDuration(phase.analyzeMs)} · Warm-up: ${formatDuration(phase.warmupMs)}</p>`;
    if (phase.results?.length) html += databaseComparison(phase.results) + `<details><summary>Detailed k6 statistics</summary><div class="scroll"><table><thead><tr><th>Database</th><th>Operation</th><th>DB mean</th><th>DB p95</th><th>DB min</th><th>DB max</th><th>Generation mean</th><th>Operation mean</th></tr></thead><tbody>${phase.results.map(row => `<tr><td>${names[row.database]}</td><td>${escape(operationTitle(row))}</td><td>${formatDuration(row.databaseMs?.avg)}</td><td>${formatDuration(row.databaseMs?.['p(95)'])}</td><td>${formatDuration(row.databaseMs?.min)}</td><td>${formatDuration(row.databaseMs?.max)}</td><td>${formatDuration(row.generationMs?.avg)}</td><td>${formatDuration(row.operationMs?.avg)}</td></tr>`).join('')}</tbody></table></div></details>`;
    if (phase.results?.length) html += statisticalAnalysis(phase, result.request);
    const metrics = phase.summary?.metrics;
    if (metrics) html += `<p>HTTP requests: ${metrics.http_reqs?.values.count || 0} · HTTP mean: ${formatDuration(metrics.http_req_duration?.values.avg)} · HTTP p95: ${formatDuration(metrics.http_req_duration?.values['p(95)'])} · Failure rate: ${((metrics.http_req_failed?.values.rate || 0) * 100).toFixed(2)}%</p>`;
    if (phase.log) html += `<details><summary>k6 output</summary><pre>${escape(phase.log)}</pre></details>`;
  }
  if (result.phases?.length === 2 && result.phases.every(phase => phase.results?.length)) {
    const without = result.phases.find(phase => !phase.indexed), withIndex = result.phases.find(phase => phase.indexed);
    html += `<details><summary>Index comparison · database mean</summary><div class="scroll"><table><thead><tr><th>Database</th><th>Operation</th><th>Without index (mean)</th><th>With index (mean)</th><th>Without / with</th></tr></thead><tbody>${without.results.map(row => {
      const indexed = withIndex.results.find(other => other.database === row.database && other.queryId === row.queryId);
      const ratio = indexed?.databaseMs?.avg > 0 ? `${(row.databaseMs.avg / indexed.databaseMs.avg).toFixed(2)}×` : '—';
      return `<tr><td>${names[row.database]}</td><td>${escape(operationTitle(row))}</td><td>${formatDuration(row.databaseMs?.avg)}</td><td>${formatDuration(indexed?.databaseMs?.avg)}</td><td>${ratio}</td></tr>`;
    }).join('')}</tbody></table></div></details>`;
  }
  if (['insert', 'query', 'custom'].includes(job.action) && job.status === 'completed') html += '<p class="muted">Use a k6 suite with repeated iterations to see statistical analysis.</p>';
  html += `<details><summary>Full result JSON</summary>${codeBlock(JSON.stringify(job, null, 2), 'json')}</details>`;
  document.querySelector('#job-result').innerHTML = html;
  document.querySelectorAll('[data-analysis-mode]').forEach(select => { select.onchange = event => { const mode = event.target.dataset.analysisMode; analysisOperations[mode] = event.target.value; renderJob(job); document.querySelector(`[data-analysis-mode="${mode}"]`).focus(); }; });
  const metric = document.querySelector('#comparison-metric');
  if (metric) metric.onchange = event => { comparisonMetric = event.target.value; renderJob(job); document.querySelector('#comparison-metric').focus(); };
  const statistic = document.querySelector('#comparison-statistic');
  if (statistic) statistic.onchange = event => { comparisonStatistic = event.target.value; renderJob(job); document.querySelector('#comparison-statistic').focus(); };
}
async function refresh() {
  const state = await api('state');
  document.querySelector('#state').innerHTML = `<div class="scroll"><table><thead><tr><th>Database</th><th>Enclosures</th><th>Employees</th><th>Animals</th><th>Checkups</th><th>Benchmark index</th></tr></thead><tbody>${Object.keys(names).map(database => `<tr><td>${names[database]}</td>${['enclosures', 'employees', 'animals', 'checkups'].map(entity => `<td>${state.counts[database][entity].toLocaleString()}</td>`).join('')}<td>${state.indexes[database] ? 'On' : 'Off'}</td></tr>`).join('')}</tbody></table></div>`;
  document.querySelector('#k6-status').textContent = state.k6Available ? 'k6 is available.' : 'k6 is unavailable. Start the backend container to use it.';
  lock(!!state.active);
  jobs = await api('jobs'); renderHistory();
  document.querySelector('#error').hidden = true;
  if (state.active && !polling) watch(state.active.id);
}
function watch(id) {
  if (polling) clearTimeout(polling);
  const tick = async () => {
    try {
      const job = await api(`jobs/${id}`);
      jobs = [job, ...jobs.filter(existing => existing.id !== id)].slice(0, 50);
      renderJob(job); renderHistory();
      if (job.status === 'running') polling = setTimeout(tick, 1000);
      else { polling = null; lock(false); await refresh(); }
    } catch (error) { polling = null; lock(false); fail(error); }
  };
  polling = setTimeout(tick, 100);
}
async function start(body) {
  if (busy) return;
  document.querySelector('#error').hidden = true;
  lock(true);
  try { const job = await api('jobs', body); renderJob(job); watch(job.id); }
  catch (error) { lock(false); fail(error); }
}
function renderQueryResult(operation) {
  const cell = document.querySelector(`[data-result="${operation.queryId}-${operation.database}"]`);
  if (!cell) return;
  const timing = `${formatDuration(operation.databaseMs)} database · ${formatDuration(operation.totalMs)} total`;
  const status = operation.expectedError
    ? `Rejected as expected (${operation.expectedError.code}) · ${timing}`
    : `${timing} · ${operation.rows.toLocaleString()} rows / documents`;
  const preview = operation.preview.length || operation.queryId === 'custom' || operation.queryId.startsWith('find');
  cell.innerHTML = `<p class="muted">${escape(status)}</p>${operation.expectedError
    ? `<pre>${escape(operation.expectedError.message)}</pre>`
    : preview ? resultPreview(operation.preview, true) : ''}`;
}
function renderQueries() {
  document.querySelector('#queries').innerHTML = queries.map(query => `<article class="panel query"><div class="section-header"><h3>${escape(query.title)}</h3><button data-both="${query.id}" data-action>Run all three</button></div><div class="code-pair">${Object.keys(names).map(database => `<div><div class="section-header"><strong>${names[database]}</strong><button data-query="${query.id}" data-db="${database}" data-action>Run</button></div><div class="preset-source">${codeBlock(database === 'postgres' ? query.sql : query[database] || query.mongo, database)}</div><div data-result="${query.id}-${database}" aria-live="polite"><p class="muted">Not run yet.</p></div></div>`).join('')}</div></article>`).join('');
  const run = (target, queryId) => {
    const commit = document.querySelector('#commit-mode').value === 'commit';
    if (commit && ['update', 'delete'].includes(queries.find(query => query.id === queryId).kind) && !window.confirm(`Apply this ${queryId} operation to ${['both', 'all'].includes(target) ? (target === 'all' ? 'all three databases' : 'both databases') : names[target]}? Changes will be kept.`)) return;
    start({ action: 'query', target, queryId, commit });
  };
  document.querySelectorAll('[data-query]').forEach(button => button.onclick = () => run(button.dataset.db, button.dataset.query));
  document.querySelectorAll('[data-both]').forEach(button => button.onclick = () => run('all', button.dataset.both));
}
function setupEditors() {
  const sql = document.querySelector('#custom-sql'), mongo = document.querySelector('#custom-mongo'), mongoRef = document.querySelector('#custom-mongoRef');
  sql.value = 'SELECT * FROM checkups LIMIT 25;';
  mongo.value = mongoRef.value = 'db.checkups.find({}).limit(25)';
  try {
    const drafts = JSON.parse(localStorage.getItem(draftKey) || '{}');
    if (typeof drafts.sql === 'string') sql.value = drafts.sql;
    if (typeof drafts.mongo === 'string') mongo.value = drafts.mongo;
    if (typeof drafts.mongoRef === 'string') mongoRef.value = drafts.mongoRef;
  } catch {}
  const save = () => { try { localStorage.setItem(draftKey, JSON.stringify({ sql: sql.value, mongo: mongo.value, mongoRef: mongoRef.value })); } catch {} };
  const editors = [[sql, 'postgres'], [mongo, 'mongo'], [mongoRef, 'mongoRef']];
  const updateEditor = (editor, language) => {
    editor.previousElementSibling.innerHTML = `<span>${highlight(editor.value, language)}</span>\n`;
  };
  for (const [editor, language] of editors) {
    const backdrop = editor.previousElementSibling;
    editor.onscroll = () => {
      backdrop.scrollTop = editor.scrollTop;
      backdrop.scrollLeft = editor.scrollLeft;
    };
    editor.oninput = () => { updateEditor(editor, language); editor.onscroll(); save(); };
    updateEditor(editor, language);
  }
  document.querySelector('#custom-preset').innerHTML += queries.map(query => `<option value="${query.id}">${escape(query.title)}</option>`).join('');
  document.querySelector('#load-custom-preset').onclick = () => {
    const query = queries.find(query => query.id === document.querySelector('#custom-preset').value);
    if (query) { sql.value = query.sql; mongo.value = query.mongo; mongoRef.value = query.mongoRef || query.mongo; for (const [editor] of editors) editor.oninput(); }
  };
  const run = async target => {
    const body = { action: 'custom', target, commit: false,
      ...(['postgres', 'all'].includes(target) ? { sql: sql.value } : {}),
      ...(['mongo', 'all'].includes(target) ? { mongo: mongo.value } : {}),
      ...(['mongoRef', 'all'].includes(target) ? { mongoRef: mongoRef.value } : {}),
    };
    await start(body);
  };
  for (const target of ['postgres', 'mongo', 'mongoRef', 'all']) document.querySelector(`#run-custom-${target}`).onclick = () => run(target);
  for (const [editor, target] of [[sql, 'postgres'], [mongo, 'mongo'], [mongoRef, 'mongoRef']]) editor.onkeydown = event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); document.querySelector(`#run-custom-${target}`).click(); }
  };
}
const basePath = location.pathname.startsWith('/cloud/') ? '/cloud' : '';
const draftKey = basePath ? 'zoo-cloud-query-drafts' : 'zoo-query-drafts';
document.querySelector(basePath ? '#nav-cloud' : '#nav-local').setAttribute('aria-current', 'page');
document.querySelector('#open-grafana').href = `${basePath}/grafana/d/zoo-benchmarks/zoo-benchmarks?orgId=1&refresh=`;
let initialized = false;
document.querySelector('#refresh').onclick = () => (initialized ? refresh() : initialize()).catch(fail);
document.querySelector('#insert-form').onsubmit = event => { event.preventDefault(); const fields = Object.fromEntries(new FormData(event.target)); start({ action: 'insert', target: fields.target, count: Number(fields.count), seed: Number(fields.seed) }); };
document.querySelector('#suite-form').onsubmit = event => { event.preventDefault(); const fields = Object.fromEntries(new FormData(event.target)); start({ action: 'suite', target: fields.target, indexes: fields.indexes, iterations: Number(fields.iterations), vus: Number(fields.vus), workload: fields.workload, insertCount: Number(fields.insertCount), seed: Number(fields.seed) }); };
for (const [id, enabled] of [['indexes-on', true], ['indexes-off', false]]) document.querySelector(`#${id}`).onclick = () => start({ action: 'indexes', target: document.querySelector('#index-target').value, enabled });
document.querySelector('#reset').onclick = () => { if (window.confirm('Reset all three databases? All animals, enclosures, employees and checkups will be deleted. This cannot be undone.')) start({ action: 'reset', confirm: 'RESET ALL DATABASES' }); };
document.querySelector('#download').onclick = () => {
  const blob = new Blob([JSON.stringify(jobs, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `zoo-benchmarks-${new Date().toISOString().replaceAll(':', '-')}.json`; link.click(); URL.revokeObjectURL(url);
};
async function initialize() {
  const catalog = await api('catalog');
  queries = catalog.queries;
  if (catalog.environment?.mode === 'cloud') {
    Object.assign(names, catalog.environment.labels);
    document.querySelector('h1').textContent = 'Cloud benchmark: Azure vs Atlas';
    document.title = 'Azure vs Atlas benchmark';
    document.querySelector('#environment').textContent = `Cloud data: Azure schema ${catalog.environment.postgresSchema}; Atlas databases ${catalog.environment.mongoDatabase} and ${catalog.environment.mongoReferenceDatabase}.`;
    document.querySelectorAll('select[name="target"] option, #index-target option').forEach(option => {
      option.textContent = names[option.value] || (option.value === 'all' ? 'Azure + both Atlas models' : 'Azure + Atlas embedded');
    });
    for (const [editor, database] of [['custom-sql', 'postgres'], ['custom-mongo', 'mongo'], ['custom-mongoRef', 'mongoRef']]) {
      document.querySelector(`label[for="${editor}"]`).textContent = names[database];
    }
    document.querySelector('#run-custom-postgres').textContent = 'Run Azure PostgreSQL';
  } else document.querySelector('#environment').textContent = 'Local databases';
  renderQueries(); setupEditors(); initialized = true; await refresh();
}
await initialize().catch(fail);
