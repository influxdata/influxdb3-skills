# Verify an Enterprise application connection

Confirm the intended host, database, and application credential. A successful `GET /ping` establishes host connectivity. A database-scoped credential can receive 403 on `/ping` and still have access on its assigned database. To check database read access with a read/write application credential, [run a SQL query](query-sql.md) such as `SELECT 1 AS probe` on the named database. This works before any application tables exist.

If the database check returns 401 or 403, pause the write. Ask the operator to confirm the target and the credential's scope. After a correction, repeat the database check on the confirmed target with the application credential. A successful read establishes read access. If the user requested a smoke write, [write the point](write-points.md) on that same target and read it back to verify storage.
