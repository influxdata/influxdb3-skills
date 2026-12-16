<!-- Built by scripts/sync-example-pages.mjs from examples/processing/request. Edit those files, not this page. -->

# HTTP request plugin — hello-world

`process_request_hello.py` exposes `/api/v3/engine/echo`. GET returns a status object; POST with a JSON body echoes the body back.

## Wire it up

```bash
# Assumes INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN, INFLUXDB_TOKEN, INFLUXDB_DATABASE are set.
influxdb3 create trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --trigger-spec "request:echo" \
  --path "$(pwd)/process_request_hello.py" \
  --upload \
  request_hello
```

## Cause it to fire

```bash
# GET — should return the status object
curl -sS "$INFLUXDB_HOST/api/v3/engine/echo" -H "Authorization: Bearer $INFLUXDB_TOKEN"

# POST a JSON body
curl -sS -X POST "$INFLUXDB_HOST/api/v3/engine/echo" \
  -H "Authorization: Bearer $INFLUXDB_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"hello":"world","n":42}'

# POST invalid JSON — should return 400
curl -sS -X POST "$INFLUXDB_HOST/api/v3/engine/echo" \
  -H "Authorization: Bearer $INFLUXDB_TOKEN" \
  -H "Content-Type: application/json" \
  --data 'not-json'
```

Expected:
- GET → `{"status":"ok","hint":"POST a JSON body to echo it back"}` (status 200).
- POST valid JSON → `{"echo":{"hello":"world","n":42},"len":<n>}` (status 200).
- POST invalid JSON → `{"error":"invalid JSON body"}` (status 400).

Check the logs:

```bash
influxdb3 query --host "$INFLUXDB_HOST" \
  -d "$INFLUXDB_DATABASE" --token "$INFLUXDB_TOKEN" \
  "SELECT event_time, log_level, log_text FROM system.processing_engine_logs WHERE trigger_name='request_hello' ORDER BY event_time DESC LIMIT 5"
```

Expected: lines like `echo plugin called with body length 24`.

## Cleanup

```bash
influxdb3 delete trigger --host "$INFLUXDB_HOST" \
  --database "$INFLUXDB_DATABASE" \
  --token "$INFLUXDB_ADMIN_TOKEN" \
  --force \
  request_hello
```

## Files

Save each block under its file name.

### `process_request_hello.py`

```python
"""Hello-world HTTP request plugin for InfluxDB 3 Processing Engine.

Trigger spec: request:echo

Exposes /api/v3/engine/echo. POST a JSON body and the plugin echoes it
back with status 200 and Content-Type: application/json. GET requests
return a small status object.

Demonstrates:
- the process_request entry-point signature (5 params)
- parsing request_body
- two return shapes: bare dict (auto-JSON, status 200) and (body, status) tuple
"""
import json


def process_request(influxdb3_local, query_parameters, request_headers, request_body, args=None):
    influxdb3_local.info(f"echo plugin called with body length {len(request_body or b'')}")

    if request_body:
        try:
            payload = json.loads(request_body)
        except json.JSONDecodeError:
            return ({"error": "invalid JSON body"}, 400)
        return ({"echo": payload, "len": len(request_body)}, 200)

    return {"status": "ok", "hint": "POST a JSON body to echo it back"}
```
