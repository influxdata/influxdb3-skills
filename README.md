# influxdb3-skills

Write, query, and manage your data in InfluxDB 3.
Generate application code that connects to InfluxDB 3 Core, Enterprise, or Cloud, writes line protocol, and runs SQL and InfluxQL queries.
Design schemas, manage databases and tokens, and troubleshoot connection, write, and query errors.
On Core and Enterprise, build, install, and test Processing Engine plugins: Python code that runs inside the database.

For InfluxDB 3 Cloud, the `influxdb` skill uses Enterprise guidance for writes, queries, and tokens only where the InfluxDB 3 Cloud docs confirm it.
The self-hosted installation and Processing Engine plugin guidance below applies to InfluxDB 3 Core and InfluxDB 3 Enterprise.

## Install

The skills follow the [Agent Skills specification](https://agentskills.io/specification),
so any agent that supports the format can load them.

### Claude Code

```text
/plugin marketplace add influxdata/influxdb3-skills
/plugin install influxdb3-skills@influxdata-influxdb3
```

After upgrading from 0.7.4, use `influxdb3-skills:influxdb` for both application and Processing Engine tasks. It replaces the legacy `influxdb3` and `influxdb3-plugins` skill names. Run `/reload-plugins` to refresh discovery.

To update the plugin:

```text
/plugin marketplace update influxdata-influxdb3
/plugin update influxdb3-skills@influxdata-influxdb3
```

### Codex

```sh
codex plugin marketplace add influxdata/influxdb3-skills
codex plugin add influxdb3-skills@influxdata-influxdb3
```

Start a new thread so Codex loads the skills.

### Other agents

The plugin is in [`plugins/influxdb3-skills/`](plugins/influxdb3-skills/).
Its `plugin.json` follows the [Agent Plugins](https://agent-plugins.org) format,
so clients that support Agent Plugins can install that folder as a plugin.

To install the skills into any agent that reads Agent Skills,
copy the directories under `plugins/influxdb3-skills/skills/` to the location where your agent reads skills.

If you need a self-hosted database, ask your agent to help install InfluxDB 3 Core or InfluxDB 3 Enterprise.
For a hosted database, follow the [InfluxDB 3 Cloud getting started guide](https://docs.influxdata.com/influxdb3/cloud/get-started/).

## Try it

In a project that uses InfluxDB 3, write code as usual.
The `influxdb` skill loads when your agent sees any of the following:

- an import of an official InfluxDB 3 client
- line protocol
- `INFLUXDB_*` environment variables, such as `INFLUXDB_HOST` and `INFLUXDB_TOKEN`
- admin commands and endpoints, such as `influxdb3 create token` or `/api/v3/configure/database`
- troubleshooting questions, such as "I'm getting a 401" or "writes succeed but the data isn't there"

To try it, start a new session and paste a prompt.
These prompts don't need a database:

- "I'm using InfluxDB 3. Help me design a schema for tracking temperature across 10,000 sensors."
- "Write a Python script that queries the last hour of data from InfluxDB 3."
- "I'm getting a 401 from InfluxDB 3. Walk me through diagnosing it."
- "What's the difference between InfluxDB 3 Core and InfluxDB 3 Enterprise for my client code?"
- "Write an InfluxDB 3 Processing Engine plugin that logs the row count whenever data hits my `sensors` table."

To run generated application code, use an existing InfluxDB 3 Core, InfluxDB 3 Enterprise, or InfluxDB 3 Cloud database.
For InfluxDB 3 Cloud setup and connection details, follow the [getting started guide](https://docs.influxdata.com/influxdb3/cloud/get-started/).
To try a self-hosted InfluxDB 3 Core instance, use these prompts:

1. "I don't have InfluxDB 3 yet. Help me get an InfluxDB 3 Core instance running."
2. "Write and run a Python script that connects to my InfluxDB 3 Core, creates a database, and writes 10 sample points."

## What the skills do

The plugin contains one skill. It identifies the product and loads task references on demand.
The skills don't require an MCP server.
If the InfluxDB Documentation MCP server is connected, the skills use it to look up the docs.
The server is hosted, so you don't run it or need an API key.
It asks only for an OAuth login, which it uses for rate limiting.
To connect your agent to it, see [the MCP server setup page](https://docs.influxdata.com/platform/mcp/server/).

Generated code covers Python, JavaScript and TypeScript, Go, Java, C#, and raw HTTP.

### Application and administration

- **Get InfluxDB 3 running:** installs InfluxDB 3 Core and InfluxDB 3 Enterprise with the official script, Docker, or DEB and RPM packages, creates the operator token, and checks the server with `/ping`.
  This helps if you don't have a server yet.
- **Connect and authenticate:** reads the host, token, and database from environment variables, never inlines a token, and checks that `.gitignore` covers `.env`.
- **Detect InfluxDB 3 Core or InfluxDB 3 Enterprise:** probes `/ping` and reads the `x-influxdb-build` and `x-influxdb-version` response headers.
  If the result is ambiguous, the agent asks you.
- **Identify other InfluxDB products:** reads the host name and the `/ping` version headers.
  A host that ends in `enterprise.influxdb.io` is InfluxDB 3 Cloud, not a self-hosted Enterprise server.
  If you say only "InfluxDB Cloud" and neither signal matches, the agent asks which product you mean.
  For a product the skill doesn't cover, the agent links to that product's docs instead of answering from memory.
- **Write data:** line protocol, batching, retriable and non-retriable errors, and which write endpoints accept partial writes.
- **Query data:** InfluxDB 3 SQL by default, InfluxQL when you ask for it, parameterized user input, pagination, and time-bucket queries.
- **Design schemas:** tags or fields, naming conventions, and stable column types.
- **Provision databases:** create, list, update the retention period, and delete, with the CLI or the HTTP API.
- **Manage tokens:** admin tokens and scoped resource tokens (`db:<name>:read,write`), listing with `system.tokens`, and safe rotation.
  Rotation creates the new token, swaps the secret, and then revokes the old token, never in another order.
- **Automate admin work:** complete lifecycle examples in Python and raw HTTP (`curl`).
- **Troubleshoot:** a symptom-keyed guide for auth failures, writes misrouted by silent database auto-creation, write and query failures, admin failures, and plugin runtime issues.
  If you paste a token, the agent doesn't repeat any part of it.
- **Run a diagnostic:** a Python script that produces a one-page health report.
  It checks `/ping`, detects the product, lists databases, and writes and queries a throwaway database.
  Run it when something seems wrong, before you paste an error into your agent.
- **Fix common mistakes:** four examples, each with broken code and its fix:
  - With the default settings, a write to a misspelled database name creates a new database.
    Queries against the intended database return no rows.
  - Application code writes with the admin token, which has full access to every database, instead of a token scoped to its database.
  - A script treats `system.tokens.permissions` as a list.
    The value is a string.
  - A health check sends `HEAD /ping` and gets a 404, because `/ping` accepts only `GET`.

### Processing Engine plugins

- **Develop plugins:** the `influxdb3_local` runtime API, `LineBuilder`, the cache, and the three entry points (`process_writes`, `process_scheduled_call`, and `process_request`).
  `table_batches` items are dicts, not class instances.
- **Install plugins:** `--upload`, `POST /api/v3/plugins/files` with a JSON body, and the `gh:` prefix for the official plugin repo.
- **Test plugins:** `influxdb3 test wal_plugin` and `influxdb3 test schedule_plugin` for offline runs before you create the trigger, and a live loop with `influxdb3 update trigger` and `system.processing_engine_logs`.
- **Manage plugin dependencies:** `influxdb3 install package` installs into the server's embedded virtual environment.
  The skill doesn't suggest `python -m venv` against the system Python.
- **Keep state across runs:** trigger-local and global cache namespaces with TTLs.
- **Diagnose plugin problems:** triggers that don't fire, uncaught exceptions, dependency `ImportError`s, and cache lifecycle issues.
  A broken-and-fixed example pair shows `table_batches` attribute access.
- **Keep plugins safe:** plugin files stay inside `--plugin-dir`.
  A key passed as a trigger argument is readable through the system tables, so the agent recommends a key for that plugin alone.

Both skills cover all three trigger types on single-node deployments.

## What the plugin runs, sends, and fetches

The plugin contains only instructions and reference pages.
It has no hooks, MCP servers, scripts, or executables, so it runs nothing on its own and collects no telemetry.
Installers copy only [`plugins/influxdb3-skills/`](plugins/influxdb3-skills/). The `examples/`, `scripts/`, and `evals/` folders are for developing the plugin, and your agent doesn't load them.

Your agent runs commands only when a task calls for them and your agent's permission settings allow it.
The skills direct it to these destinations:

- **Your InfluxDB 3 instance:** commands and generated code connect to the host in `INFLUXDB_HOST`.
  They send your token from an environment variable, such as `INFLUXDB_TOKEN`, along with the data you write and the queries you run.
- **InfluxData documentation:**
  - Pages on `docs.influxdata.com`, including the LLM-friendly `llms-full.txt` files.
  - The InfluxDB Documentation MCP server at `https://influxdb-docs.mcp.kapa.ai`, if you connect it.
    It receives your agent's documentation searches.
- **InfluxDB 3 installation,** when you ask to install a server:
  - The install script from `www.influxdata.com`. The script installs the latest release.
  - The `influxdb` Docker images from Docker Hub.
- **Client libraries,** when your agent sets up a project: InfluxDB 3 client packages and `dotenv` packages from PyPI, npm, Go modules, Maven Central, or NuGet.
- **Processing Engine plugins on InfluxDB 3 Core and InfluxDB 3 Enterprise:**
  - `influxdb3 install package` installs Python packages from PyPI into the server's environment.
  - A `gh:` plugin path makes the server fetch plugin code from [`influxdata/influxdb3_plugins`](https://github.com/influxdata/influxdb3_plugins) on GitHub, or from the repository set with `--plugin-repo`.
  - Plugin code runs inside the server without a sandbox.
    The skill tells your agent to verify package names and to read third-party plugin code before deploying it.

InfluxDB 3 Core and InfluxDB 3 Enterprise servers that you start also contact InfluxData on their own:

- **Usage telemetry:** by default, the server uploads operational metrics to InfluxData once per hour.
  The metrics include CPU and memory use, write and query counts, and instance information.
  They don't include your data or your queries.
  To opt out, start the server with `--disable-telemetry-upload`.
  For details, see [Telemetry](https://docs.influxdata.com/influxdb3/core/reference/telemetry/).
- **License activation:** on first start, InfluxDB 3 Enterprise sends the license email you provide to InfluxData.
  The skill asks you for the email before your agent starts the server.

## What the skills don't cover

For these topics, the skills point to the official docs instead of guessing:

- **Performance tuning:** slow queries, slow writes, cardinality remediation, and workload-specific batch-size tuning.
- **Migration from InfluxDB v1 or v2 to InfluxDB 3.**
- **App-pattern templates:** IoT pipelines, dashboards, alerts, and downsampling.
- **Air-gapped setup:** offline mirrors, custom plugin repos, and offline package installs.
- **InfluxDB Cloud Serverless, InfluxDB Cloud Dedicated, and InfluxDB Clustered:**
  these products have no `/api/v3` endpoints and use different tokens and databases.
- **InfluxDB Cloud (TSM), InfluxDB Cloud 1, InfluxDB OSS v1, and InfluxDB OSS v2.**

Before 0.7.3, the `influxdb3` skill also covered InfluxDB Cloud Serverless, InfluxDB Cloud Dedicated, and InfluxDB Clustered.
That guidance was thin and partly wrong.
0.7.3 removed it, to make the skill shorter and its answers for the products it covers more reliable.
The skill still names those products in its description, so it loads for them.
It then identifies the product from the host name or the `/ping` version headers and links to that product's docs.

## Check the tested versions

Each `SKILL.md` records under `metadata:` the date and InfluxDB 3 versions its docs were checked against,
and the date it was last live-verified (`live_verified`).
The `influxdb` skill also records the client library versions.
If those look stale, the skill might be drifting from the product.
Open an issue in this repository.

Release history is in [`CHANGELOG.md`](CHANGELOG.md).

## Contributing

1. Edit the relevant `SKILL.md` or reference page under `plugins/influxdb3-skills/skills/`.
   The plugin folder ships only Markdown, JSON, YAML, and the icon, with code inside fenced code blocks.
   Link the official docs instead of showing a command that downloads code and runs it.
   `scripts/check-plugin-folder.mjs` enforces this.
   Runnable examples live in [`examples/`](examples/), outside the plugin, and CI runs them.
   The skill's example pages are built from those files: edit the files, then run `node scripts/sync-example-pages.mjs --write`.
   Follow the evidence rules in [`docs/publishing.md`](docs/publishing.md).
2. Use full product names, never "Cloud" alone, and keep skill text agent-neutral.
3. Run the checks in [`TESTING.md`](TESTING.md) for your change.
   Adversarial eval cases must pass 100%.
4. Open a pull request.

### Develop locally

To install your working copy instead of the published version, clone the repo:

```bash
git clone https://github.com/influxdata/influxdb3-skills.git ~/Projects/influxdb3-skills
```

The published marketplace and your local one both use the name `influxdata-influxdb3`.
In Claude Code, remove the published marketplace first:

```text
/plugin uninstall influxdb3-skills@influxdata-influxdb3
/plugin marketplace remove influxdata-influxdb3
/plugin marketplace add ~/Projects/influxdb3-skills
/plugin install influxdb3-skills@influxdata-influxdb3
```

Claude Code reads a local marketplace from the directory's working tree,
so it uses whatever branch is checked out.
To test a branch, check it out or add its worktree directory as the marketplace.
After you edit files, start a new session to load the changes.

## License

MIT. See [`LICENSE`](LICENSE).
