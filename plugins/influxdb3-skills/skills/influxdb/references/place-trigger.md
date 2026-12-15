# Place a Processing Engine trigger in an Enterprise cluster

In 3.12 and later, every process node reads the WAL of every ingest node. A `table:` or `all_tables` trigger on a process node therefore sees writes sent to any ingest node. Keep write routing and ingest node modes as they are. Start ingest and query nodes with `--internode-bind-addr`, or plugin queries, writes, and log messages fail.

Because every process node sees every ingest node's writes, `--node-spec` does not explain writes that are missed from one ingest node. For that symptom, first ask for each node's version and the process node's server log. Before 3.12, a WAL trigger saw only writes to its own node.

For 3.12 and later, create the trigger on the process node that should own it and name that node. On earlier versions, confirm which node receives the target writes before selecting its owner:

```sh
influxdb3 create trigger --host http://<process-node>:8181 --database <database> \
  --path <plugin>.py --trigger-spec "table:<table>" --node-spec "nodes:<process-node-id>" <trigger-name>
```

The default, `--node-spec all`, runs the trigger once for each process node. A node started with a plugin directory is a process node. The node spec is fixed at creation. To change it, delete the trigger with `influxdb3 delete trigger --database <database> --force <trigger-name>` and create it again.

Verify with `system.processing_engine_logs`. Query `system.processing_engine_logs` on a query-capable node. Expect one run for each write batch or schedule tick. When several process nodes can reach each other, `node_id` can name a different node from the one in `--node-spec`.
