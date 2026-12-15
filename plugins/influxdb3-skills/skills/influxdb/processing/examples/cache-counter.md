<!-- Built by scripts/sync-example-pages.mjs from examples/processing/cache_counter. Edit those files, not this page. -->

# Cache counter — state-management example

`counter.py` is a scheduled plugin that increments a trigger-local counter on each fire and writes it as a `plugin_counter` measurement. Demonstrates the `Cache` API: `get(default=...)`, `put`, `put` with TTL, and `delete`.

## Wire it up

```bash
# Assumes INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN, INFLUXDB_TOKEN, INFLUXDB_DATABASE are set.
influxdb3 create trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --trigger-spec "every:30s" \
  --path "$(pwd)/counter.py" \
  --upload \
  cache_counter
```

## Wait for it to fire

The trigger fires automatically every 30s. Wait about 70 seconds, then:

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT event_time, log_level, log_text FROM system.processing_engine_logs WHERE trigger_name='cache_counter' ORDER BY event_time DESC LIMIT 8"
```

Expected: messages like `counter=1 last_seen=2026-05-08T... temp_delete=ok`, then `counter=2 ...`, and so on — proving the counter persists across invocations.

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT * FROM plugin_counter ORDER BY time DESC LIMIT 5"
```

Expected: `count` increasing on each row.

> Note: the counter resets if the InfluxDB server restarts (the cache is in-memory).

## Cleanup

```bash
influxdb3 delete trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --force \
  cache_counter
```

## Files

Save each block under its file name.

### `counter.py`

```python
"""Cache counter example for InfluxDB 3 Processing Engine.

Trigger spec: every:30s

Increments a trigger-local counter on each invocation, writes the value
back as a measurement, and demonstrates put/get/delete with TTL.

Demonstrates:
- influxdb3_local.cache.get(key, default=...)
- influxdb3_local.cache.put(key, value)
- influxdb3_local.cache.put(key, value, ttl=...)
- influxdb3_local.cache.delete(key)
- the trigger-local namespace (default; isolated per trigger)
"""


def process_scheduled_call(influxdb3_local, call_time, args=None):
    # 1. Counter pattern with default-on-miss
    counter = influxdb3_local.cache.get("count", default=0)
    counter += 1
    influxdb3_local.cache.put("count", counter)

    # 2. Cache a TTL-bound value (example only — real plugins would cache
    #    something useful here, like an external API response).
    influxdb3_local.cache.put("last_seen_iso", call_time.isoformat(), ttl=120)

    # 3. Demonstrate delete on a separate key
    influxdb3_local.cache.put("temp", "delete-me")
    deleted = influxdb3_local.cache.delete("temp")

    influxdb3_local.info(
        f"counter={counter} last_seen={call_time.isoformat()} "
        f"temp_delete={'ok' if deleted else 'miss'}"
    )

    line = (LineBuilder("plugin_counter")
            .tag("plugin", "cache_counter")
            .int64_field("count", counter))
    influxdb3_local.write_sync(line, no_sync=True)
```
