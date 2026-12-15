# Diagnostic toolkit

`diagnose.py` runs a one-page health check on your InfluxDB 3 instance. Useful when something feels off and you want a sanity check before you paste an error into your agent.

## What it does

1. `HEAD /ping` — expecting 404 (a known quirk; only GET works on `/ping`). Any HTTP response shows the host is reachable.
2. `GET /ping` expects 200 with an admin token and reports the build/version headers.
   An Enterprise scoped token can return 403 while permitted queries work.
   In that case, the diagnostic checks a visible database with `SHOW TABLES` and reports limited read-side health instead of declaring the server down.
3. List databases visible to the token. Reports count + first 5 names.
4. (Admin-scope only) Create a throwaway `diagnose_<ts>` database, write a smoke point, query it back, delete the database. Full health requires SQL to return the one written point and cleanup to succeed.

If the token lacks permission to create a database, the diagnostic verifies a permitted query before reporting read-side health. Other database-creation errors fail the check.

Cleanup follows the pattern in [`examples/admin-http/`](../admin-http/README.md#cleanup-is-trapped): if anything fails, the throwaway DB still gets deleted.

## Run it

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env  # then edit
python diagnose.py
```

## Output

```
InfluxDB 3 diagnostic — health report
==================================================
host: http://localhost:8181

[1] HEAD /ping (expecting 404 — known quirk; only GET works)
    status: 404 (expected — see references/quirks.md entry 1)

[2] GET /ping (expecting 200)
    status: 200
    flavor: Enterprise
    version: 3.12.1

[3] List databases visible to token
    count: 52
    first 5: ['1hr-retention', '2hr-retention', 'Acme-DB', ...]

[4] Write+query smoke (creating throwaway DB diagnose_1778211000)
    write: HTTP 204
    query count: 1
    cleanup: deleted diagnose_1778211000

Done. (Full health: OK)
```

## Where to fetch more

- [`references/troubleshooting.md`](../../../plugins/influxdb3-skills/skills/influxdb/application/references/troubleshooting.md) for symptom→fix lookups
- [`references/quirks.md`](../../../plugins/influxdb3-skills/skills/influxdb/application/references/quirks.md) for non-obvious behaviors
