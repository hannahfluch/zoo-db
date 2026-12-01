# Test / benchmark frontend

Start the stack with `docker compose up -d --build` and open
**http://localhost:8081**. The data frontend stays at port 8080. Configure
`BENCHMARK_PORT` in `.env` to use another port.

## Azure PostgreSQL vs MongoDB Atlas

The cloud stack runs the same benchmark service against Azure PostgreSQL and
Atlas. It includes both embedded and referencing MongoDB models. The database
engines, data models, hosting tiers and network paths all affect these results;
this comparison does not isolate a provider-only performance difference.

Your root `.env` needs these two connection URIs (passwords must be URI encoded):

```dotenv
AZURE_CONNECTION_STRING=postgresql://USER:PASSWORD@HOST:5432/DATABASE
ATLAS_MONGODB_URI=mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/
```

Use the Azure PostgreSQL URI, rather than a Cosmos DB key or connection string.
Allow the machine running the backend through Azure's firewall and Atlas Network
Access, including DNS/SRV resolution and outbound database traffic. The Azure
user needs permission to create a schema and its tables, and the Atlas database
user needs read/write and collection/index creation permissions for both benchmark
databases. Atlas must support transactions for the rollback workloads.

From the repository root:

```sh
docker compose up -d --build
```

Open **http://localhost:8081/cloud/**, or choose **Cloud · Azure vs Atlas** in
benchmark navigation. **Local benchmarks** returns to `/`. The header, query
panels and charts identify **Azure PostgreSQL**, **Atlas embedded** and **Atlas
referencing**. Cloud API calls use `/cloud/api/`; cloud Grafana is under
`/cloud/grafana/`. Local requests continue to use `/api/` and `/grafana/`.
Custom query drafts, job history and monitoring data stay separate for each mode.

The regular Compose stack starts the local and cloud backends, plus their
InfluxDB and Grafana services together. No profile or separate startup command is
needed. Cloud services publish no additional host ports. Configure the cloud
credentials in `.env` before startup; local services remain usable if a cloud
connection fails. Inspect cloud connection errors with
`docker compose logs cloud-backend`.

At startup the backend creates an empty PostgreSQL schema `zoo_benchmark`, plus
Atlas databases `zoo_benchmark` and `zoo_benchmark_referenced`, their collections,
and uniqueness indexes. Both MongoDB models install the same strict
[schema validation](mongodb-structure.md#database-schema-validation) used locally,
including on existing collections. The Atlas database user must be allowed to
create collections, run `collMod`, and create indexes. It does not import the local seed. Existing complete
benchmark schemas are reused; incomplete schemas fail startup. PostgreSQL uses
only the benchmark schema in its search path. The database name in the Atlas URI
does not select the fixture database. Both drivers verify TLS certificates;
Azure's URI SSL mode is forced to `verify-full`.

1. Select **Azure + both Atlas models**, choose the record count and seed, and
   insert one shared batch. This commits fixtures on all three targets.
2. Run individual presets, including the duplicate-email test, or use the custom
   SQL/MongoDB editors. Individual write presets roll back by default; custom
   editors discard changes after timing them.
3. Run a k6 suite with the same targets, dataset, index modes and workload. Start
   with one virtual user and increase iterations for meaningful samples. k6
   writes roll back, and the suite restores the original benchmark index settings.
4. Download the result JSON; each job includes credential-free environment,
   provider-label and namespace metadata. Grafana uses the same database keys as
   local runs (`postgres`, `mongo`, `mongoRef`) in its separate cloud metrics store.

Cloud mode accepts optional `CLOUD_POSTGRES_SCHEMA`, `CLOUD_MONGO_DATABASE`, and
`CLOUD_MONGO_REFERENCE_DATABASE` settings. Each name must be `zoo_benchmark` or
start with `zoo_benchmark_`, use lowercase letters/digits/underscores, and fit in
63 characters. The two MongoDB names must differ. Change these to start a fresh
comparison. The dashboard reset clears the selected cloud benchmark namespaces.
The shared site port is configured with `BENCHMARK_PORT`. Set
`CLOUD_GRAFANA_ROOT_URL` when using a custom hostname or port, ending in `/cloud/grafana/`.

For a small automated live query comparison, run from `backend/`:

```sh
bun run test:cloud
```

This explicitly loads the root `.env`, creates fresh randomly named benchmark
namespaces, inserts 100 related records per entity, verifies preset counts and
projected/joined values across all three targets, tests the custom-query path,
and drops its test schema/databases afterward. These live tests are opt-in and
use the configured cloud services. The ordinary `bun test` does not contact them.

For backend development without containers, `bun run start:cloud` loads the same
root `.env`. Install k6 or set `K6_BIN` to run suites, and set `PORT=3100` if the
local backend already uses port 3000. No frontend or monitoring services are
started by that command. Normal `bun run start` and `compose.yaml` retain their
local connection behavior even when cloud credentials exist in `.env`.

Stop only the cloud services with:

```sh
docker compose stop cloud-backend cloud-influxdb cloud-grafana
```

This preserves cloud fixture data and monitoring volumes. The earlier standalone
`compose.cloud.yaml` remains available for a separate cloud-only stack at port
8181; use the main Compose stack for the integrated `/cloud/` subpage.
Atlas startup avoids replica-set administration commands, which are
[restricted in Atlas](https://www.mongodb.com/docs/atlas/unsupported-commands/),
and checks readiness using the supported
[`hello` command](https://www.mongodb.com/docs/manual/reference/command/hello/).

## Data and reset

The batch buttons insert **100, 1,000, or 100,000 records into each entity**:
enclosures, employees, animals, and checkups. That is 400, 4,000, or 400,000 new
records per database. Batches append. Select both databases to reuse the same
generated values and PostgreSQL-assigned IDs in MongoDB. The random seed controls
the generated attributes and relationships; a random batch identifier keeps names
and emails unique when appending the same seed again.

Generation uses bulk writes in chunks of 1,000. PostgreSQL foreign keys and
MongoDB enclosure, parent, children, and recent-checkup views remain consistent.
Each database inserts its batch transactionally. The two databases commit
separately; if one fails after the other completes, the run records the successful
operation and the failure. Reset both and rerun to obtain matching datasets.

Reset clears the four entities in both databases and restarts PostgreSQL identity
sequences. It preserves indexes, collection definitions, database users, and the
MongoDB replica set. The frontend asks for confirmation. Reset, generation,
insertion, index changes, and queries all record runtime; PostgreSQL planner
statistics are refreshed after insertion.

## Queries

The frontend displays seven regular paired SQL and MongoDB presets and one
schema-violation test from
`backend/src/benchmark-queries.ts`, each with a run button for either or both
databases. They operate on checkups:

| Operation | Equivalent behavior |
| --- | --- |
| Find without filter | All checkups |
| Find with filter | Examination date on or after 2026-01-01 UTC |
| Find with filter and projection | Same filter, returning examination date and notes |
| Find with filter, projection and sort | Same projected fields, sorted by examination date descending, then string ID descending |
| Update with filter | Set notes to `Benchmark reviewed` for dates on or after 2026-01-01 UTC |
| Update without filter | Set notes to `Benchmark reviewed` for all checkups |
| Delete with filter | Delete checkups before 2025-01-01 UTC |

MongoDB code uses normal `db.checkups.find(...)`, `updateMany(...)`,
`deleteMany(...)`, `ISODate(...)`, and `.sort(...)` syntax. The backend executes
these fixed presets through the database drivers. Their code panels remain
fixed; the separate custom-query section provides editable SQL and MongoDB text. PostgreSQL's snake_case columns map to MongoDB's
camelCase fields. Full records retain their native relational/document shapes;
projected query results have matching fields and values.

Finds consume the **entire cursor/result set**. The response shows at most 25
rows/documents as a preview. Updates report matched rows/documents; MongoDB also
reports documents whose values actually changed. Repeating an update can therefore
match records without modifying them.

Individual write queries roll back by default. Select **Keep changes** to commit
an update or delete after confirming it. MongoDB updates its embedded animal and
employee checkups in the same transaction. The delete predicate removes the oldest
examinations, so removing matching embedded entries preserves the latest remaining
history without leaving gaps.

## Schema violation test

The additional **Schema violation: duplicate employee email** preset attempts to
insert two employees with the same email. PostgreSQL rejects it with error code
`23505`; MongoDB rejects it with `11000`. The frontend shows the actual database
message and recorded runtime for each database. An expected rejection counts as a
successful test; accepting the duplicate or another error fails the run.

The preset always rolls back, even with **Keep changes** selected. It works on an
empty database and leaves no employees behind. It is run individually with the
preset buttons and is excluded from the regular seven-query k6 workload.

## Custom query editors

The **Custom queries** section has independent SQL and MongoDB editors, individual
run buttons, and **Run both editors**. Load any preset into both editors, edit the
text, and run it. Ctrl+Enter runs the focused editor. Drafts are kept in browser
local storage. Each run is recorded in history with the executed text, affected or
returned count, database/operation runtime, and up to 25 preview rows/documents.
Both editors execute independently; the application does not assume arbitrary
edited queries are equivalent.

SQL accepts one `SELECT`, `WITH`, `INSERT`, `UPDATE`, `DELETE`, or `EXPLAIN`
statement, including joins, CTEs, projections, sorting, limits, and `RETURNING`.
PostgreSQL's extended-query protocol enforces the single-statement boundary.
Transaction-control and schema commands are not editor operations.

MongoDB accepts a single expression on one of the four collections, using
`db.checkups...` or `db.getCollection("checkups")...`:

- `find`, `findOne`, `aggregate`, `countDocuments`, and `distinct`.
- `insertOne`, `insertMany`, `updateOne`, `updateMany`, `replaceOne`, `deleteOne`,
  and `deleteMany`.
- Cursor methods `sort`, `project`, `skip`, `limit`, and `hint`, optionally ending
  with `toArray()`.
- Literal objects, arrays, strings, numbers, booleans, null, regular expressions,
  `ISODate(...)`, `new Date(...)`, and `ObjectId(...)` values.

MongoDB text is parsed into supported driver calls; it does not execute JavaScript
functions, variables, or general shell scripts in the backend. Read aggregation
pipelines work inside the transaction. Invalid syntax and database errors appear
in the recorded run.

Custom runs roll back by default. **Keep changes** commits the raw database
operation after confirmation. Raw MongoDB writes bypass embedded-copy maintenance
and relationship validation, so use the data frontend or managed presets for
writes that must keep the application model synchronized. Custom runs have a
120-second statement/operation timeout; finds consume their complete result and
only truncate the preview. PostgreSQL sequences can advance after rolled-back
inserts.

Custom-editor executions are timed individually. The k6 suite continues to use the
fixed presets and its configured insert workload, independently of editor drafts.

## With and without indexes

Index controls explicitly create or remove one optional benchmark index:

- PostgreSQL: `checkups (checked_at DESC, (checkup_id::text) DESC)`.
- MongoDB: `checkups { checkedAt: -1, _id: -1 }`.

Both are named `benchmark_checkups_date_idx`. They support the same examination
date filter and ordering. The benchmark UI reports whether each database currently
has this index. No benchmark indexes are created during normal application
startup. Primary-key and uniqueness indexes remain in both modes.

The suite can run without the index, with it, or compare both modes. It restores
the initial index settings afterward, including after a failed run. PostgreSQL
statistics are refreshed for each mode, followed by one unmeasured warm-up pass.
The comparison table shows means side by side. Indexes need not improve every
query: scans, small datasets, and write maintenance have different costs.

Each operation shows PostgreSQL and MongoDB side by side, with paired bars, the
faster measured database, the absolute difference, and the time ratio. Select full
operation time or database-call time, then mean, median, p95, p99, minimum, or
maximum. Bars use a separate scale for each operation. Detailed statistics and
the index-effect table remain available in expandable sections.

## k6 and timings

The backend container includes k6 1.4.0. No container-engine socket is exposed to
the application. The backend starts k6 as a child process and returns a job ID;
the frontend polls progress. Normal data-frontend writes are blocked while a test
job runs. Only one test job runs at a time.

Select **Inserts and all seven queries**, **Inserts only**, or **Queries only**.
Each k6 iteration runs that workload against each selected database. Iterations
are shared among the configured virtual users; they are not iterations per user.
The combined workload makes eight HTTP requests per database per iteration.

For inserts, choose 100, 1,000, or 100,000 records **per entity** and a random seed
in the k6 form. One insert request writes a complete related batch into all four
entities, including MongoDB embedded views. It reuses the normal bulk insertion
path, then rolls back the transaction. Each virtual user/iteration has a separate
batch identifier to avoid artificial unique-key conflicts; both databases receive
the same seeded attributes and relationships for that iteration.

Every write is rolled back, including inserts and embedded updates. Fixture rows
and documents remain unchanged across operations, iterations, and index modes.
PostgreSQL identity sequences still advance when an insert rolls back, so later
record IDs can contain gaps. Transactions can contend under multiple virtual users;
MongoDB retries transient transaction conflicts.

Results distinguish:

- **Database time:** driver call and full result consumption for the displayed
  primary query. For inserts, it sums the bulk driver calls across all four
  entities, including PostgreSQL parent assignments. It includes driver/network
  overhead, rather than claiming to be database-server execution time alone.
- **Generation time:** random attribute/relationship generation for each insert
  request. It is excluded from insert database time and included in operation time.
- **Embedded sync:** additional MongoDB writes maintaining duplicated checkups.
- **Operation time:** connection acquisition, transaction setup, query execution,
  data/document preparation, embedded sync, retries, and commit/rollback.
- **HTTP time:** k6 request duration, including API handling and response transfer.

k6 reports mean, minimum, maximum, median, p95 and p99, plus request counts and
failures. Index setup, statistics refresh, and warm-up are recorded separately
from measured query samples. Low iteration counts produce only a few samples;
use more iterations before interpreting percentiles.

The latest 50 jobs and their results remain in backend memory. **Download JSON**
exports the runs, including full k6 summaries. Restarting the backend clears this
history. Database contents persist in their volumes.

The k6 workload is in `backend/benchmarks/queries.js`. When running the backend
outside containers, install k6 or set `K6_BIN` to its executable path.

References: [k6 metrics](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/),
[shared iterations](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/shared-iterations/),
and [custom summaries](https://grafana.com/docs/k6/latest/results-output/end-of-test/custom-summary/).

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/benchmark/catalog` | Paired query code and labels |
| GET | `/api/benchmark/state` | Counts, benchmark index flags, k6 availability, active job |
| POST | `/api/benchmark/jobs` | Start an operation, returning HTTP 202 and a job |
| GET | `/api/benchmark/jobs` | Latest 50 jobs |
| GET | `/api/benchmark/jobs/{id}` | Job progress and results |

Job bodies:

```json
{ "action": "reset", "confirm": "RESET BOTH DATABASES" }
```

```json
{ "action": "insert", "target": "both", "count": 100000, "seed": 42 }
```

```json
{ "action": "indexes", "target": "both", "enabled": true }
```

```json
{ "action": "query", "target": "both", "queryId": "find-sort", "commit": false }
```

```json
{ "action": "custom", "target": "both", "sql": "SELECT * FROM checkups LIMIT 5;", "mongo": "db.checkups.find({}).limit(5)", "commit": false }
```

```json
{ "action": "suite", "target": "both", "indexes": "both", "iterations": 5, "vus": 1, "workload": "all", "insertCount": 1000, "seed": 42 }
```

Targets are `postgres`, `mongo`, or `both`. Suites accept index mode `off`, `on`,
or `both`, 1–100 total iterations, and 1–20 virtual users (no more than iterations).
Workloads are `all` (default), `queries`, or `inserts`. `insertCount` accepts 100,
1,000 (default), or 100,000; `seed` defaults to 42. Internal k6 query and insert
endpoints require the ephemeral token for an active suite.

## Three-way comparison with referencing

Choose **All three** to run PostgreSQL, MongoDB embedded, and MongoDB referencing
sequentially on the same generated batch. `mongoRef` selects referencing alone;
`both` remains PostgreSQL plus embedded MongoDB for API compatibility. The three
models have independent data and index settings. Use equal starting data when
comparing results; selecting one target for writes can make their contents differ.

All insert scales (100, 1,000, 100,000 records per entity), four original finds,
filtered/unfiltered updates, filtered deletes, constraint checks, custom queries,
and k6 workloads support the referencing target. The extra **Find checkups with
animal and employee names** benchmark returns an equivalent projection through
SQL joins, embedded fields, or two MongoDB `$lookup` stages. The four original
finds still read each model's native checkup structure, so full-document payload
sizes differ. Lookup execution and complete cursor consumption are timed.
Referencing writes have no embedded-history synchronization cost.

The k6 comparison chart shows all selected models, with mean, median, percentiles,
minimum and maximum timings. Index mode toggles only the checkup date/sort index;
primary-key and uniqueness indexes remain enabled, including the `_id` indexes
used by lookups. Original index settings are restored after suites. Rollback mode
also applies to referencing inserts and writes. Large inserts remain opt-in in tests:
`RUN_LARGE_BENCHMARK=1 bun run test:integration`.

The frontend's reset now explicitly resets all three databases. API clients use
`{"action":"reset","confirm":"RESET ALL DATABASES"}`; the legacy `RESET BOTH DATABASES`
confirmation still resets only PostgreSQL and embedded MongoDB.

Custom Mongo expressions run unchanged on the selected Mongo target: use
`animalId`/`employeeId` for referencing, versus `animal.id`/`employee.id` for embedding.
The joined preset shows separate expressions for each model.

Custom queries have three independent editors and a shared **Run all three** button.
The frontend always discards custom-query writes after measuring; no transaction
selector is needed. API clients can send a separate `mongoRef` expression; older
clients that only send `mongo` retain the shared-expression fallback.

## Live Grafana dashboard

The existing benchmark UI remains the place to configure and start tests. **Open
in Grafana** opens the overview in another tab. **Open this run in Grafana** opens
that job's run ID and time range, including while it is running. Grafana is served
at `/grafana/` through the benchmark frontend, so no additional host ports are used.

Compose provisions Grafana and a separate InfluxDB metrics store automatically.
k6 streams samples every second. Grafana opens **paused**, including links to
running jobs; reading an old result no longer starts a polling loop. Use the
Refresh button for a snapshot, or explicitly select a 15s/30s interval for live
viewing and switch it back to Off afterwards. Measured
suite samples begin **after warm-up**, and an operation emits its timing only when
it finishes. A 20-second database operation therefore produces a point after those
20 seconds, rather than artificial partial durations. The run status is visible
during warm-up. Individual insert, preset query and custom-query jobs publish each
completed database operation too. Reset and index-setup jobs publish status only.

The dashboard selects **one run and one operation** at a time. Its three controls
are Run, Operation and Timing (full operation or database calls). The main view
shows average duration, p95 over the selected range, and duration over time.
Each bar/line has a short database and index-mode label; database colors stay
consistent and all bars within a panel use one scale. Index modes stay separate.
Counts, run status and failure rates are in a collapsed Details section. With few
samples, p95 is unstable. Choose comparable data when interpreting results.

The header's Grafana button selects the latest available benchmark job; the
run-specific button selects exactly that job and its time range. Both use a
paused URL. Run/operation choices load on dashboard entry (and dependent run
changes), not every time tick. Local and cloud views share this behavior.

The existing k6 summary metrics and downloadable results are preserved. InfluxDB
stores individual samples for 30 days in the `zoo_metrics` Docker volume; history
survives app restarts and the UI's database reset. Metrics from before this feature
was enabled are not backfilled. The dashboard lives in
`monitoring/grafana/dashboards/zoo-benchmarks.json` and is provisioned on startup.

No login is needed for the local read-only Grafana view. InfluxDB and Grafana have
no published host ports. Grafana's optional administrator login is `admin`, with
`GRAFANA_ADMIN_PASSWORD` from `.env`. If using a hostname other than localhost or a benchmark port other than 8081,
set `GRAFANA_ROOT_URL` to the full public URL ending in `/grafana/`. The default is `http://localhost:8081/grafana/`. Outside Compose, set `BENCHMARK_INFLUX_URL` to an InfluxDB
1.x endpoint including the database path to enable streaming (for example
`http://localhost:8086/zoo_benchmarks`); otherwise it is disabled.

Manual telemetry is written after measured operations; k6 publishes asynchronously.
Monitoring still uses shared CPU, memory and I/O, so use the same monitoring setup
for all comparisons. Reporting errors do not change database-operation results;
manual reporting errors appear in the job, and k6 output errors are recorded in its
phase log. An interrupted backend can leave a run marked Running; the last sample
time indicates when measurements stopped. Grafana only provides timing data here,
not CPU/RAM metrics, which would require additional collectors.

References: [k6 InfluxDB output](https://grafana.com/docs/k6/latest/results-output/real-time/influxdb/),
[Grafana provisioning](https://grafana.com/docs/grafana/latest/administration/provisioning/).

## Frontend statistical analysis

Each new k6 suite result contains a **Statistical analysis** section for each
index mode. Select an operation and use the existing **Timing** selector to switch
between database-call time and full-operation time. The section shows:

- Actual sample count versus requested iterations.
- Mean, median, interpolated p95, sample standard deviation and coefficient of
  variation (SD / mean × 100%). CV is undefined for a zero mean.
- An approximate two-sided 95% Student-t confidence interval for the mean, with
  all database intervals drawn on the same scale for the selected operation.

The backend retains the timings returned by the authenticated k6 endpoints.
Warm-up calls bypass this collection; index phases, operations and databases have
separate samples. No timings are reconstructed from aggregate percentiles. Samples
and statistics are included in result JSON and the existing download. Older results
without samples ask for a new suite. Individual one-off actions do not provide
statistical estimates.

Sample SD uses the n−1 denominator. The interval is mean ± t(0.975, n−1) × SD / √n.
The implementation uses tabulated critical values through 30 degrees of freedom
and a high-accuracy inverse-t expansion above that. At least two samples are needed
for SD and an interval. Intervals are omitted when more than one virtual user is
used, because concurrent requests can interfere with each other. A small, noisy
sample can produce a negative lower bound; the mathematical interval is shown
without clipping, and that does not imply a negative execution time.

These are within-run request measurements, not independently repeated complete
benchmark runs. Even with one virtual user, caching, fixed database order,
autocorrelation and skew can affect the independence/normality assumptions.
Intervals are approximate and do not establish a statistically significant winner.
Collect more iterations and repeat suites to assess reproducibility; the UI flags
very small samples. No outliers are silently removed.

Method reference: [NIST confidence limits for the mean](https://itl.nist.gov/div898/handbook/eda/section3/eda352.htm).

### Query and log volume

Grafana has no forced five-second refresh. Live refresh is optional, with a
15-second minimum. An already-open tab can retain its previous refresh setting;
turn it Off or reopen Grafana using the updated frontend link. InfluxDB health
checks use `/ping` every 30 seconds instead of repeatedly executing `SHOW DATABASES`.
The benchmark frontend health check uses a dedicated unlogged `/healthz` route.
Normal request logs, metrics writes and errors remain enabled; this change removes
unnecessary work instead of hiding database/Grafana errors. No auto-refresh timer
is needed to keep collecting benchmark measurements in the background.

The benchmark proxy reads DNS servers from its container at startup, supporting
both Docker and Podman. Grafana root URLs use non-nested Compose substitutions
so podman-compose expands them correctly.
