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

A scoped token limits the damage of a leak. This fix requires InfluxDB 3 Enterprise or InfluxDB 3 Cloud. On Core, every token is an admin token; give each application its own named admin token so you can revoke it alone. See [`references/tokens.md` → "InfluxDB 3 Core: admin tokens only."](../../../../plugins/influxdb3-skills/skills/influxdb/application/references/tokens.md#influxdb-3-core-admin-tokens-only)

For production rotation see [`references/tokens.md` → "Token rotation pattern"](../../../../plugins/influxdb3-skills/skills/influxdb/application/references/tokens.md#token-rotation-pattern).

## Run

```bash
# .env should have INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN, INFLUXDB_DATABASE
python broken.py    # uses admin token for write — works, with the risk above
python fixed.py     # provisions scoped token, uses it, cleans up
```

The broken version doesn't create any orphan resources; it just uses the admin token. The fixed version creates and cleans up an `admin_test_app_token_<ts>`.

## Where to fetch more

- [`SKILL.md` → "Tokens"](../../../../plugins/influxdb3-skills/skills/influxdb/application/guide.md#11-tokens)
- [`references/troubleshooting.md` → "Auth failures"](../../../../plugins/influxdb3-skills/skills/influxdb/application/references/troubleshooting.md#auth-failures)
