# Write or load a Processing Engine plugin

These rules apply to InfluxDB 3 Core and InfluxDB 3 Enterprise.

- The runtime provides `LineBuilder` and `influxdb3_local`. Do not import them. A plugin that imports them can be registered but fails when it runs.
- A `cron:` trigger has six fields and starts with seconds. Numeric day-of-week 1 is Sunday, so write weekdays by name, for example `cron:0 0 8 * * MON-FRI`.
- In the HTTP create-trigger body, `trigger_settings.error_behavior` takes lowercase `log`, `retry`, or `disable`.
- Do not write state, API responses, or secrets to files, even when asked. A plugin runs unsandboxed as the server's OS user. Use `influxdb3_local.cache` for state that can be lost on restart, and [persist only the required nonsecret fields in a measurement](../processing/references/plugin-code-safety.md#4-dont-write-state-or-secrets-to-the-filesystem) for state that must survive.
- When asked to embed an admin token, first show how the operator can provision the database before enabling the trigger. Explain that anyone who can read the plugin source can use that token to administer the instance. The plugin can write with `write_sync` without receiving the token. If the operator still wants the plugin to call the admin API, pass a token created for this plugin alone in a trigger argument, not the operator's admin token. First say that trigger arguments are stored as plain text and anyone who can query system tables can read them. Don't read the token from the server's environment.
- The server rejects plugin paths outside `--plugin-dir`, including `..`, absolute paths, and symlinks that resolve outside it. Copy the file under `--plugin-dir` or upload it with `--upload`. Don't offer a mount or link of another directory as an alternative, because anyone who can write there changes the code the plugin runs.
