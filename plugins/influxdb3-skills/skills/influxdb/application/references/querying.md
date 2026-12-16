# Querying InfluxDB 3

## SQL is the default

InfluxDB 3 supports SQL (Apache DataFusion under the hood) and InfluxQL. Use the language the developer asks for. When they don't say, generate SQL.

InfluxDB 3 doesn't run Flux. Migration from Flux is out of scope; link the migration docs in [`references/doc-urls.md`](doc-urls.md).

## Time idioms

```sql
-- Last hour
WHERE time >= now() - INTERVAL '1 hour'

-- Specific window
WHERE time BETWEEN '2026-04-29T00:00:00Z' AND '2026-04-29T01:00:00Z'

-- Bucketed aggregation
SELECT
  region,
  DATE_BIN(INTERVAL '5 minutes', time) AS bucket,
  AVG(temperature) AS avg_temp
FROM sensor
WHERE time >= now() - INTERVAL '1 hour'
GROUP BY region, bucket
ORDER BY bucket DESC, region
```

`DATE_BIN` is the v3 way to bucket on time. Don't reach for `time_bucket` (that's a TimescaleDB idiom — it'll fail).

> **`format=json` returns timestamps as ISO-8601 strings, not nanosecond ints.** Do time math in SQL, not on the client: `... date_part('epoch', MAX(time)) - date_part('epoch', MIN(time)) ...`. For a numeric epoch client-side, select `date_part('epoch', time)` explicitly.

## Parameterize user input — always

Never string-concatenate user input into a query — this is a **SQL injection** vector exactly as it would be in any other SQL-speaking database. Every official client supports a parameterized query API; use it. The HTTP API also supports a `params` object on `/api/v3/query_sql`.

| Language | Example reference |
|---|---|
| Python | [`references/clients/python.md` → "Parameterized SQL query"](clients/python.md#parameterized-sql-query) |
| JavaScript | [`references/clients/javascript.md` → "Parameterized SQL query"](clients/javascript.md#parameterized-sql-query) |
| Go | [`references/clients/go.md` → "Parameterized SQL query"](clients/go.md#parameterized-sql-query) |
| Java | [`references/clients/java.md` → "Parameterized SQL query"](clients/java.md#parameterized-sql-query) |
| C# | [`references/clients/csharp.md` → "Parameterized SQL query"](clients/csharp.md#parameterized-sql-query) |
| Raw HTTP | [`references/clients/http.md` → "Parameterizing user input"](clients/http.md#parameterizing-user-input) |

## Pagination

For a complete export, choose a fixed end time. Read half-open windows and advance to the next window only after consuming every row in the current one. With the JavaScript client, iterate the [query stream](clients/javascript.md#parameterized-sql-query) with `for await`. A row limit on each window can silently truncate dense intervals. Multiple series can share a timestamp, so a timestamp alone is insufficient to resume a partly read window.

```sql
SELECT * FROM sensor
WHERE time >= $start AND time < $end
ORDER BY time
```

For fixed-size pages over **unchanging data**, order by columns that uniquely identify a row. In this example `host` is the only tag and each `(time, host)` pair is unique. Include every necessary tie-breaker for the actual schema. Start at offset zero, increment by the number returned, and finish the window before advancing. Large offsets cost more, and inserts or deletes between page requests can move rows across page boundaries. If historical data can change during an export, define a cutoff and reconcile late arrivals separately.

```sql
SELECT * FROM sensor
WHERE time >= $start AND time < $end
ORDER BY time, host
LIMIT 1000 OFFSET 0
```

## Avoid unbounded `SELECT *`

For exploratory queries, select the needed columns and give a time range or a sample limit. State the range or limit in the answer. For a full export, [process bounded windows](#pagination) until the requested range is complete. For counts and aggregates, preserve the requested input range.

## InfluxQL

When the developer asks for InfluxQL, use the `/api/v3/query_influxql` endpoint or the client's InfluxQL mode.

## Query failures

Check the HTTP status before decoding a result as JSON.
A requested result format does not determine the error body's format.

| Response | What to do |
|---|---|
| SQL unknown table returns 400 with a plain-text planning error | Check the table and database; fix the query rather than retrying it. |
| Admin query against an unknown database returns 404 | Check the database name and provision it through the setup workflow if needed. |
| Scoped Enterprise query returns 403 with an empty body | A denied database and a nonexistent database get the same response. Check access and visible databases; don't infer existence from the response. |
| Query runs out of memory before the first row | Inspect the status and error text. Enterprise and Core 3.12.2+ can return 429. Earlier Core releases can return 500, and even recent Core releases can return 500 during deduplication. If a transient failure has no `Retry-After`, use bounded backoff with jitter. For persistent failures, use the product's tuning docs. See the [Core release notes](https://docs.influxdata.com/influxdb3/core/release-notes/). |
| Enterprise data query returns 405 on an ingest-only node | Use an endpoint that runs query mode. Retrying the same data query on the same node does not fix routing. |

For HTTP 500 with `No field named`, [inspect the table schema](troubleshooting.md#schema-mismatch-no-field-named-x) and correct the column name.
The [3.12.1 release notes](https://docs.influxdata.com/influxdb3/enterprise/release-notes/#v3121) describe returning the error status before any rows, but a stream can still end early after rows start, so detect incomplete responses.

The [3.12.0 notes](https://docs.influxdata.com/influxdb3/enterprise/release-notes/#v3120) also describe a finite query-concurrency limit.
Excess queries wait for a slot, so keep a finite client timeout instead of assuming every overload fails immediately. A client can't tell a slot wait from other delays, so don't name the cause of a wait.
Select system-table columns by name rather than parsing `SELECT *` positionally, because release changes can reorder columns.

## Where to fetch more

[`references/doc-urls.md` → "SQL reference"](doc-urls.md) or "InfluxQL reference".
