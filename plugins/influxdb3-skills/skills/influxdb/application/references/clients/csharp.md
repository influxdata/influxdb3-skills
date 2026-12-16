# C# Client (`InfluxDB3.Client`)

## Install

```bash
dotnet add package InfluxDB3.Client
dotnet add package DotNetEnv
```

## Construct the client

```csharp
using InfluxDB3.Client;
using DotNetEnv;

Env.NoClobber().Load();
using var client = new InfluxDBClient(
    host: Environment.GetEnvironmentVariable("INFLUXDB_HOST")!,
    token: Environment.GetEnvironmentVariable("INFLUXDB_TOKEN")!,
    database: Environment.GetEnvironmentVariable("INFLUXDB_DATABASE")!
);
```

## Write a batch

This example generates one reading per second. In an application, use each reading's recorded event time.

```csharp
using InfluxDB3.Client.Write;

var firstReading = DateTime.UtcNow.AddSeconds(-1000);
var points = Enumerable.Range(0, 1000).Select(i =>
    PointData.Measurement("sensor")
        .SetTimestamp(firstReading.AddSeconds(i))
        .SetTag("host", "server01")
        .SetTag("region", "us-west")
        .SetField("temperature", 72.4)
        .SetField("humidity", 45.1)
).ToList();
await client.WritePointsAsync(points);
```

## Batch-write error handling

For bulk writes, build fixed-size `List<PointData>` batches and send each batch with `WritePointsAsync`.
On HTTP 429, retry the same batch with bounded backoff and jitter. Other errors propagate to the caller. If a 5xx or a lost connection leaves delivery uncertain, check the original database for the events before replaying them.

```csharp
for (int attempt = 0; ; attempt++)
{
    try
    {
        await client.WritePointsAsync(points);
        break;
    }
    catch (InfluxDBApiException ex) when ((int)ex.StatusCode == 429 && attempt < 2)
    {
        var delay = TimeSpan.FromSeconds(Random.Shared.NextDouble() * (1 << attempt));
        await Task.Delay(delay);
    }
}
```

The C# client doesn't expose the Python client's automatic `batch_size` or `flush_interval` settings.

See [`references/writing.md` → "Error handling"](../writing.md#error-handling) for the status-code meanings.

To write through `/api/v3/write_lp` (partial writes, `NoSync`), set the `UseV2Api` write option to `false`.

## Parameterized SQL query

```csharp
var rows = client.Query(
    "SELECT * FROM sensor WHERE host = $host LIMIT 10",
    namedParameters: new Dictionary<string, object> { ["host"] = userSuppliedHost }
);
await foreach (var row in rows) {
    Console.WriteLine(string.Join(", ", row));
}
```

## Where to fetch more

[`references/doc-urls.md` → "C#"](../doc-urls.md).
