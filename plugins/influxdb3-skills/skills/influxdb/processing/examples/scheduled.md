<!-- Built by scripts/sync-example-pages.mjs from examples/processing/scheduled. Edit those files, not this page. -->

# Scheduled plugin — hello-world

`process_scheduled_call_hello.py` is a minimal `process_scheduled_call` plugin. Every 30 seconds it counts how many `sensors_demo` rows were written in the last minute and writes a `scheduled_heartbeat` measurement with that count.

`LineBuilder` is provided as a runtime global; the plugin does not `import` it.

## Wire it up

The callback queries the `sensors_demo` table. Write a sensor point to the target database first if this is a new database:

```bash
curl --fail-with-body -sS "$INFLUXDB_HOST/api/v3/write_lp?db=$INFLUXDB_DATABASE" \
  -H "Authorization: Bearer $INFLUXDB_TOKEN" \
  --data-binary "sensors_demo,host=server01 temp=72.4"
```

```bash
# Assumes INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN, INFLUXDB_TOKEN, INFLUXDB_DATABASE are set.
influxdb3 create trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --trigger-spec "every:30s" \
  --path "$(pwd)/process_scheduled_call_hello.py" \
  --upload \
  scheduled_hello
```

## Wait for it to fire

The trigger fires automatically on the cadence — no external action needed. Wait at least 35 seconds, then:

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT event_time, log_level, log_text FROM system.processing_engine_logs WHERE trigger_name='scheduled_hello' ORDER BY event_time DESC LIMIT 5"
```

Expected: rows with `log_level=INFO` and `log_text` lines for `starting execution of scheduled plugin.`, `heartbeat at 2026-...: N sensor rows in last minute`, and `finished execution in N ms`.

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT * FROM scheduled_heartbeat ORDER BY time DESC LIMIT 5"
```

Expected: rows with `source=scheduled_hello` and a `recent_count` integer.

## Cleanup

```bash
influxdb3 delete trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --force \
  scheduled_hello
```

## Files

Save each block under its file name.

### `process_scheduled_call_hello.py`

```python
"""Hello-world scheduled plugin for InfluxDB 3 Processing Engine.

Trigger spec: every:30s

Every 30 seconds, queries the count of rows written to sensors_demo in
the last minute and writes the count as a heartbeat measurement.
Demonstrates:
- the process_scheduled_call entry-point signature
- influxdb3_local.query() usage
- LineBuilder usage with int64 field (LineBuilder is a runtime-injected
  global — no import required)
- writing back via influxdb3_local.write_sync(line, no_sync=True), which raises
  if the server rejects the write. no_sync is required (no default).
"""


def process_scheduled_call(influxdb3_local, call_time, args=None):
    rows = influxdb3_local.query(
        "SELECT count(*) AS n FROM sensors_demo WHERE time > now() - INTERVAL '1 minute'"
    )
    n = int(rows[0]["n"]) if rows else 0
    influxdb3_local.info(f"heartbeat at {call_time.isoformat()}: {n} sensor rows in last minute")

    line = (LineBuilder("scheduled_heartbeat")
            .tag("source", "scheduled_hello")
            .int64_field("recent_count", n))
    influxdb3_local.write_sync(line, no_sync=True)
```
