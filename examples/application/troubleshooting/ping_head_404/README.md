# Demo: `HEAD /ping` returns 404

## Symptom

Your monitoring tool's HTTP health check probes `/ping` with `HEAD`. The check reports the server as down (404) even though the server is up and serving queries normally.

## Cause

`/ping` is registered for `GET` only. `HEAD /ping` returns 404. Many health-check tools default to HEAD.

## Diagnostic step

```bash
curl -sS -I -H "Authorization: Bearer $INFLUXDB_TOKEN" "$INFLUXDB_HOST/ping" --max-time 5   # HEAD — returns 404
curl -sS -i -H "Authorization: Bearer $INFLUXDB_TOKEN" "$INFLUXDB_HOST/ping" --max-time 5   # GET  — returns 200
```

If the HEAD returns 404 and the GET returns 200, you've hit this quirk. (Include the token; without it the GET returns 401, not 200. See [`references/quirks.md` entry 1](../../../../plugins/influxdb3-skills/skills/influxdb/application/references/quirks.md#1-head-ping-returns-404-only-get-ping-works).)

## Fix

Configure the monitor to send an authenticated `GET /ping`. If it only supports `HEAD`, point it at a separate health-check service that performs the authenticated GET against InfluxDB. On Core and Enterprise 3.12.3 the Processing Engine request route also returns 404 for HEAD.

## Run

```bash
export INFLUXDB_HOST=http://localhost:8181
export INFLUXDB_TOKEN=<admin token>

bash broken.sh    # exits non-zero with status: 404
bash fixed.sh     # status 200, prints flavor + version
```

## Where to fetch more

- [`quirks.md` entry 1](../../../../plugins/influxdb3-skills/skills/influxdb/application/references/quirks.md#1-head-ping-returns-404-only-get-ping-works)
- [`references/flavor-detection.md`](../../../../plugins/influxdb3-skills/skills/influxdb/application/references/flavor-detection.md) (uses GET /ping internally)
