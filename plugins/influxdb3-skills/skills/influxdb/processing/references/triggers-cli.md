# Trigger Lifecycle CLI Reference

The `influxdb3` CLI is the primary way to create, update, list (via system tables), enable/disable, and delete triggers. For HTTP equivalents, fetch the API reference.

All commands accept `--token` and `-H/--host <url>` (or `INFLUXDB3_HOST_URL` env var). Trigger creation, update, and deletion require an **admin token**. Pass it as `--token "$INFLUXDB_ADMIN_TOKEN"`.

## `influxdb3 create trigger`

Create a new trigger that connects a plugin to a database event. Positional argument is the trigger name; flags carry the configuration.

| Flag / arg | Required | Description |
|---|---|---|
| `<TRIGGER_NAME>` | yes (positional) | Name for this trigger. Must be unique within the database. |
| `-d`, `--database <name>` | yes | Target database. Must exist. |
| `--trigger-spec <spec>` | yes | When to fire: `table:<name>`, `all_tables`, `every:<duration>`, `cron:<expr>` (6-field with seconds), or `request:<path>`. |
| `--path <path>` | yes | Plugin filename (relative to `--plugin-dir`), absolute path with `--upload`, or a plugin repository path ([Configure a plugin repository](https://docs.influxdata.com/influxdb3/core/admin/processing-engine/plugin-repository/)). |
| `--upload` | no | Upload the local file/dir to the server. Required when `--path` is absolute. |
| `--trigger-arguments k=v,k2=v2` | no | Comma-separated key=value pairs passed to the plugin as `args`. All values arrive as strings. Parse structured configuration explicitly in plugin code; see [`references/plugin-structure.md` → "Plugin configuration via TOML"](plugin-structure.md#plugin-configuration-via-toml). |
| `--run-asynchronous` | no | Allow multiple instances of this trigger to run concurrently. Default is synchronous. |
| `--error-behavior <log\|retry\|disable>` | no | What happens when the plugin raises. Default `log`. |
| `--disabled` | no | Create the trigger in disabled state. |
| `--node-spec <spec>` | no | Enterprise cluster placement (default `all`). Omit this flag on Core. See [Enterprise trigger placement](../../references/place-trigger.md). |
| `--token <admin-token>` | yes | Admin token. |

Example:

```bash
influxdb3 create trigger \
  --database my_database \
  --trigger-spec "table:sensors" \
  --path "/absolute/local/process_sensors.py" \
  --upload \
  --trigger-arguments threshold=90,unit=fahrenheit \
  --error-behavior log \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  sensor_processor
```

Use `request:<path>` for HTTP triggers. Both 3.12.3 CLIs document this prefix and reject `path:<path>`.

## `influxdb3 update trigger`

Replace the plugin code for an existing trigger. Trigger configuration (spec, arguments, error-behavior) is preserved. The CLI reads the local file named by `--path`; `update trigger` does not accept `--upload`.

| Flag | Required | Description |
|---|---|---|
| `--database <name>` | yes | The trigger's database. |
| `--trigger-name <name>` | yes | Name of the trigger to update. |
| `--path <path>` | yes | Local path to the updated plugin code. |
| `--token <admin-token>` | yes | Admin token. |

```bash
influxdb3 update trigger \
  --database my_database \
  --trigger-name sensor_processor \
  --path "/absolute/local/process_sensors.py" \
  --token "$INFLUXDB_ADMIN_TOKEN"
```

## Listing triggers

There is **no `influxdb3 show triggers`** subcommand. Inspect a named trigger using SQL on its database. For cluster-wide diagnostics use the appropriate system views on a query-capable node. The relevant system tables are flavor- and version-dependent; check available tables on your installed version:

```bash
influxdb3 query -d _internal --token "$INFLUXDB_ADMIN_TOKEN" "SHOW TABLES"
```

Look for tables matching `trigger`, `plugin`, or `engine`:

- `system.processing_engine_triggers` — one row per trigger (`trigger_name`, `plugin_filename`, `trigger_specification`, `disabled`, `error_behavior`).
- `system.processing_engine_trigger_arguments` — trigger arguments.
- `system.plugin_files` — installed plugin file metadata (`plugin_name`, `file_name`, `file_path`, `size_bytes`, `last_modified`). `plugin_name` is the name of a trigger that uses the plugin.
- `system.processing_engine_logs` — runtime log output from every trigger (columns in [`testing.md`](testing.md#reading-plugin-logs)). Query the trigger's database for one trigger's logs, or `_internal` for every trigger.

```bash
# List installed plugin files
influxdb3 query -d _internal --token "$INFLUXDB_ADMIN_TOKEN" \
  "SELECT plugin_name, file_name FROM system.plugin_files ORDER BY plugin_name"

# Recent log activity per trigger
influxdb3 query -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT trigger_name, count(*) AS n FROM system.processing_engine_logs WHERE event_time > now() - INTERVAL '1 hour' GROUP BY trigger_name"
```

Use `influxdb3 show plugins` for the file listing. If it or the internal file view returns no rows, check the trigger definition in its database and verify its output. On Enterprise 3.12.3 both file listings were empty for a running trigger.

## `influxdb3 disable trigger` / `influxdb3 enable trigger`

Toggle a trigger off without deleting it (useful when debugging a misbehaving plugin). Same positional + flag pattern as `delete`:

```bash
influxdb3 disable trigger \
  --database my_database \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  sensor_processor

influxdb3 enable trigger \
  --database my_database \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  sensor_processor
```

## `influxdb3 delete trigger`

Permanently delete a trigger. Pass the trigger name as a positional argument. The `--force` option permits deletion when the trigger is active.

```bash
influxdb3 delete trigger \
  --database my_database \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --force \
  sensor_processor
```

> **Don't pass `--trigger-name`** — that flag doesn't exist on `delete trigger`. Use the positional argument instead.

This does not delete the plugin file from `--plugin-dir`.
Remove the unused file server-side through deployment tooling after deleting the trigger; don't invent an HTTP delete operation.

## HTTP API equivalents

| Action | Method + endpoint |
|---|---|
| Create trigger | `POST /api/v3/configure/processing_engine_trigger` |
| Create plugin file | `POST /api/v3/plugins/files` with JSON filename and source text |
| Install Python package | `POST /api/v3/configure/plugin_environment/install_packages` with a JSON `packages` array. Verify the [import inside the plugin](dependencies.md#install-a-python-package-into-the-plugin-venv). |
| Custom HTTP-trigger endpoint | `GET` or `POST /api/v3/engine/<request_path>` |

All admin-required operations need `Authorization: Bearer <admin-token>`.
Trigger creation accepts a body without `trigger_settings` and `disabled`.
The trigger is then enabled, with error behavior `log`.
In the HTTP body, `trigger_settings.error_behavior` takes the same lowercase values as the CLI flag: `log`, `retry`, and `disable`.
For other settings and allowed values, fetch the API reference or ask the InfluxDB Documentation MCP server.
Use [`references/installing.md`](installing.md) for the upload example and the [API reference](https://docs.influxdata.com/influxdb3/enterprise/api/) for complete contracts.

## Where to fetch more

[`references/doc-urls.md`](doc-urls.md) → CLI reference for `influxdb3 create trigger` and the HTTP API reference.
