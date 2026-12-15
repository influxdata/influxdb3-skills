# Create an Enterprise application read token

Confirm the database, desired lifetime, and access needed. Use the operator's admin credential on the intended host. Submit this JSON to `POST /api/v3/enterprise/configure/token`, substituting the database and a fresh token name. Set `expiry_secs` to the requested lifetime in seconds (30 minutes in this example).

```json
{"type":"resource","token_name":"<name>","expiry_secs":1800,"permissions":[{"resource_type":"db","resource_names":["<database>"],"actions":["read"]}]}
```

On HTTP 201, capture the one-time `token` field directly in the application's secret store. Use the new credential for a [known read](query-sql.md) on the intended database. When a second known database is available for verification, repeat the read there to check that access is denied. Report the checks performed. Testing expiry requires a read after the lifetime elapses.
