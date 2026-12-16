<!-- Built by scripts/sync-example-pages.mjs from examples/application/troubleshooting/silent_auto_create. Edit those files, not this page. -->

# Demo: Silent auto-create misroute

## Symptom

You write data to a database, the call succeeds, you log "Done." But when you query the database name you intended, no rows return. Where did the data go?

## Cause

InfluxDB 3 (default config) silently auto-creates a database on first write. A typo in `INFLUXDB_DATABASE` (or in a hard-coded name in code) becomes a brand-new database with the typo'd name. The intended database keeps growing nothing.

In `broken.py`, the developer intended `sensor_data` but typo'd `senor_data_<ts>`. The write succeeds in the typo'd database. In the intended database, a query can report a missing table or return existing rows without the new point.

## Diagnostic step

List the databases visible to your token; check for typo'd siblings:

```bash
influxdb3 show databases --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN" --format json | python3 -c "
import json, sys
dbs = [d['iox::database'] for d in json.load(sys.stdin)]
print([d for d in dbs if d == 'sensor_data' or d.startswith('senor_data_')])
"
```

If you see both `sensor_data` and `senor_data` (or similar), one is the typo.

## Fix

`fixed.py` adds a verify-then-create-if-missing step BEFORE the first write. The intended database name is checked against the live list; if it's missing, it's created explicitly. No silent surprise.

Generated production code should also include this kind of startup check, or explicit database creation as part of the deployment pipeline.

For deeper recovery (if you've already misrouted production data), see [`references/troubleshooting.md` → "Silent auto-create misroute"](../../references/troubleshooting.md#silent-auto-create-misroute).

## Run

```bash
# .env should have INFLUXDB_HOST and INFLUXDB_ADMIN_TOKEN
python broken.py    # creates senor_data_<ts>; "succeeds"; manual cleanup needed
python fixed.py     # creates admin_test_sensor_data_<uuid>; verifies; auto-cleans up
```

> The broken version creates a real `senor_data_<ts>` database that is NOT auto-cleaned. After running it, manually run:
>
> ```bash
> influxdb3 show databases --host "$INFLUXDB_HOST" --format json --token "$INFLUXDB_ADMIN_TOKEN" | python3 -c "import json,sys; print([d['iox::database'] for d in json.load(sys.stdin) if 'senor_data_' in d['iox::database']])"
> # Set DEMO_DB to the exact typo database name printed by broken.py.
> influxdb3 delete database "${DEMO_DB:?set DEMO_DB first}" --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
> ```

## Files

Save each block under its file name.

### `broken.py`

```python
"""BROKEN: writes to a typo'd database name; "succeeds" silently.

Symptom: this script reports "==> Done", but the data is in `senor_data_<ts>`
(misspelled), NOT `sensor_data` (intended). When the developer queries
`SELECT * FROM sensor_data`, they see 0 rows and conclude something else
is wrong.

This is the silent auto-create misroute. The fix is in `fixed.py`.
"""
from __future__ import annotations

import os
import time

import requests
from dotenv import load_dotenv


def main() -> None:
    load_dotenv()
    host = os.environ["INFLUXDB_HOST"]
    token = os.environ["INFLUXDB_ADMIN_TOKEN"]

    # NOTE: the developer *intended* "sensor_data" but typo'd "senor_data".
    # Without an existence check, v3 silently creates the typo'd DB on first write.
    intended_db = "sensor_data"  # what the developer thinks they're writing to
    actual_db = f"senor_data_{int(time.time())}"  # what the script ACTUALLY writes to

    print(f"==> Writing to '{actual_db}' (typo of '{intended_db}')")
    now = int(time.time())
    r = requests.post(
        f"{host}/api/v3/write_lp",
        params={"db": actual_db, "precision": "second"},
        headers={"Authorization": f"Bearer {token}"},
        data=f"sensors,host=h1 value=1.0 {now}".encode(),
        timeout=10,
    )
    print(f"   HTTP {r.status_code}")
    print("==> Done.")  # ← the lie. Data is NOT in `sensor_data`.


if __name__ == "__main__":
    main()
```

### `fixed.py`

```python
"""FIXED: verifies the database exists before the first write.

Includes trapped cleanup so the demo doesn't leave orphan resources.
"""
from __future__ import annotations

import os
import sys
import time
import uuid

import requests
from dotenv import load_dotenv


def list_dbs(host: str, token: str) -> list[str]:
    r = requests.get(
        f"{host}/api/v3/configure/database",
        params={"format": "json"},
        headers={"Authorization": f"Bearer {token}"},
        timeout=10,
    )
    r.raise_for_status()
    return [row["iox::database"] for row in r.json()]


def create_db(host: str, token: str, db: str) -> None:
    r = requests.post(
        f"{host}/api/v3/configure/database",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"db": db},
        timeout=10,
    )
    r.raise_for_status()


def delete_db(host: str, token: str, db: str) -> None:
    r = requests.delete(
        f"{host}/api/v3/configure/database",
        params={"db": db},
        headers={"Authorization": f"Bearer {token}"},
        timeout=10,
    )
    if r.status_code not in (200, 204, 404):
        r.raise_for_status()


def write_lp(host: str, token: str, db: str, line: str) -> int:
    r = requests.post(
        f"{host}/api/v3/write_lp",
        params={"db": db, "precision": "second"},
        headers={"Authorization": f"Bearer {token}"},
        data=line.encode(),
        timeout=10,
    )
    return r.status_code


def main() -> int:
    load_dotenv()
    host = os.environ["INFLUXDB_HOST"]
    token = os.environ["INFLUXDB_ADMIN_TOKEN"]

    # For demo purposes use a throwaway DB so we don't pollute a customer's "sensor_data".
    intended_db = f"admin_test_sensor_data_{uuid.uuid4().hex}"

    print(f"==> Verifying '{intended_db}' exists")
    existing = list_dbs(host, token)
    if intended_db in existing:
        print("   Database already exists. Stopping before writing or cleanup.")
        return 1
    create_db(host, token, intended_db)
    try:
        print(f"==> Writing to '{intended_db}'")
        now = int(time.time())
        sc = write_lp(host, token, intended_db, f"sensors,host=h1 value=1.0 {now}")
        print(f"   HTTP {sc}")
        if sc not in (200, 204):
            print("   FAIL: write rejected")
            return 1
        print(f"==> Server accepted the write to '{intended_db}'.")
        return 0
    finally:
        delete_db(host, token, intended_db)
        print(f"   cleanup: deleted {intended_db}")


if __name__ == "__main__":
    sys.exit(main())
```
