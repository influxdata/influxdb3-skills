<!-- Built by scripts/sync-example-pages.mjs from examples/application/diagnose. Edit those files, not this page. -->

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

Cleanup runs in a `finally` block: if anything fails, the throwaway DB still gets deleted.

## Run it

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env  # then edit
python diagnose.py
```

## Output

```text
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

- [`references/troubleshooting.md`](../references/troubleshooting.md) for symptom→fix lookups
- [`references/quirks.md`](../references/quirks.md) for non-obvious behaviors

## Files

Save each block under its file name.

### `diagnose.py`

```python
"""InfluxDB 3 diagnostic toolkit.

Runs a one-page health check:
  - HEAD /ping  (expecting 404 — known quirk; included to surface it)
  - GET /ping   (expecting 200; reports flavor + version from x-influxdb-build / x-influxdb-version)
  - List databases visible to the token (count + first 5)
  - If admin scope: create diagnose_<ts> DB, write a smoke point, query it back, delete the DB
  - If non-admin: skip the write smoke; report "diagnostic limited to read-side"

Output is the first thing a customer should paste to their agent when something feels off.

Reads INFLUXDB_HOST and INFLUXDB_TOKEN from env or .env.

Trust boundary: INFLUXDB_HOST and the auto-loaded .env decide where the bearer
token is sent. Every request attaches `Authorization: Bearer <token>` to
`{host}/...` with no host validation, so a poisoned env var or a hostile .env in
the working directory would ship the token to an attacker's host. Only run this
against a host you control, and don't load a .env you didn't write.
"""
from __future__ import annotations

import os
import sys
import time
from typing import Optional

import requests
from dotenv import load_dotenv


def _admin_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def head_ping(host: str) -> tuple[int, dict]:
    """HEAD /ping — expected 404 (known quirk)."""
    r = requests.head(f"{host}/ping", timeout=5)
    return r.status_code, dict(r.headers)


def get_ping(host: str, token: str) -> tuple[int, dict]:
    r = requests.get(f"{host}/ping", headers=_admin_headers(token), timeout=5)
    return r.status_code, dict(r.headers)


def list_dbs(host: str, token: str) -> Optional[list[str]]:
    r = requests.get(
        f"{host}/api/v3/configure/database",
        params={"format": "json"},
        headers=_admin_headers(token),
        timeout=10,
    )
    if r.status_code != 200:
        return None
    return [row["iox::database"] for row in r.json()]


def create_db(host: str, token: str, db: str) -> int:
    r = requests.post(
        f"{host}/api/v3/configure/database",
        headers={**_admin_headers(token), "Content-Type": "application/json"},
        json={"db": db},
        timeout=10,
    )
    return r.status_code


def delete_db(host: str, token: str, db: str) -> int:
    r = requests.delete(
        f"{host}/api/v3/configure/database",
        params={"db": db},
        headers=_admin_headers(token),
        timeout=10,
    )
    return r.status_code


def write_lp(host: str, token: str, db: str, line: str) -> int:
    r = requests.post(
        f"{host}/api/v3/write_lp",
        params={"db": db, "precision": "second"},
        headers=_admin_headers(token),
        data=line.encode(),
        timeout=10,
    )
    return r.status_code


def query_sql(host: str, token: str, db: str, q: str) -> Optional[list[dict]]:
    r = requests.post(
        f"{host}/api/v3/query_sql",
        headers={**_admin_headers(token), "Content-Type": "application/json"},
        json={"db": db, "q": q},
        timeout=10,
    )
    if r.status_code != 200:
        return None
    return r.json()


def verify_read_access(host: str, token: str, dbs: list[str]) -> int:
    database = os.environ.get("INFLUXDB_DATABASE") or (dbs[0] if dbs else None)
    if not database:
        print("    LIMITED: no visible database; query access is unverified, not proof the server is down")
        return 1
    rows = query_sql(host, token, database, "SHOW TABLES")
    if rows is None:
        print("    FAIL: query access could not be verified for the selected database")
        return 1
    print("    permitted database query: OK")
    print("    diagnostic limited to read-side; admin token required for full checks")
    print("Done. (Read-side health: OK)")
    return 0


def main() -> int:
    load_dotenv()
    host = os.environ.get("INFLUXDB_HOST")
    token = os.environ.get("INFLUXDB_TOKEN")
    if not host or not token:
        print("FAIL: INFLUXDB_HOST and INFLUXDB_TOKEN must be set in env or .env")
        return 1

    print("InfluxDB 3 diagnostic — health report")
    print("=" * 50)
    print(f"host: {host}")
    print()

    # 1. HEAD /ping — surfaces the "HEAD not supported" quirk
    # Note: with auth, HEAD returns 404; without auth, HEAD returns 401.
    # Either way, HEAD is not the right method — only GET works on /ping.
    print("[1] HEAD /ping (NOT supported — quirk; only GET works)")
    try:
        sc, _ = head_ping(host)
        if sc == 404:
            print(f"    status: {sc} (HEAD route not registered — see references/quirks.md entry 1)")
        elif sc == 401:
            print(f"    status: {sc} (no auth on HEAD; the 404 quirk also applies — see references/quirks.md entry 1)")
        elif sc == 200:
            print(f"    status: {sc} (unexpected — HEAD usually fails on /ping)")
        else:
            print(f"    status: {sc} (unexpected)")
    except Exception as exc:
        print(f"    FAIL: connection error: {exc}")
        return 1
    print()

    # 2. GET /ping
    print("[2] GET /ping (expecting 200)")
    try:
        sc, headers = get_ping(host, token)
    except Exception as exc:
        print(f"    FAIL: connection error: {exc}")
        return 1
    if sc not in (200, 403):
        print(f"    FAIL: status {sc}")
        if sc == 401:
            print("    → token rejected. Confirm INFLUXDB_TOKEN value and host match.")
        return 1
    limited_probe = sc == 403
    if limited_probe:
        print("    status: 403 (health-route access denied; checking permitted database access)")
    flavor = headers.get("x-influxdb-build", "<missing>")
    version = headers.get("x-influxdb-version", "<missing>")
    if not limited_probe:
        print("    status: 200")
    print(f"    flavor: {flavor}")
    print(f"    version: {version}")
    print()

    # 3. list databases
    print("[3] List databases visible to token")
    dbs = list_dbs(host, token)
    if dbs is None:
        print("    FAIL: list databases returned non-200 (token may lack scope)")
        return 1
    print(f"    count: {len(dbs)}")
    sample = dbs[:5]
    print(f"    first 5: {sample}")
    print()

    if limited_probe:
        return verify_read_access(host, token, dbs)

    # 4. write smoke (only if admin scope; detect via attempt to create a throwaway DB)
    ts = int(time.time())
    test_db = f"diagnose_{ts}"
    print(f"[4] Write+query smoke (creating throwaway DB {test_db})")
    sc = create_db(host, token, test_db)
    if sc == 403:
        print("    SKIP: create database denied; checking permitted database access")
        return verify_read_access(host, token, dbs)
    if sc != 200:
        print(f"    FAIL: create database returned {sc}")
        return 1
    try:
        # write
        now = int(time.time())
        sc = write_lp(host, token, test_db, f"diagnose_smoke,host=h1 value=1.0 {now}")
        if sc not in (200, 204):
            print(f"    FAIL: write returned {sc}")
            return 1
        print(f"    write: HTTP {sc}")
        # query
        # A successful write can take a moment to become visible to SQL.
        for attempt in range(6):
            rows = query_sql(host, token, test_db, "SELECT count(*) AS n FROM diagnose_smoke")
            if rows == [{"n": 1}]:
                break
            if rows != [{"n": 0}] or attempt == 5:
                print("    FAIL: query did not return the written smoke point")
                return 1
            time.sleep(0.5)
        print("    query count: 1")
    finally:
        sc = delete_db(host, token, test_db)
        if sc not in (200, 204, 404):
            print(f"    WARN: cleanup of {test_db} returned {sc}; check for orphan")
        else:
            print(f"    cleanup: deleted {test_db}")
    print()

    if sc not in (200, 204, 404):
        return 1
    print("Done. (Full health: OK)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

### `requirements.txt`

```text
requests>=2.31
python-dotenv>=1.0
```

### `.env.example`

```text
INFLUXDB_HOST=http://localhost:8181
INFLUXDB_TOKEN=replace-with-your-token
```
