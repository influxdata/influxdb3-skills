# Database Management

## What this covers

Provisioning and managing InfluxDB 3 databases via CLI and HTTP API. For application code that *uses* a database (writing data, querying), see [`references/connecting.md`](connecting.md), [`references/writing.md`](writing.md), and [`references/querying.md`](querying.md).

Use an admin credential for database changes. An Enterprise scoped token can list the databases it can access. For application writes, use a database-scoped credential on Enterprise or a separate named admin credential on Core. See [token types](tokens.md).

## Lifecycle

A database goes through: **create → use → (optionally) update retention → delete**. Choose a descriptive name. The CLI and HTTP API take the database name separately from SQL identifiers in a query.

### Create, write, and drop: which token does what

Set `INFLUXDB_HOST` and `INFLUXDB_DATABASE` to the intended target. Use [the setup commands](connecting.md#setup-commands) to create the database and a separate application token for that edition. Limit the Enterprise grant to `write` if the application only writes. Store the application credential as `INFLUXDB_TOKEN`.

For example, after creating `sensor_data` on that host, send one point with the application credential:

```bash
curl --fail-with-body -sS -X POST "$INFLUXDB_HOST/api/v3/write_lp?db=sensor_data&precision=second" \
  -H "Authorization: Bearer $INFLUXDB_TOKEN" \
  --data-binary "readings,sensor=s1 temp=21.5 $(date +%s)"
```

For an authorized teardown, confirm the host, database and application token name. Retire the dedicated credential after its consumers have stopped, then delete the database using the [delete procedure](#delete).

```bash
influxdb3 delete token --host "$INFLUXDB_HOST" --token-name "${APP_TOKEN_NAME:?Set the confirmed token name}" --token "$INFLUXDB_ADMIN_TOKEN"
```

## CLI

### Create

```bash
influxdb3 create database "$INFLUXDB_DATABASE" --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"

# With retention period (human-readable duration: "30d", "24h", "1y")
influxdb3 create database "$INFLUXDB_DATABASE" --host "$INFLUXDB_HOST" --retention-period 30d --token "$INFLUXDB_ADMIN_TOKEN"
```

### List

```bash
influxdb3 show databases --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
influxdb3 show databases --host "$INFLUXDB_HOST" --format json --token "$INFLUXDB_ADMIN_TOKEN"

# Include soft-deleted databases
influxdb3 show databases --host "$INFLUXDB_HOST" --show-deleted --token "$INFLUXDB_ADMIN_TOKEN"
```

### Update retention

```bash
# Set retention
influxdb3 update database --host "$INFLUXDB_HOST" -d "$INFLUXDB_DATABASE" -r 7d --token "$INFLUXDB_ADMIN_TOKEN"

# Clear retention (keep data forever)
influxdb3 update database --host "$INFLUXDB_HOST" -d "$INFLUXDB_DATABASE" -r none --token "$INFLUXDB_ADMIN_TOKEN"
```

> `update database` uses `-d/--database <name>` (a flag), not a positional argument.

### Delete

Confirm the host and exact unwanted name with the operator, then use:

```bash
influxdb3 delete database --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN" "${INFLUXDB_DATABASE:?Set the confirmed database name}"
```

The CLI prompts for confirmation on 3.10+. In an authorized noninteractive job, `--yes` supplies that confirmation. HTTP `DELETE /api/v3/configure/database?db=<name>` takes effect without a prompt.

On Core and Enterprise 3.12.3, `--hard-delete never` marks the database deleted without scheduling hard deletion. `--hard-delete now` requests immediate hard deletion. Either can leave a timestamp-suffixed name in `show databases --show-deleted` immediately afterward. Check active names separately.

Core 3.12.3 rejects `--data-only` and `--data-only --remove-tables`. Enterprise 3.12.3 lists these as options to preserve database resources while removing data. In a single-node test, both commands instead removed the original database name from the active catalog, and admin queries to it returned 404. If the database must remain accessible, verify the exact release and storage configuration on a disposable database before using either option.

## HTTP API

See [`references/admin-http-api.md`](admin-http-api.md) for the full endpoint reference. Quick summary:

| Verb | Method + path |
|---|---|
| List | `GET /api/v3/configure/database?format=json` |
| Create | `POST /api/v3/configure/database` body `{"db": "<name>"}` |
| Delete | `DELETE /api/v3/configure/database?db=<name>` |


## Reserved or problematic names

- `_internal` — system database; do not use as your application's DB name. Reading from it (e.g., `system.tokens`, `system.processing_engine_logs`) is fine.
- Names containing `..`, `/`, or starting with `_` — avoid; the server may reject them.
- Prefer descriptive database names so operators can distinguish targets in commands and configuration.

## Where to fetch more

[`references/doc-urls.md` → "Enterprise CLI reference"](doc-urls.md) for the database commands.
