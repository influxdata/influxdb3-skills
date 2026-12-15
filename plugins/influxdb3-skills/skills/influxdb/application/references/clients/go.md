# Go Client (`influxdb3-go`)

## Install

```bash
go get github.com/InfluxCommunity/influxdb3-go/v2/influxdb3
go get github.com/joho/godotenv
```

## Construct the client

```go
import (
    "os"
    "github.com/InfluxCommunity/influxdb3-go/v2/influxdb3"
    "github.com/joho/godotenv"
)

_ = godotenv.Load()
client, err := influxdb3.New(influxdb3.ClientConfig{
    Host:     os.Getenv("INFLUXDB_HOST"),
    Token:    os.Getenv("INFLUXDB_TOKEN"),
    Database: os.Getenv("INFLUXDB_DATABASE"),
})
```

## Write a batch

Import `time` for this example, which generates one reading per second. In an application, use each reading's recorded event time.

```go
firstReading := time.Now().Add(-1000 * time.Second)
points := make([]*influxdb3.Point, 0, 1000)
for i := 0; i < 1000; i++ {
    points = append(points,
        influxdb3.NewPointWithMeasurement("sensor").
            SetTimestamp(firstReading.Add(time.Duration(i) * time.Second)).
            SetTag("host", "server01").
            SetTag("region", "us-west").
            SetField("temperature", 72.4).
            SetField("humidity", 45.1),
    )
}
if err := client.WritePoints(ctx, points); err != nil { /* handle */ }
```

To write through `/api/v3/write_lp` (partial writes, `NoSync`), set the `UseV2Api` write option to `false`.

## Parameterized SQL query

```go
iter, err := client.QueryWithParameters(ctx,
    "SELECT * FROM sensor WHERE host = $host LIMIT 10",
    influxdb3.QueryParameters{"host": userSuppliedHost},
)
```

## Error handling

For HTTP write failures in v2.17.0, declare `var serverErr *influxdb3.ServerError`. If `errors.As(err, &serverErr)` succeeds, use `serverErr.StatusCode` to apply the retry rules in [`references/writing.md` → "Error handling"](../writing.md#error-handling).

## Where to fetch more

[`references/doc-urls.md` → "Go"](../doc-urls.md).
