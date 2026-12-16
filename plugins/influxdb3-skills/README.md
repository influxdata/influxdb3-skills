# InfluxDB 3 skills

Write, query, and manage your data in InfluxDB 3.
The `influxdb` skill helps your agent connect applications to InfluxDB 3 Core, Enterprise, or Cloud, write line protocol, and run SQL and InfluxQL queries.
It also covers schema design, databases, tokens, troubleshooting, and Processing Engine plugins on Core and Enterprise.

The plugin contains only instructions and reference pages.
It has no hooks, MCP servers, scripts, or executables, so it runs nothing on its own and collects no telemetry.
Your agent runs commands only when a task calls for them and your agent's permission settings allow it.

Install it in Claude Code:

```text
/plugin install influxdb3-skills --marketplace influxdata/influxdb3-skills
```

For other agents, what the skill's commands connect to, and how to contribute, see the [repository README](https://github.com/influxdata/influxdb3-skills#readme).
