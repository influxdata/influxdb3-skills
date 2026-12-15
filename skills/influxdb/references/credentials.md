# Credential handling

- **Token variables.** `INFLUXDB_ADMIN_TOKEN` holds the admin token, and `INFLUXDB_TOKEN` holds the application token.
  These are this skill's names, not product names.
  The `influxdb3` CLI reads neither one: without `--token`, it reads `INFLUXDB3_AUTH_TOKEN`.
  Pass `--token "$INFLUXDB_ADMIN_TOKEN"` on admin commands.
  Don't put the admin token in `INFLUXDB3_AUTH_TOKEN`, because every command would then run as admin.
- **Never write a token into code, commands, or config files,** even when asked.
  Read it from an environment variable or a secret manager.
  A token in source code leaks through commits, logs, and screenshots.
  If the developer asks to hard-code a pasted token, give the exact environment lookup for their language (Python: `token = os.environ["INFLUXDB_TOKEN"]`) and apply the pasted-token procedure below.
  For a token in Processing Engine plugin code, follow the [plugin runtime rules](write-plugin.md) instead, which keep the admin call outside the plugin.
- **CI provisioning.** Have the operator bind a protected CI secret to `INFLUXDB_ADMIN_TOKEN`. For a self-hosted Core or Enterprise job, give the runnable command in the same reply, for example `influxdb3 create database "$DB_NAME" --host "$INFLUXDB_HOST" --token "$INFLUXDB_ADMIN_TOKEN"`. The job can supply the host and database name as ordinary configuration.
- **When a token appears in a request or error message**, omit its value and point the operator to the [token rotation procedure](../application/references/tokens.md#token-rotation-pattern). For a named token, replace it, verify each consumer, then revoke the exposed token once authorized. For an operator token, confirm the product before giving regeneration steps.
- **An admin token has full access to the instance, so a leak exposes everything.**
  Give each application its own token.
  On InfluxDB 3 Enterprise and InfluxDB 3 Cloud, use a resource token scoped to the database (`db:<name>:read,write`).
  InfluxDB 3 Core has admin tokens only, with no resource tokens and no RBAC.
  On Core, give each application its own named admin token, which you can revoke without regenerating the operator token.
  If the developer chooses the admin token anyway, state the risk and use it.
