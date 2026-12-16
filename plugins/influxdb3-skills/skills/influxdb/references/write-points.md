# Write timestamped points to Enterprise

Confirm the target database, measurement, tags, fields, and timestamp unit. For Unix-second timestamps, send `POST /api/v3/write_lp?db=<URL-encoded database>&precision=second` with the application's write credential. For Unix milliseconds use `precision=millisecond` and keep the original integers. Report calendar times from [verified conversion or readback](query-sql.md). Send raw line protocol, one point per line, with a real newline between points. For example, `sensor,host=edge temperature=21.5 1700000000` writes a float field.

HTTP 204 confirms the server accepted the write. To verify storage, [query the same database](query-sql.md) with read access. Select the time, tags, and fields for the written points, order by time, and compare the returned rows with the requested timestamps and values.

If the connection closes before you receive a response, [check delivery before retrying](../application/references/writing.md#error-handling). A server-assigned timestamp can change on replay.

## Recover a rejected batch

Check the original request's `accept_partial` setting before choosing the retry. With `accept_partial=false`, a malformed line rejects the whole batch. First [query the submitted points](query-sql.md) on the original target. If none landed, correct the malformed lines and resend the entire batch with the same database, timestamps, precision, and `accept_partial=false`. Read back all intended points after the retry. If the first query finds matching points, reconcile them with the operator before retrying.

With partial acceptance enabled (the default for `/api/v3/write_lp`), HTTP 400 can accompany stored points. If the response includes rejected entries in `data`, match their one-based `line_number` values to the original batch. Use the [SQL readback](query-sql.md) to check which points landed before retrying. Correct only the rejected lines, retaining their intended tags and timestamps, and send them to the same database with the original precision. After the retry, read back the affected points. For each point, report the timestamp and field values from the returned row so the operator can verify the repair.

## Rewritten points

On InfluxDB 3 Core and Enterprise, lines with the same table, tags, and timestamp are one point. When they set the same field to different values, InfluxDB does not guarantee which value is kept. To record a change or a correction, write a new timestamp.
