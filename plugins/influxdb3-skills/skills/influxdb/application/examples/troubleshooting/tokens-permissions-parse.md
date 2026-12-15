<!-- Built by scripts/sync-example-pages.mjs from examples/application/troubleshooting/tokens_permissions_parse. Edit those files, not this page. -->

# Demo: `system.tokens.permissions` is a JSON-encoded string

## Symptom

You write a script to find all tokens with read+write on a specific database:

```python
for perm in row["permissions"]:
    if "db:my_db" in perm:
        ...
```

The filter returns ZERO matches even when tokens with those permissions clearly exist. (Or, with shorter test strings, false positives appear from character coincidence rather than permission semantics.) Either way, the filter doesn't behave like an iteration over permission entries.

## Cause

On Enterprise the `permissions` column in `system.tokens` is stored as a **JSON-encoded string** like `'["db:gf_ha:read", "db:gf_ha:write"]'`, not as a native array. Iterating it yields characters of the string, not permission entries.

## Diagnostic step

Inspect the actual type of the column value:

```python
print(type(row["permissions"]))   # <class 'str'>
print(repr(row["permissions"]))   # '["db:gf_ha:read", "db:gf_ha:write"]'
```

On Core 3.12.3 an admin token returns the literal wildcard `*:*:*`. Core has no database-scoped tokens.

## Fix

`json.loads()` (Python) or `JSON.parse()` (JS) the column value first; then iterate the resulting list.

```python
import json
raw = row["permissions"]
perms = [raw] if raw == "*:*:*" else json.loads(raw)
for perm in perms:                       # iterate strings, not characters
    if perm.startswith("db:my_db:"):
        ...
```

## Run

```bash
# .env should have INFLUXDB_HOST, INFLUXDB_ADMIN_TOKEN
python broken.py    # always reports 0 matches, regardless of real state
python fixed.py     # iterates parsed permission entries; matches actually work
```

The demo doesn't create or delete any resources — it only reads from `system.tokens`.

## Where to fetch more

- [`quirks.md` entry 4](../../references/quirks.md#4-systemtokenspermissions-is-a-json-encoded-string) (canonical home for this quirk)
- [`references/admin-http-api.md` → "List tokens — use SQL on `system.tokens`"](../../references/admin-http-api.md#list-tokens--use-sql-on-systemtokens)
- [`references/tokens.md` → "Permission-string syntax"](../../references/tokens.md#permission-string-syntax)

## Files

Save each block under its file name.

### `broken.py`

```python
"""BROKEN: treats system.tokens.permissions as a list; iterates characters.

Symptom: looking for tokens with `db:my_db:*` permissions returns ZERO
matches even though tokens with those permissions exist. Why: iterating
`row["permissions"]` walks the JSON-encoded *string* one character at a
time, so `perm` is just a single character like `[` or `"` — and
`"db:my_db" in "<single_char>"` is always False. The dev sees an empty
result and incorrectly concludes "no tokens match."

Quirk reference: `quirks.md` entry 4.
"""
from __future__ import annotations

import os

import requests
from dotenv import load_dotenv


def main() -> None:
    load_dotenv()
    host = os.environ["INFLUXDB_HOST"]
    token = os.environ["INFLUXDB_ADMIN_TOKEN"]

    # Query system.tokens
    r = requests.post(
        f"{host}/api/v3/query_sql",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"db": "_internal", "q": "SELECT name, permissions FROM system.tokens LIMIT 10"},
        timeout=10,
    )
    r.raise_for_status()
    rows = r.json()

    print("==> Tokens with db:gf_ha access (BROKEN filter):")
    matched = 0
    for row in rows:
        # WRONG: row["permissions"] is a JSON-encoded string, not a list.
        # Iterating walks characters, so `perm` is just a single char like
        # `[` or `"` — and "db:gf_ha" is never a substring of a single char.
        # Result: zero matches, even when matching tokens exist.
        for perm in row["permissions"]:
            if "db:gf_ha" in perm:
                print(f"   {row['name']!r} → {perm}")
                matched += 1
                break
    print(f"   (matched {matched})")


if __name__ == "__main__":
    main()
```

### `fixed.py`

```python
"""FIXED: JSON.parse system.tokens.permissions before iterating.

On Enterprise the column is a JSON-encoded string of short-form permission strings:
  '[\"db:my_db:read\", \"db:my_db:write\"]'
Parse first, then iterate.

Quirk reference: `quirks.md` entry 4.
"""
from __future__ import annotations

import json
import os

import requests
from dotenv import load_dotenv


def main() -> None:
    load_dotenv()
    host = os.environ["INFLUXDB_HOST"]
    token = os.environ["INFLUXDB_ADMIN_TOKEN"]

    r = requests.post(
        f"{host}/api/v3/query_sql",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"db": "_internal", "q": "SELECT name, permissions FROM system.tokens LIMIT 10"},
        timeout=10,
    )
    r.raise_for_status()
    rows = r.json()

    print("==> Tokens with db:gf_ha access (FIXED filter):")
    for row in rows:
        # CORRECT: parse the JSON string first.
        raw = row["permissions"]
        perms = [raw] if raw == "*:*:*" else json.loads(raw)
        for perm in perms:
            if perm.startswith("db:gf_ha:"):
                print(f"   {row['name']!r} → {perm}")
                break


if __name__ == "__main__":
    main()
```
