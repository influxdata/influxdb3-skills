# Java Client (`influxdb3-java`)

## Maven dependency

```xml
<dependency>
  <groupId>com.influxdb</groupId>
  <artifactId>influxdb3-java</artifactId>
  <version>1.11.1</version>
</dependency>
<dependency>
  <groupId>io.github.cdimascio</groupId>
  <artifactId>dotenv-java</artifactId>
  <version>3.0.0</version>
</dependency>
```

> Use the current release; see [`references/doc-urls.md` → "Java"](../doc-urls.md).

## JVM flags

Queries use Apache Arrow Flight. Choose JVM options for the JDK and client version in use. With influxdb3-java 1.11.1:

- On JDK 17.0.7, a parameterized query returned a row with the default JVM options. If Arrow reports that it cannot access `java.nio`, pass `--add-opens=java.base/java.nio=ALL-UNNAMED`.
- On JDK 27.0.1, a first query can fail with a `PooledDirectByteBuf` to `PooledUnsafeDirectByteBuf` cast error. Passing `--sun-misc-unsafe-memory-access=allow` allowed the query to return its row. JDK 17 rejects this option at startup.

With `mvn exec:java`, the code runs in Maven's JVM, so pass the options in `MAVEN_OPTS`.

## Construct the client

The client, its API, and the `/api/v3` endpoints are the same for InfluxDB 3 Core and InfluxDB 3 Enterprise.
Only the token differs: Enterprise can use a scoped resource token, and Core uses a named admin token.

```java
import com.influxdb.v3.client.InfluxDBClient;
import io.github.cdimascio.dotenv.Dotenv;

Dotenv dotenv = Dotenv.configure().ignoreIfMissing().load();
InfluxDBClient client = InfluxDBClient.getInstance(
    dotenv.get("INFLUXDB_HOST"),
    dotenv.get("INFLUXDB_TOKEN").toCharArray(),
    dotenv.get("INFLUXDB_DATABASE")
);
```

## Write a batch

This example generates one reading per second. In an application, use each reading's recorded event time.

```java
import com.influxdb.v3.client.Point;

java.time.Instant firstReading = java.time.Instant.now().minusSeconds(1000);
List<Point> points = new ArrayList<>();
for (int i = 0; i < 1000; i++) {
    points.add(Point.measurement("sensor")
        .setTimestamp(firstReading.plusSeconds(i))
        .setTag("host", "server01")
        .setTag("region", "us-west")
        .setFloatField("temperature", 72.4)
        .setFloatField("humidity", 45.1));
}
client.writePoints(points);
```

To write through `/api/v3/write_lp` (partial writes, `noSync`), set the `useV2Api` write option to `false`.

## Parameterized SQL query

```java
try (Stream<Object[]> rows = client.query(
        "SELECT * FROM sensor WHERE host = $host LIMIT 10",
        Map.of("host", userSuppliedHost))) {
    rows.forEach(r -> System.out.println(Arrays.toString(r)));
}
```

## Where to fetch more

[`references/doc-urls.md` → "Java"](../doc-urls.md).
