# kysely-oracledb

[Kysely](https://github.com/koskimas/kysely) Dialect and Type Generator for [Oracle DB](https://github.com/oracle/node-oracledb).

## Installation

```bash
npm install kysely oracle-db kysely-oracledb
```

## Dialect Usage

Create a dialect with a connection pool, then pass it to the Kysely instance:

```typescript
import type { DB } from "./types.js";
import oracledb from "oracledb";
import { Kysely, type Generated } from "kysely";
import { OracleDialect } from "kysely-oracledb";

const pool = await oracledb.createPool({
    user: "username",
    password: "password",
    connectionString: "localhost:1521/FREEPDB1",
});

const dialect = new OracleDialect({
    pool,
});

const db = new kysely<DB>({ dialect });
```

You can now use Kysely to query your database:

```typescript
import { db } from "./database.js";

const items = await db
    .from("ITEMS")
    .select("ID", "NAME")
    .where("AMOUNT", ">", 10)
    .execute();

console.log(items);
```

Read the [type generation](#type-generation) section for information on generating types.

## Dialect Configuration

### `log`

Enables logging, in the same way as Kysely's `log` option. The levels are:

- `query`: a query completes
- `error`: a query, commit, rollback or connection close fails
- `connection`: a connection is acquired or released
- `transaction`: a transaction begins, commits or rolls back, or a savepoint is created or rolled back to

```typescript
// Log the given levels to the console
log: ["query", "error"],

// Send every level to your own function
log: (event) => logger.debug(event),

// Send the given levels to your own function
log: { levels: ["query", "error"], logger: (event) => logger.info(formatLogEvent(event)) },
```

`formatLogEvent` returns the message the console logger would print. Query events hold the SQL and its parameters separately, so parameter values aren't written into the logs.

Kysely's own `log` option also logs queries and errors, so turning on `query` or `error` in both places logs each query twice.

### `executeOptions`

Global execute options to pass to every Kysely query.

For example, to commit transactions without needing to wrap each query in a `db.transaction()`, you can pass the `autoCommit` option to the dialect:

```typescript
import oracledb from "oracledb";
import { OracleDialect } from "kysely-oracledb";

const pool = await oracledb.createPool({
    user: "username",
    password: "password",
    connectionString: "localhost:1521/FREEPDB1",
});

const dialect = new OracleDialect({
    pool,
    executeOptions: {
        autoCommit: true,
    },
});
```

### `compilerOptions`

Kysely compiler options. Currently the only option available is `useNonQuotedIdentifiers` which controls how the compiled SQL represents the names of objects. Queries use quoted identifiers by default.

Kysely's `Migrator` doesn't support `useNonQuotedIdentifiers`, see [Migrations](#migrations).

### `introspectorOptions`

Kysely allows you to extract table, view, and schema metadata using the `Introspector` class. The Oracle dialect accepts additional introspection options to filter this metadata.

## Migrations

Kysely's `Migrator` works with the Oracle dialect:

```typescript
import { FileMigrationProvider, Migrator } from "kysely/migration";

const migrator = new Migrator({
    db,
    provider: new FileMigrationProvider({ fs, path, migrationFolder }),
});

const { error, results } = await migrator.migrateToLatest();
```

The migrator takes a lock so that concurrent runs don't apply the same migration twice. The lock uses `DBMS_LOCK`, so the user running migrations needs to be granted access:

```sql
grant execute on sys.dbms_lock to <user>;
```

The lock is held by the database session, so it is released if the process dies. It's scoped to the schema and the migration lock table, so migrations in separate schemas don't wait for each other. Oracle 12.2 or later is required.

Things to be aware of:

- The migrator needs quoted identifiers, the default, because it compares the names of its tables and columns with the names Oracle stores. If your app uses `useNonQuotedIdentifiers` or a plugin that renames identifiers, such as `CamelCasePlugin` with `upperCase`, give the migrator its own Kysely instance without them.
- Oracle commits on every DDL statement, so migrations don't run in a transaction. If a migration fails part way, the statements before the failure stay applied.
- The migrator commits when it finishes, whether or not a migration failed, so migrations are saved even without the `autoCommit` execute option. As with `autoCommit`, a failed migration keeps the changes it made before the error.
- The migrator looks for its tables in the session's current schema. To keep them in another schema, set `migrationTableSchema` to the uppercase user name and include it in `introspectorOptions.schemas`.

## Extending Kysely

Kysely doesn't support Oracle specific syntax. In these scenarios, you can extend Kysely using the sql template tag.

For example, to round a number column:

```typescript
import { db } from "./database.js";
import type { Expression } from "kysely";

const round = (number: Expression<number>, decimals: number) =>
    sql<number>`round(${number},${decimals})`;

const items = await db
    .from("ITEMS")
    .select("ID", round("AMOUNT", 1).as("AMOUNT"))
    .execute();
```

Bind objects in the `sql` template tag are passed to node-oracledb unchanged, so you can use [out binds](https://node-oracledb.readthedocs.io/en/latest/user_guide/bind.html#out-and-in-out-bind-parameters), e.g. to call a procedure. The values are returned in `outBinds`, in bind order:

```typescript
const result = (await sql`
    begin
        GET_ITEM_COUNT(${"A"}, ${{ dir: oracledb.BIND_OUT, type: oracledb.NUMBER }});
    end;
`.execute(db)) as OracleQueryResult<unknown, [number]>;

const count = result.outBinds?.[0];
```

To return values from an insert, update or delete, use [`withReturning`](#withreturning) instead.

Read the [official documentation](https://kysely.dev/docs/recipes/extending-kysely) for more information on extending Kysely.

## Type Generation

To get the most out of Kysely, you need to define types for your database schema. You can define these manually or you can generate them using the `generate` function.

```typescript
import oracledb from "oracledb";
import { generate } from "kysely-oracledb";

const pool = await oracledb.createPool({
    user: "username",
    password: "password",
    connectionString: "localhost:1521/FREEPDB1",
});

await generate({
    pool,
    introspectorOptions: {
        type: "tables",
        tables: ["ITEMS"],
    },
});
```

This will generate a types file with the following structure:

```typescript
// This file was generated automatically. Please don't edit it manually!
// kysely-oracledb:8214f7e2928d5c6f

import type { Generated, Insertable, Selectable, Updateable } from "kysely";

interface ItemsTable {
    ID: Generated<number>;
    NAME: string;
    AMOUNT: number;
}

export type Items = Selectable<ItemsTable>;
export type NewItems = Insertable<ItemsTable>;
export type ItemsUpdate = Updateable<ItemsTable>;

export interface DB {
    ITEMS: ItemsTable;
}
```

### Type Mapping

| Oracle type                                                                                     | TypeScript                                                |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `VARCHAR2`, `NVARCHAR2`, `CHAR`, `NCHAR`, `LONG`, `ROWID`, `UROWID`, `XMLTYPE`, `ClOB`, `NCLOB` | `string`                                                  |
| `NUMBER`, `FLOAT`, `BINARY_FLOAT`, `BINARY_DOUBLE`                                              | `number`                                                  |
| `BOOLEAN`                                                                                       | `boolean`                                                 |
| `DATE`, `TIMESTAMP`, `TIMESTAMP WITH TIME ZONE`, `TIMESTAMP WITH LOCAL TIME ZONE`               | `Date`                                                    |
| `RAW`, `LONG RAW`, `BLOB`                                                                       | `Buffer`                                                  |
| `VECTOR`                                                                                        | `Float32Array \| Float64Array \| Int8Array \| Uint8Array` |
| `INTERVAL YEAR TO MONTH`                                                                        | `IntervalYM`                                              |
| `INTERVAL DAY TO SECOND`                                                                        | `IntervalDS`                                              |
| `JSON`, `BFILE`                                                                                 | `unknown`                                                 |

By default node-oracledb returns LOB columns as `Lob` streams. To receive the types above, configure the driver:

```typescript
oracledb.fetchAsString = [oracledb.CLOB, oracledb.NCLOB];
oracledb.fetchAsBuffer = [oracledb.BLOB];
```

### Change Detection

The generated types file contains a unique fingerprint `kysely-oracledb:<fingerprint>`. Subsequent type generation runs compare fingerprints to determine if there are any changes.

> Manual file edits are not detected when comparing changes, therefore the types should not be modified once generated.

The `changed` flag to indicates if there are any changes to the types. Metadata is always updated regardless of whether the types file is updated or not, and the `metadataChanged` flag indicates if there are any changes to the metadata.

### CLI

The generator can also be run from the command line without writing a script:

```sh
npx kysely-oracledb generate --user username --connect-string localhost:1521/FREEPDB1 --type tables
```

Connection options can be passed as flags or environment variables. Flags take priority over environment variables.

Use `--env-file` to load the environment variables from a file. Variables already set in the environment take priority over the file.

```json
{
    "scripts": {
        "db:types": "kysely-oracledb generate --env-file .env -o src/db/types.ts"
    }
}
```

| Flag                                     | Environment variable    | Description                                                                  |
| ---------------------------------------- | ----------------------- | ---------------------------------------------------------------------------- |
| `--user`                                 | `ORACLE_USER`           | Database user.                                                               |
| `--password`                             | `ORACLE_PASSWORD`       | Database password.                                                           |
| `--connect-string`                       | `ORACLE_CONNECT_STRING` | Connect string, e.g. `localhost:1521/FREEPDB1`.                              |
| `--env-file`                             |                         | Load environment variables from a file.                                      |
| `--thick`                                |                         | Enable node-oracledb [thick mode][thick-mode].                               |
| `--lib-dir`                              |                         | Oracle Client library directory. Implies `--thick`.                          |
| `--type`                                 |                         | Filter by object type, `tables` or `views`.                                  |
| `--schemas`                              |                         | Filter by schema name. Comma-separated or repeated.                          |
| `--tables`                               |                         | Filter by table or view name. Comma-separated or repeated.                   |
| `-o`, `--out`                            |                         | Types file path. Default: `types.ts`.                                        |
| `--metadata`                             |                         | Output the table metadata.                                                   |
| `--metadata-out`                         |                         | Metadata file path. Default: `tables.json`. Implies `--metadata`.            |
| `--camel-case`                           |                         | Use camelCase for generated types.                                           |
| `--underscore-before-digits`             |                         | `CamelCasePlugin` option used to detect [unsafe columns](#camelcaseoptions). |
| `--underscore-between-uppercase-letters` |                         | `CamelCasePlugin` option used to detect [unsafe columns](#camelcaseoptions). |
| `--check`                                |                         | Check if the generated files are out of date without writing them.           |
| `--quiet`                                |                         | Only output warnings and errors.                                             |

[thick-mode]: https://node-oracledb.readthedocs.io/en/latest/user_guide/initialization.html#enabling-node-oracledb-thick-mode

Use `--check` in CI to verify that the committed types match the database. The CLI exits with code `1` if the files are out of date, or code `2` for any other error.

```sh
npx kysely-oracledb generate --env-file .env -o src/db/types.ts --check
```

## Generator Configuration

The generator can be configured with the same options as the dialect, plus the following additional options:

### `camelCase`

Convert database table names and column names to camel case.

Default: `false`.

### `camelCaseOptions`

The same options used for the `CamelCasePlugin`. These options are used to detect columns whose camelized name can't be converted back safely.

For example, `ISO_2CHAR_CODE` is camelized to `iso2charCode`, but converts back to `ISO2CHAR_CODE` when `underscoreBeforeDigits` is disabled. If your schema also contains table columns with trailing digits then this creates a scenario where some columns can't be safely converted.

```typescript
await generate({
    pool,
    camelCase: true,
    camelCaseOptions: { underscoreBeforeDigits: false },
});

// Output: Unsafe columns detected with the current camelCase options: ISO_2CHAR_CODE (iso2charCode)
```

See [`CamelCaseOverridesPlugin`](#camelcaseoverridesplugin) for handling unsafe columns at runtime.

### `metadata`

Output the table metadata to a file.

Default: `false`.

### `filePath`

File path to write the types to. Can be an absolute path, or relative to the current working directory. missing directories are created.

```typescript
await generate({ pool, filePath: "./src/db/types.ts" });
```

Default: `types.ts`.

### `metadataFilePath`

File path to write the metadata to. Can be an absolute path, or relative to the current working directory. missing directories are created.

```typescript
await generate({
    pool,
    metadata: true,
    metadataFilePath: "./src/metadata/tables.json",
});
```

Default: `tables.json`.

### `logger`

Logger for generator messages, such as the result summary and unsafe column warnings. It needs `info` and `warn` methods, so the console and most logging libraries work as is.

```typescript
await generate({ pool, logger: { info: () => {}, warn: console.warn } });
```

Default: `console`.

### `write`

Write the generated files. When disabled, files are only compared and the `changed` and `metadataChanged` flags indicate if they are out of date.

```typescript
const { changed } = await generate({ pool, write: false });
```

Default: `true`.

## Plugins

### `WithExecuteOptions`

This plugin allows you to modify the `executeOptions` for a specific query. This takes priority over global execute options set in the dialect.

```typescript
import { withExecuteOptions } from "kysely-oracledb";

await db
    .insertInto("ITEMS")
    .values({ NAME: "New item", amount: 9.99 })
    .withPlugin(withExecuteOptions({ autoCommit: true }))
    .execute();
```

### `WithReturning`

Oracle returns values from an insert, update or delete with `returning ... into` out binds, and each out bind needs a type. `withReturning` sets the type of each column passed to `returning`, and the rows are returned as normal. Pass it to `$call` after `returning`.

```typescript
import oracledb from "oracledb";
import { withReturning } from "kysely-oracledb";

const item = await db
    .insertInto("ITEMS")
    .values({ NAME: "New item" })
    .returning(["ID", "NAME", "CREATED_AT"])
    .$call(
        withReturning({
            ID: oracledb.NUMBER,
            NAME: { type: oracledb.STRING, maxSize: 255 },
            CREATED_AT: oracledb.DATE,
        }),
    )
    .executeTakeFirstOrThrow();

// insert into "ITEMS" ("NAME") values (:1) returning "ID", "NAME", "CREATED_AT" into :2, :3, :4
```

- The keys are the keys of the returned row, including aliases. Every returned column needs a type, and missing or extra keys are type errors.
- With `CamelCasePlugin`, use the camelCase keys, e.g. `createdAt` for `CREATED_AT`.
- Expressions need an alias, e.g. ``sql<string>`lower(NAME)`.as("lowerName")``.
- Strings bound as `oracledb.STRING` are limited to 4000 bytes. Bind larger values as `oracledb.CLOB` or `oracledb.BLOB`. These are returned as a string or `Buffer` when `oracledb.fetchAsString` or `oracledb.fetchAsBuffer` include their type, the same as a query. Otherwise they're returned as a `Lob`.
- An update or delete returns a row for every affected row.
- Oracle doesn't support `returning` with `returningAll()`, multi-row inserts, `insert ... select` or `merge`. These throw an error.

### `CamelCaseOverridesPlugin`

An extension to the `CamelCasePlugin` that accepts overrides for columns who's camelized name can't be converted back safely.

```typescript
import { CamelCaseOverridesPlugin } from "kysely-oracledb";

const db = new Kysely<DB>({
    dialect: new OracleDialect({ pool }),
    plugins: [
        new CamelCaseOverridesPlugin(
            { iso2charCode: "ISO_2CHAR_CODE" },
            { upperCase: true },
        ),
    ],
});
```

Each override maps the affected camelized property name to its real column (or table) name.

## Contributing

Contributions are welcome! Please open an issue or a pull request on GitHub.
