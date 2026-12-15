# JavaScript / TypeScript Client (`@influxdata/influxdb3-client`)

## Install

```bash
npm install @influxdata/influxdb3-client dotenv
```

## Construct the client

```javascript
import 'dotenv/config';
import { InfluxDBClient, Point } from '@influxdata/influxdb3-client';

const client = new InfluxDBClient({
  host: process.env.INFLUXDB_HOST,
  token: process.env.INFLUXDB_TOKEN,
  database: process.env.INFLUXDB_DATABASE,
});
```

## Write a batch

This example generates one reading per second. In an application, use each reading's recorded event time.

```javascript
const firstReadingMs = Date.now() - 1000 * 1000;
const points = Array.from({ length: 1000 }, (_, i) =>
  Point.measurement('sensor')
    .setTimestamp(new Date(firstReadingMs + i * 1000))
    .setTag('host', 'server01')
    .setTag('region', 'us-west')
    .setFloatField('temperature', 72.4)
    .setFloatField('humidity', 45.1)
);
await client.write(points);
```

To write through `/api/v3/write_lp` (partial writes, `noSync`), set `useV2Api: false` in `writeOptions`.

## Parameterized SQL query

```javascript
const rows = client.query(
  'SELECT * FROM sensor WHERE host = $host LIMIT 10',
  process.env.INFLUXDB_DATABASE,
  { type: 'sql', params: { host: userSuppliedHost } }
);
for await (const row of rows) {
  console.log(row);
}
```

## Error handling

Catch the error and read `error.statusCode`, then retry or surface it by the status rules in [`references/writing.md` → "Error handling"](../writing.md#error-handling).

## Where to fetch more

[`references/doc-urls.md` → "JavaScript / TypeScript"](../doc-urls.md).
