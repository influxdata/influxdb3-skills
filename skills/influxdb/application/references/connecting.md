# Connecting & Authenticating to InfluxDB 3

## Configuration rules

1. **Read settings from env vars in production code.** `INFLUXDB_HOST`, `INFLUXDB_TOKEN`, and `INFLUXDB_DATABASE` are the canonical names. Reuse them across languages so a developer can switch languages without reconfiguring.
2. **Local development.** A developer can supply settings through the process environment or a local `.env` file. Preserve values already supplied by the environment.
3. **Add `.env` to `.gitignore` first.** Before generating any code that creates or reads a `.env` file, check that `.gitignore` exists and contains `.env`, and add the entry if it doesn't. If the developer skips this step, tell them that committing `.env` publishes the token, then use the process environment.
4. **Ship `.env.example` instead.** A committed file with the required keys and stub values, so a new developer cloning the repo knows what to set.

## Canonical env vars

| Variable | Required | Notes |
|---|---|---|
| `INFLUXDB_HOST` | yes | Full URL including scheme and port, for example `http://localhost:8181` |
| `INFLUXDB_TOKEN` | yes | Database-scoped token, or a named admin token on Core |
| `INFLUXDB_DATABASE` | yes | The database name |

## Setup commands

On Core and Enterprise, set `INFLUXDB_HOST` to the intended server URL, including the port.

1. Start the server: `influxdb3 serve --object-store=...` ([`references/installing.md`](installing.md)).
2. Create the operator token. On a new server this needs no existing token:
   `influxdb3 create token --admin --host "$INFLUXDB_HOST"`.
   The token is shown once. Save it as `INFLUXDB_ADMIN_TOKEN`.
3. Create the database:
   - CLI: `influxdb3 create database <name> --token "$INFLUXDB_ADMIN_TOKEN" --host "$INFLUXDB_HOST"`
   - HTTP: `POST /api/v3/configure/database` with `Authorization: Bearer $INFLUXDB_ADMIN_TOKEN` and body `{"db":"<name>"}`
   - More: [`references/databases.md`](databases.md).
4. Create the application token, which the application reads from `INFLUXDB_TOKEN`:
   - Enterprise: `influxdb3 create token --permission "db:<name>:read,write" --name <app> --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"`
   - Core, which has admin tokens only: `influxdb3 create token --admin --name <app> --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"` ([`references/tokens.md` → "InfluxDB 3 Core: admin tokens only"](tokens.md#influxdb-3-core-admin-tokens-only))
   - Verify the returned credential with an authenticated request to that host. On 3.12.3 a token command can exit zero after a connection failure.
   - Rotation: [`references/tokens.md`](tokens.md).

On InfluxDB 3 Cloud, create the database and a database-scoped token as its docs describe ([`references/doc-urls.md`](doc-urls.md)).

In the developer's workspace:

For local file-based configuration, first add the ignore rule in the repository root and verify it is effective:

```bash
git check-ignore --no-index -q -- .env || printf '%s\n' '.env' >> .gitignore
git check-ignore -q -- .env
```

If verification fails, check whether Git already tracks the file before proceeding. Ship `.env.example` with the canonical keys and stub values. The operator supplies credentials privately through the environment or their chosen secret store.

## `.env` loaders per language

| Language | Library | Snippet |
|---|---|---|
| Python | `python-dotenv` | `from dotenv import load_dotenv; load_dotenv()` at the top of the entry point |
| JavaScript / TypeScript | `dotenv` | `import 'dotenv/config'` (ESM) or `require('dotenv').config()` (CJS) |
| Go | `github.com/joho/godotenv` | `_ = godotenv.Load()` at the top of `main()` |
| Java | `io.github.cdimascio:dotenv-java` | `Dotenv dotenv = Dotenv.configure().ignoreIfMissing().load();` then `dotenv.get("INFLUXDB_TOKEN")` |
| C# | `DotNetEnv` | `DotNetEnv.Env.NoClobber().Load();` at startup, then `Environment.GetEnvironmentVariable(...)` |

## Check that the database exists

During self-hosted setup, list databases with the admin credential on the intended host.

```bash
influxdb3 show databases --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"
```

HTTP:

```bash
curl --fail-with-body -sS "$INFLUXDB_HOST/api/v3/configure/database?format=json" \
  -H "Authorization: Bearer $INFLUXDB_ADMIN_TOKEN"
```

If the admin listing succeeds and the intended database is absent, create it when provisioning is part of the task:

```bash
curl --fail-with-body -sS -X POST "$INFLUXDB_HOST/api/v3/configure/database" \
  -H "Authorization: Bearer $INFLUXDB_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary "$(jq -nc --arg db "${INFLUXDB_DATABASE:?Set the intended database}" '{db: $db}')"
```

Application startup uses the application credential. An Enterprise scoped token sees only its permitted databases. If the target is absent from that list or a query gets 403, report the host and database and ask an administrator to check access and existence.
If data already went to a misspelled database, see [`references/troubleshooting.md` → "Silent auto-create misroute"](troubleshooting.md#silent-auto-create-misroute).

## When the developer pushes back on env vars

If they want a config file or hard-coded constants for "just a quick test":

- Give a runnable example that reads `INFLUXDB_TOKEN` from the environment. Follow the [credential guidance](../../references/credentials.md) if a token was pasted.
- If they want a `.env`, follow rule 3.
