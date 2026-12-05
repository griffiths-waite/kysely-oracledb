---
"kysely-oracledb": minor
---

`createTable(...).ifNotExists()` now compiles to a PL/SQL block that ignores `ORA-00955` instead of Oracle 23ai's `if not exists`, so it works on earlier versions.
