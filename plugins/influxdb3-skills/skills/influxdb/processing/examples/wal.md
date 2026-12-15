<!-- Built by scripts/sync-example-pages.mjs from examples/processing/wal. Edit those files, not this page. -->

# WAL plugin — hello-world

`process_writes_hello.py` is a minimal `process_writes` plugin. It fires when WAL flushes data to the watched table, logs the row count, and writes a `processed_summary` measurement with a `source_table` tag and `row_count` field.

`LineBuilder` is provided as a runtime global; the plugin does not `import` it.

## Wire it up

```bash
# Upload + create trigger (assumes INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN, INFLUXDB_TOKEN,
# and INFLUXDB_DATABASE are set in your shell)
influxdb3 create trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --trigger-spec "table:sensors_demo" \
  --path "$(pwd)/process_writes_hello.py" \
  --upload \
  wal_hello
```

## Cause it to fire

```bash
# Write a few rows to sensors_demo so the WAL flushes
NOW=$(date +%s)
curl -sS -X POST \
  "$INFLUXDB_HOST/api/v3/write_lp?db=$INFLUXDB_DATABASE&precision=second" \
  -H "Authorization: Bearer $INFLUXDB_TOKEN" \
  --data-binary "sensors_demo,host=server01 temp=72.4 $NOW"
```

WAL flushes default to ~1 second. Wait ~2 seconds, then check the logs:

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT event_time, log_level, log_text FROM system.processing_engine_logs WHERE trigger_name='wal_hello' ORDER BY event_time DESC LIMIT 5"
```

Expected: rows with `log_level=INFO` and `log_text` lines for "starting execution of wal plugin", "WAL hello: 1 rows from sensors_demo", and "finished execution in …".

Confirm the derived measurement exists:

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT * FROM processed_summary ORDER BY time DESC LIMIT 5"
```

Expected: a row with `source_table=sensors_demo` and `row_count=1`.

## Cleanup

```bash
influxdb3 delete trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --force \
  wal_hello
```

## Files

Save each block under its file name.

### `process_writes_hello.py`

```python
"""Hello-world WAL plugin for InfluxDB 3 Processing Engine.

Trigger spec: table:sensors_demo (or all_tables for any table)

Logs the row count per table, then writes a derived `processed_summary` row
summarizing each batch. Demonstrates:
- the process_writes entry-point signature
- iterating table_batches: each item is a dict with "table_name" and "rows" keys
- LineBuilder usage with tags + int64 field (LineBuilder is a runtime-injected
  global — no import required)
- influxdb3_local.write_sync(line, no_sync=True) for writing the derived row
  back. write_sync raises if the server rejects the write; write(line) queues
  it until the plugin returns. no_sync=True skips waiting for WAL sync; flip to
  no_sync=False if you need to wait for it.
"""


def process_writes(influxdb3_local, table_batches, args=None):
    for batch in table_batches:
        # table_batches items are dicts with "table_name" and "rows" keys.
        table_name = batch["table_name"]
        rows = batch["rows"]
        n = len(rows)
        influxdb3_local.info(f"WAL hello: {n} rows from {table_name}")

        line = (LineBuilder("processed_summary")
                .tag("source_table", table_name)
                .int64_field("row_count", n))
        influxdb3_local.write_sync(line, no_sync=True)
```
