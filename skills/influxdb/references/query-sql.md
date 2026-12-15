# Query an Enterprise database

When filtering by Unix seconds, keep the original integer in SQL, for example `time = to_timestamp_seconds(1700000000)`. For Unix milliseconds, use `to_timestamp_millis` with the original integer. Apply the matching function to each bound. Quote UTC timestamps from the returned rows. If UTC is needed before readback, use a verified conversion from the input unit, or ask the operator to run it.

Read the HTTP status before interpreting rows. On 200, report the returned values for that database. An empty array means the query succeeded and matched zero rows. Report 403 as an authorization denial and 401 as an authentication failure. Neither response establishes what rows the database contains.
