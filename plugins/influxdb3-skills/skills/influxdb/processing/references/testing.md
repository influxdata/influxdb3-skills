# Testing Plugins

The InfluxDB 3 CLI ships `influxdb3 test` subcommands that simulate plugin invocations without creating triggers. Use them to iterate fast on plugin code before going live.

## Offline test: `influxdb3 test <type>_plugin`

Two subcommands (HTTP request plugins are tested via real triggers):

| Subcommand | What it tests |
|---|---|
| `influxdb3 test wal_plugin` | Simulates a `process_writes` invocation given line-protocol input. |
| `influxdb3 test schedule_plugin` | Simulates a `process_scheduled_call` invocation. |

> **There is no `influxdb3 test request_plugin`.** HTTP plugins must be exercised by creating the real trigger (see below) and `curl`-ing the endpoint.

### `influxdb3 test wal_plugin`

```text
influxdb3 test wal_plugin [OPTIONS] --database <DATABASE> <FILENAME>
```

The `<FILENAME>` is the plugin's path relative to the server's plugin directory. The test command has no `--upload`, so put the file on the server first, without a trigger:

- **Over HTTP:** `POST /api/v3/plugins/files` with JSON `plugin_name` and `content` creates the file. See [`installing.md`](installing.md) for the request. A `plugin_name` such as `dev/my_plugin.py` creates a subfolder.
- **On the server:** copy the file into the plugin directory, for example through a container volume.

Then run the offline test. Create the trigger only after the test passes.
Don't create a trigger just to get the file onto the server: the trigger runs the untested code on live writes or on its schedule.
There is no HTTP delete for plugin files. Remove a file you staged only for testing from the plugin directory on the server.

Common flags:

| Flag | Purpose |
|---|---|
| `-d`, `--database <name>` | Required. Target database. |
| `--token <auth>` | Admin token. |
| `--lp <input_lp>` | Synthetic line protocol fed to `process_writes`. |
| `--file <input_file>` | On Core and Enterprise 3.12.3, the CLI reads line protocol from this file on the client machine. The positional Python filename still refers to the server plugin directory. |
| `--input-arguments <k=v,k2=v2>` | Passed to the plugin as `args`. |
| `--cache-name <name>` | Optional named cache to use during the test. |
| `-H`, `--host <url>` | Server URL (or via `INFLUXDB3_HOST_URL` env). |

Example:

```bash
influxdb3 test wal_plugin \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --lp 'sensor,host=server01,region=us-west temperature=72.4 1714400000000000000' \
  my_plugin.py
```

The command runs the plugin against the synthetic input and prints the plugin's logs and any line protocol it would have written. **No trigger is created and no real data is written** — that's the point.

### `influxdb3 test schedule_plugin`

Same structure: positional `<FILENAME>`, the plugin must already exist on the server. Use `--input-arguments` to pass `args`. Use `--help` against your installed version for the exact flag set:

```bash
influxdb3 test schedule_plugin --help
```

### Testing HTTP request plugins

There is no offline test command for HTTP plugins. The fastest workflow:

1. Create the real trigger with `--error-behavior log`.
2. `curl "$INFLUXDB_HOST/api/v3/engine/<path>" -H "Authorization: Bearer $INFLUXDB_TOKEN"` to exercise it.
3. `SELECT event_time, log_level, log_text FROM system.processing_engine_logs WHERE trigger_name='<name>' ORDER BY event_time DESC LIMIT 50` to see output.
4. `influxdb3 update trigger ... --path` to push code changes; trigger config is preserved.
5. Repeat steps 2–4.

## Live trigger iteration loop

> If the iteration is happening because something is broken — the trigger isn't firing, the plugin is throwing errors, dependencies aren't loading — the symptom-keyed diagnostic is in [`references/troubleshooting.md`](troubleshooting.md). Use this section for the *how* of iterating; use [`troubleshooting.md`](troubleshooting.md) for the *what does this symptom mean*.

Once `influxdb3 test` (or, for HTTP plugins, the live trigger) validates your plugin works, deploy or refine using `update trigger`:

```bash
# Initial create — uploads the file
influxdb3 create trigger \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --trigger-spec "table:sensors" \
  --path "/absolute/path/my_plugin.py" \
  --upload \
  --error-behavior log \
  my_trigger

# Iterate: edit the local plugin file, then push without re-creating the trigger
influxdb3 update trigger \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --trigger-name my_trigger \
  --path "/absolute/path/my_plugin.py"
```

`update trigger` reads the local file specified by `--path` without `--upload`. The command preserves the trigger spec, arguments, and error-behavior while replacing the plugin code.

## Reading plugin logs

The `system.processing_engine_logs` table holds plugin output.
Set `INFLUXDB_HOST` to a query-capable endpoint on the intended deployment. Run the query against the trigger's database for that trigger's logs, or against `_internal` for logs from every trigger on the server.

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT event_time, trigger_name, log_level, log_text FROM system.processing_engine_logs ORDER BY event_time DESC LIMIT 50"
```

Columns:

| Column | Type | Purpose |
|---|---|---|
| `event_time` | timestamp | When the log line was emitted. |
| `time` | timestamp | Physical timestamp column (3.11.0+). `event_time` is an alias for it and works on every version. |
| `trigger_name` | string | Name of the trigger that produced the log. |
| `log_level` | string | `INFO` / `WARN` / `ERROR` (uppercase). |
| `log_text` | string | The space-joined args passed to `info`/`warn`/`error`. The runtime also emits framing lines like `starting execution of wal plugin.` and `finished execution in N ms`. |
| `run_id` | string | Shared by every line from one plugin invocation (observed on 3.12.1). |
| `node_id` | string | Node that ran the invocation; on a cluster, a WAL trigger can run on several nodes (observed on 3.12.1). |
| `database_name` | string | Database the trigger belongs to (observed on 3.12.1). |
| `plugin_filename` | string | Plugin file the trigger runs (observed on 3.12.1). |
| `error_details` | string | On 3.12.3 an explicit `influxdb3_local.error(...)` call records its message here. For an uncaught exception, check the server log and, for a request trigger, the HTTP 500 body ([troubleshooting](troubleshooting.md#plugin-errors-in-systemprocessing_engine_logs)). |

`plugin_name`, `level`, and `message` aren't columns; a query that names them fails with `Schema error: No field named plugin_name`.

Common queries:

```sql
-- Recent output from one trigger
SELECT event_time, log_level, log_text FROM system.processing_engine_logs
WHERE trigger_name = 'my_trigger'
ORDER BY event_time DESC LIMIT 50;

-- Errors in the last hour across all triggers
SELECT trigger_name, event_time, log_text FROM system.processing_engine_logs
WHERE log_level = 'ERROR' AND event_time > now() - INTERVAL '1 hour'
ORDER BY event_time DESC;
```

## Error-behavior flags

Set on `influxdb3 create trigger` (or `trigger_settings.error_behavior` via the HTTP API):

| Flag | Effect |
|---|---|
| `--error-behavior log` *(default)* | The trigger keeps running. Check the server log for uncaught exceptions. The plugin log table can contain later messages without the exception. |
| `--error-behavior retry` | The plugin is re-invoked on error. Useful for transient external dependencies (a flaky API, a brief network blip). For an asynchronous trigger (`--run-asynchronous`), a failed invocation retries a limited number of times and is then discarded (3.11.0+); earlier releases retry without limit. Check the release notes for the user's version for the exact limit. |
| `--error-behavior disable` | The trigger auto-disables on the first error, so a failure stops processing until someone re-enables it. |

## Inspecting cache state

The `Cache` is in-memory only and not directly queryable from outside the plugin. Two patterns to inspect it:

### Pattern A: a temporary HTTP plugin that reads the cache

An HTTP inspector can read its own trigger-local keys and process-wide keys on the node where it runs. To inspect a local key owned by a different trigger, log the value from that trigger (Pattern B).

```python
def process_request(influxdb3_local, query_parameters, request_headers, request_body, args=None):
    key = query_parameters.get("key", "")
    use_global = query_parameters.get("global") == "true"
    val = influxdb3_local.cache.get(key, default=None, use_global=use_global)
    return {"key": key, "value": val, "global": use_global}
```

Wire it up at `request:cache_inspect`, then `curl "$INFLUXDB_HOST/api/v3/engine/cache_inspect?key=counter&global=true" -H "Authorization: Bearer $INFLUXDB_TOKEN"` to read a process-wide counter. Omit `global=true` to inspect the HTTP trigger’s own counter.

### Pattern B: log cache reads from the plugin under test

In the plugin you're developing, add `influxdb3_local.info(f"cache[counter] = {value}")` after each `cache.get`. The values show up in `system.processing_engine_logs`.

## Where to fetch more

[`references/doc-urls.md`](doc-urls.md) → CLI reference for `influxdb3 test`.
