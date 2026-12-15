# Token management

## Three kinds of tokens

| Token type | When created | Used for | Stored where |
|---|---|---|---|
| **Operator token** (`_admin`) | The first `influxdb3 create token --admin` on a new self-hosted Core or Enterprise server. InfluxData manages the operator credential on InfluxDB 3 Cloud | Admin operations: creating databases and other tokens. It can't be deleted; regenerate it to rotate it | Shown once at creation. Store it in `INFLUXDB_ADMIN_TOKEN` or a secret manager |
| **Named admin token** | `influxdb3 create token --admin --name <name>` | Admin automation, and application code on Core | The consumer's secret manager or env var |
| **Scoped resource token** *(Enterprise and InfluxDB 3 Cloud only)* | Created via `--permission` referencing a specific database | Application code: writing data, querying | The application's `INFLUXDB_TOKEN` env var, or its secret manager |

Why an application needs its own token, shown live: [`examples/troubleshooting/admin-token-at-data-plane.md`](../examples/troubleshooting/admin-token-at-data-plane.md).

## InfluxDB 3 Core: admin tokens only

- InfluxDB 3 Core has no resource tokens and no RBAC.
  Every Core token is an admin token.
- Resource tokens are an InfluxDB 3 Enterprise and InfluxDB 3 Cloud feature.
  The scoped-token rule above, and the scoped-token CLI and HTTP examples in this file, apply only to those products.
- On Core, `influxdb3 create token` offers only `--admin`, not `--permission`.
  Core has no resource-token endpoint.
  On Core, `/api/v3/configure/token` accepts only `DELETE`, and `/api/v3/enterprise/configure/token` doesn't exist.
- A Core application authenticates with an admin token.
  Run Core in a trusted context, and treat any Core token as full admin.
  One leaked token compromises the whole instance.
- Give each Core application its own named admin token, not the operator token:
  `influxdb3 create token --admin --name <app> --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"`, with optional `--expiry`.
  You can then delete or replace one application's token without regenerating the operator token, which deactivates the old one for every client that uses it.

## CLI

### Create or regenerate the admin token

```bash
# Create a new named admin token
influxdb3 create token --admin --name <name> --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"

# Regenerate the operator token (rotate the bootstrap admin). Pass the current
# operator token. The old operator token stops working immediately (401).
influxdb3 create token --admin --regenerate --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"

# With expiry
influxdb3 create token --admin --name <name> --expiry 90d --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
```

On Core and Enterprise 3.12.3, CLI regeneration requires an interactive confirmation. Enter `yes` when prompted. Without confirmation the CLI can exit zero and leave the old token active. For unattended rotation, use the [authenticated HTTP regeneration endpoint](admin-http-api.md#regenerate-the-operator-token) and capture the replacement directly in the secret store. Verify that the replacement can perform an authenticated probe and the superseded credential receives 401.

The new token's secret value is printed to stdout **once** when created — capture it immediately. The server stores only a hash; if you lose the plaintext, you must create a new token.

For scripted first-time setup, use the [bootstrap example](installing.md#bootstrap-create-the-operatoradmin-token). It selects the host, validates the JSON response and exports the credential only when the server returns a token.

### Create a scoped resource token

`--name` and `--permission` are required. Permission format: `$RESOURCE_TYPE:$RESOURCE_NAMES:$ACTIONS`.

```bash
influxdb3 create token \
  --permission "db:<dbname>:read,write" \
  --name <token-name> \
  --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"

# Multiple permissions
influxdb3 create token \
  --permission "db:db1:read,write" \
  --permission "db:db2:read" \
  --name <token-name> \
  --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"

# With expiry
influxdb3 create token \
  --permission "db:<dbname>:read,write" \
  --name <token-name> \
  --expiry 30d \
  --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
```

Resource type: `db` or `system`. Action for `db`: `read` or `write`. `system` permissions are read-only. `*` is allowed for `RESOURCE_NAMES` (e.g., `db:*:read,write` to grant cross-database access — use sparingly).

### List tokens

```bash
influxdb3 show tokens --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
influxdb3 show tokens --format json --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
```

The CLI internally queries `system.tokens` under `_internal`. Equivalent SQL:

```sql
SELECT * FROM system.tokens;
```

> **Filtering by name? Bind it, don't interpolate.** Token names are user-chosen, so `WHERE name = '<name>'` built by string-concatenation is a SQL-injection vector. Pass the name as a bound parameter (`WHERE name = $name` with a `params`/`query_parameters` object) — see [`references/querying.md` → "Parameterize user input"](querying.md#parameterize-user-input--always) and the [admin lifecycle example](../examples/admin-python.md).

> Enterprise returns a JSON-encoded array in the `permissions` column. On Core 3.12.3, admin tokens return the literal wildcard `*:*:*`. See [`references/admin-http-api.md` → "List tokens"](admin-http-api.md#list-tokens--use-sql-on-systemtokens).

### Delete a token

```bash
influxdb3 delete token --token-name <name> -y --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
```

> Confirm that revocation is authorized for this host and token before using `-y`. The flag is `--token-name` (not positional, no `--force`). Don't confuse with `--token`, which is the admin token used to authenticate the request.

## Permission-string syntax

Format: `<resource_type>:<resource_names>:<actions>` where:

- `<resource_type>` is `db` or `system`
- `<resource_names>` is a comma-separated list of names, or `*` for all
- `<actions>` is `read`, `write`, or `read,write` for `db`, and `read` for `system`

Examples:

```text
db:sensors:read,write       Full access to one DB
db:sensors:read             Read-only access to one DB
db:sensors,metrics:read     Read-only across two DBs
db:*:read                   Read-only across ALL DBs (use sparingly)
system:health:read          Read the /health endpoint (system permissions cover system endpoints, read-only)
```

For HTTP-API token creation, the equivalent **structured form** is:

```json
{
  "resource_type": "db",
  "resource_names": ["sensors"],
  "actions": ["read", "write"]
}
```

The CLI's short-form string and the HTTP body's structured object encode the same permission. The `system.tokens` table stores a JSON-string of short-form strings.

## HTTP API

See [`references/admin-http-api.md`](admin-http-api.md) for full request/response shapes:

- Resource token create (Enterprise and InfluxDB 3 Cloud): `POST /api/v3/enterprise/configure/token`. Core has none; see "InfluxDB 3 Core: admin tokens only."
- Named admin token create (both): `POST /api/v3/configure/token/named_admin` with body `{"token_name": "<name>"}`
- Delete token (both): `DELETE /api/v3/configure/token?token_name=<name>`
- List tokens: SQL on `system.tokens`

## Token rotation pattern

First identify the product and token type. On self-hosted Core or Enterprise, rotate the operator token through [operator regeneration](#create-or-regenerate-the-admin-token). Regeneration immediately invalidates its predecessor. On InfluxDB 3 Cloud, InfluxData manages the operator token. Customers manage named admin and database tokens through the [Cloud token procedures](https://docs.influxdata.com/influxdb3/cloud/admin/tokens/).

For a named application credential:

1. **Create the new token** with the same permissions as the old one.
2. **Update the consumer’s credential** through its secret manager or injected environment.
3. **Reload each consumer and verify its access.** For read/write access, write a distinct point through each consumer using the replacement and read it back through that consumer. If an operator runs the probes, ask for each result.
4. **Revoke the old token** after every consumer's probes succeed and the operator authorizes deletion. Keep both tokens active if any result is missing or failed.

What goes wrong in other orders:
- Delete-then-create: every consumer fails between the two steps (downtime).
- Create without swapping: consumers keep using the old token, so nothing was rotated, and the old token stays valid.
- Swap-without-restart: long-running connections may keep using the old token until they reconnect.

For InfluxDB 3 Cloud tokens, see its docs through [`references/doc-urls.md`](doc-urls.md).

## Multi-tenant applications

For a SaaS backend, use an application token and authenticate end users in the application.
Thousands of per-user tokens are hard to operate.
Authenticate the end user in your application, then make the InfluxDB call with one application token.
A resource token is scoped to whole databases, not to rows, so a token per customer isolates customers only if each customer has its own database.
When a developer asks for a token per end user, lead with this recommendation.
If they still need per-customer tokens, give the token code after it.

## Where to fetch more

[`references/doc-urls.md` → "Enterprise CLI reference"](doc-urls.md) for the token commands.
