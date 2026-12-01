# Zoo database

Compare PostgreSQL with MongoDB using embedded and referencing models. The app
manages animals, enclosures, employees and checkups through a shared Bun/TypeScript
API and two frontends: data management and benchmarking.

## Run

Configure `.env` using [.env.example](.env.example). For cloud benchmarks, set
`AZURE_CONNECTION_STRING` and `ATLAS_MONGODB_URI` before starting.

```sh
docker compose up -d --build
```

Compose starts the local and cloud services together. Startup can take a minute.

| Page | URL |
| --- | --- |
| Data management | http://localhost:8080 |
| Local benchmarks | http://localhost:8081 |
| Cloud benchmarks · Azure vs Atlas | http://localhost:8081/cloud/ |
| Grafana | http://localhost:8081/grafana/ |

Use the database selector to switch between all three models. Data is independent
between them; use the benchmark page to generate a shared dataset for comparison.

```sh
docker compose ps              # Check services
docker compose logs backend    # View API logs
docker compose down            # Stop; preserve stored data
```

## Benchmarks

Compare CRUD operations, custom queries and joins across all three models.
Run k6 workloads with or without indexes and review timings, percentiles and
statistical analysis. Export results as JSON or open a run in Grafana.

Cloud benchmarks use dedicated Azure PostgreSQL and MongoDB Atlas namespaces.
See [setup and methodology](docs/benchmark.md) for credentials, workloads and
measurement details.

## Development

From `backend/`, with Bun installed:

```sh
bun install --frozen-lockfile
bun run check
bun test
bun run dev
```

With the local databases running, use `bun run test:integration` for database tests.

## Reference

- [REST API](docs/api.md)
- [MongoDB models and consistency rules](docs/mongodb-structure.md)
- [Benchmarking, cloud setup and Grafana](docs/benchmark.md)
- [PostgreSQL schema](sql/01_schema.sql), [seed data](sql/02_seed.sql) and [example queries](queries.sql)
