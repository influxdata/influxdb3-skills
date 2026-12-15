<!-- Built by scripts/sync-example-pages.mjs from examples/application/troubleshooting/admin_token_at_data_plane. Edit those files, not this page. -->

# Demo: Admin token at the data plane

## Symptom

Customer audits their app and finds that the application's runtime code is using the admin token (with `*:*:*` permissions) to do regular writes. The app works. The risk: if that token leaks, an attacker gets full control of every database.

## Cause

The admin token is the first one created (at server bootstrap), so it's already in the secret manager. Application code that only needs to write picks it up.

## Diagnostic step

Check what permissions the application's token has:

```bash
influxdb3 show tokens --host "$INFLUXDB_HOST" --format json --token "$INFLUXDB_ADMIN_TOKEN" | python3 -c "
import json, sys
data = json.load(sys.stdin)
for t in data:
    raw = t['permissions']
    perms = [raw] if raw == '*:*:*' else json.loads(raw)
    if any('*:*:*' in p for p in perms):
        print(f'admin-scoped: {t[\"name\"]} ← used by which app?')
"
```

If the token your application uses appears in that list, it's an admin token.

## Fix

`fixed.py` shows the structure: provision a scoped resource token at deploy time using the admin token, store the SCOPED token as the application's secret, use only the scoped token for runtime writes. The admin token stays in the deploy/CI environment only.

A scoped token limits the damage of a leak. This fix requires InfluxDB 3 Enterprise or InfluxDB 3 Cloud. On Core, every token is an admin token; give each application its own named admin token so you can revoke it alone. See [`references/tokens.md` → "InfluxDB 3 Core: admin tokens only."](../../references/tokens.md#influxdb-3-core-admin-tokens-only)

For production rotation see [`references/tokens.md` → "Token rotation pattern"](../../references/tokens.md#token-rotation-pattern).

## Run

```bash
# .env should have INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN, INFLUXDB_DATABASE
python broken.py    # uses admin token for write — works, with the risk above
python fixed.py     # provisions scoped token, uses it, cleans up
```

The broken version doesn't create any orphan resources; it just uses the admin token. The fixed version creates and cleans up an `admin_test_app_token_<ts>`.

## Where to fetch more

- [`SKILL.md` → "Tokens"](../../guide.md#11-tokens)
- [`references/troubleshooting.md` → "Auth failures"](../../references/troubleshooting.md#auth-failures)

## Files

Save each block under its file name.

### `broken.py`

```python
"""BROKEN: application code uses the admin token for data-plane writes.

This works (admin scope is broad enough), but it's a security anti-pattern:
- One leaked admin token = total compromise of every database.
- Application code accidentally has the ability to create + delete databases.
- Rotating the admin token requires rotating EVERY application's secret store.

The fix is to create a scoped resource token at deploy time and use that
for runtime writes. The admin token stays in the deploy/CI environment only.
"""
from __future__ import annotations

import os
import time

import requests
from dotenv import load_dotenv


def main() -> None:
    load_dotenv()
    host = os.environ["INFLUXDB_HOST"]
    admin_token = os.environ["INFLUXDB_ADMIN_TOKEN"]  # ← whatever the customer happens to have
    db = os.environ.get("INFLUXDB_DATABASE", "claude_skill_test")

    # ANTI-PATTERN: using an admin token for runtime writes.
    print(f"==> Writing to '{db}' with the admin token (anti-pattern)")
    now = int(time.time())
    r = requests.post(
        f"{host}/api/v3/write_lp",
        params={"db": db, "precision": "second"},
        headers={"Authorization": f"Bearer {admin_token}"},  # ← admin token at the data plane
        data=f"sensors,host=h1 value=1.0 {now}".encode(),
        timeout=10,
    )
    print(f"   HTTP {r.status_code}")
    # The write probably "works", but the application now has admin powers.
    # If this script's secret manager leaks, the attacker can create/drop DBs.


if __name__ == "__main__":
    main()
```

### `fixed.py`

```python
"""FIXED: provision a scoped resource token at startup; use that for runtime writes.

Creates a scoped token via the admin token at deploy/init time, stores it as
the application's actual secret, and uses it for runtime writes. The admin
token never appears in the runtime data-plane code path.

Demonstrates trapped cleanup of the deploy-time token after the demo runs.
For real production deploys, the scoped token is provisioned ONCE during
infrastructure setup, then rotated per `references/tokens.md`.
"""
from __future__ import annotations

import os
import sys
import time

import requests
from dotenv import load_dotenv


def create_scoped_token(host: str, admin_token: str, name: str, db: str) -> str:
    """Enterprise and InfluxDB 3 Cloud only. Core has no resource tokens (references/tokens.md)."""
    r = requests.post(
        f"{host}/api/v3/enterprise/configure/token",
        headers={"Authorization": f"Bearer {admin_token}", "Content-Type": "application/json"},
        json={
            "type": "resource",
            "token_name": name,
            "permissions": [
                {"resource_type": "db", "resource_names": [db], "actions": ["read", "write"]}
            ],
        },
        timeout=10,
    )
    r.raise_for_status()
    return r.json()["token"]


def delete_token(host: str, admin_token: str, name: str) -> None:
    r = requests.delete(
        f"{host}/api/v3/configure/token",
        params={"token_name": name},
        headers={"Authorization": f"Bearer {admin_token}"},
        timeout=10,
    )
    if r.status_code not in (200, 204, 404):
        r.raise_for_status()


def write_lp(host: str, scoped_token: str, db: str, line: str) -> int:
    r = requests.post(
        f"{host}/api/v3/write_lp",
        params={"db": db, "precision": "second"},
        headers={"Authorization": f"Bearer {scoped_token}"},
        data=line.encode(),
        timeout=10,
    )
    return r.status_code


def main() -> int:
    load_dotenv()
    host = os.environ["INFLUXDB_HOST"]
    admin_token = os.environ["INFLUXDB_ADMIN_TOKEN"]
    db = os.environ.get("INFLUXDB_DATABASE", "claude_skill_test")

    ts = int(time.time())
    scoped_name = f"admin_test_app_token_{ts}"

    # 1. PROVISIONING (admin token used here, then never again)
    print(f"==> [provision] creating scoped token '{scoped_name}' for '{db}'")
    scoped_token = create_scoped_token(host, admin_token, scoped_name, db)
    print(f"   ok (secret length {len(scoped_token)})")

    try:
        # 2. RUNTIME (only the scoped token is used)
        print(f"==> [runtime] writing to '{db}' with the scoped token")
        now = int(time.time())
        sc = write_lp(host, scoped_token, db, f"sensors,host=h1 value=1.0 {now}")
        print(f"   HTTP {sc}")
        if sc not in (200, 204):
            print("   FAIL")
            return 1
        return 0
    finally:
        # 3. CLEANUP — for the demo. In production, the scoped token persists
        #    until rotated. Cleanup uses the admin token (provisioning scope).
        print(f"==> [cleanup] revoking '{scoped_name}'")
        delete_token(host, admin_token, scoped_name)


if __name__ == "__main__":
    sys.exit(main())
```
