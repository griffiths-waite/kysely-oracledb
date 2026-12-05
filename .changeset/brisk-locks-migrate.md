---
"kysely-oracledb": minor
---

Added support for Kysely's `Migrator`:

- The migration lock uses a session-level `DBMS_LOCK` lock, so the user running migrations needs `grant execute on sys.dbms_lock`.
- The migrator commits when it finishes, so migrations are saved without `autoCommit`.
- The migrator needs quoted identifiers. With `useNonQuotedIdentifiers`, it fails with an error.
- When the migrator looks for its tables, the introspector only searches the current schema unless `introspectorOptions.schemas` is set, and ignores the `tables` and `type` filters.
- The introspector also leaves out `KYSELY_MIGRATION` and `KYSELY_MIGRATION_LOCK`, so the type generator skips them.
