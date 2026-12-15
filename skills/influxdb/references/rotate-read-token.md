# Rotate an Enterprise application token

Identify the old token by name, confirm its exact permissions and intended replacement lifetime, and identify every consumer. If the scope is unknown, ask the operator to look up the old name and permissions in `system.tokens` with the admin credential. Establish a successful probe for every action being rotated. For read/write access, have each consumer write a distinct point and read that same point back.

Use a distinct name to [create the replacement](create-read-token.md) with matching access. In the creation payload, encode each action separately: `db:<database>:read,write` maps to one database permission with `"resource_names":["<database>"],"actions":["read","write"]`. A read-only scope retains only `read`. Keep the old credential available while testing the replacement.

Switch each consumer's secret and repeat its action probes through that consumer with the replacement. If any consumer still uses the old credential or its switch is unconfirmed, leave both credentials active and report which check remains.

After every consumer's action probes succeed with the replacement and revocation is authorized, use the admin credential to send `DELETE /api/v3/configure/token?token_name=<old-name>` with the old name URL-encoded. Repeat the probes using the old credential. Enterprise 3.12.3 returned HTTP 401 after deletion. A 403 establishes only that this read was forbidden; investigate before confirming revocation from that probe. Then repeat the action probes through each consumer to verify continued access with the replacement. Report availability at the observed checkpoints and the configured lifetime. Continuous availability and expiry enforcement require separate observations.
