import { Kysely, sql } from "kysely";
import { Migration, MigrationProvider, Migrator, MigratorProps, NO_MIGRATIONS } from "kysely/migration";
import oracledb from "oracledb";
import { describe, expect, it, TestContext } from "vitest";
import { OracleDialect, OracleDialectConfig } from "../../dialect/dialect";

const createProvider = (migrations: Record<string, Migration>): MigrationProvider => ({
    getMigrations: async () => migrations,
});

const migrations: Record<string, Migration> = {
    "001_create_users": {
        up: async (db) => {
            await db.schema
                .createTable("users")
                .addColumn("id", "integer", (col) => col.primaryKey())
                .addColumn("name", "varchar(255)", (col) => col.notNull())
                .execute();
        },
        down: async (db) => {
            await db.schema.dropTable("users").execute();
        },
    },
    "002_add_email": {
        up: async (db) => {
            await db.schema.alterTable("users").addColumn("email", "varchar(255)").execute();
        },
        down: async (db) => {
            await db.schema.alterTable("users").dropColumn("email").execute();
        },
    },
    "003_seed_users": {
        up: async (db) => {
            await db.insertInto("users").values({ id: 1, name: "User" }).execute();
        },
        down: async (db) => {
            await db.deleteFrom("users").execute();
        },
    },
};

const createDb = (context: TestContext, autoCommit = true, config: Partial<OracleDialectConfig> = {}) =>
    new Kysely<any>({
        dialect: new OracleDialect({
            pool: context.getPool(),
            executeOptions: autoCommit ? { autoCommit: true } : undefined,
            ...config,
        }),
    });

const createMigrator = (db: Kysely<any>, props: Partial<MigratorProps> = {}) =>
    new Migrator({ db, provider: createProvider(migrations), ...props });

const withSys = async <T>(callback: (connection: oracledb.Connection) => Promise<T>) => {
    const connection = await oracledb.getConnection({
        user: "sys",
        password: "oracle",
        connectionString: "localhost:1521/FREEPDB1",
        privilege: oracledb.SYSDBA,
    });
    try {
        return await callback(connection);
    } finally {
        await connection.close();
    }
};

describe("migrations", () => {
    it("should migrate to latest and do nothing on a re-run", async (context) => {
        const db = createDb(context);

        const first = await createMigrator(db).migrateToLatest();

        expect(first.error).toBeUndefined();
        expect(first.results?.map((result) => [result.migrationName, result.status])).toEqual([
            ["001_create_users", "Success"],
            ["002_add_email", "Success"],
            ["003_seed_users", "Success"],
        ]);

        const second = await createMigrator(db).migrateToLatest();

        expect(second.error).toBeUndefined();
        expect(second.results).toEqual([]);

        const executed = await createMigrator(db).getMigrations();

        expect(executed.every((migration) => migration.executedAt instanceof Date)).toBe(true);

        const users = await db.selectFrom("users").select(["id", "name", "email"]).execute();

        expect(users).toEqual([{ id: 1, name: "User", email: null }]);
    });

    it("should leave the migration tables out of introspection", async (context) => {
        const db = createDb(context, true, { introspectorOptions: { schemas: [context.testId] } });

        await createMigrator(db).migrateToLatest();

        const names = (await db.introspection.getTables()).map((table) => table.name);

        expect(names).not.toContain("kysely_migration");
        expect(names).not.toContain("kysely_migration_lock");
        expect(names).toContain("users");
    });

    it("should leave uppercase migration tables out of introspection", async (context) => {
        const db = createDb(context, true, { introspectorOptions: { schemas: [context.testId] } });

        await createMigrator(db, {
            migrationTableName: "KYSELY_MIGRATION",
            migrationLockTableName: "KYSELY_MIGRATION_LOCK",
        }).migrateToLatest();

        const names = (await db.introspection.getTables()).map((table) => table.name);

        expect(names).not.toContain("KYSELY_MIGRATION");
        expect(names).not.toContain("KYSELY_MIGRATION_LOCK");
        expect(names).toContain("users");
    });

    it("should migrate down and to no migrations", async (context) => {
        const db = createDb(context);

        await createMigrator(db).migrateToLatest();

        const down = await createMigrator(db).migrateDown();

        expect(down.error).toBeUndefined();
        expect(down.results?.map((result) => [result.migrationName, result.status])).toEqual([
            ["003_seed_users", "Success"],
        ]);
        expect(await db.selectFrom("users").select("id").execute()).toEqual([]);

        const reset = await createMigrator(db).migrateTo(NO_MIGRATIONS);

        expect(reset.error).toBeUndefined();
        expect(reset.results?.map((result) => result.migrationName)).toEqual(["002_add_email", "001_create_users"]);

        const executed = await createMigrator(db).getMigrations();

        expect(executed.every((migration) => migration.executedAt === undefined)).toBe(true);
    });

    it("should commit migrations without autoCommit", async (context) => {
        const db = createDb(context, false);
        const check = createDb(context);

        const result = await createMigrator(db).migrateToLatest();

        expect(result.error).toBeUndefined();

        const executed = await createMigrator(check).getMigrations();

        expect(executed.every((migration) => migration.executedAt instanceof Date)).toBe(true);
        expect(await check.selectFrom("users").select("id").execute()).toEqual([{ id: 1 }]);
    });

    it("should release the lock when a migration fails", async (context) => {
        const failing = createDb(context);
        const other = new Kysely<any>({
            dialect: new OracleDialect({
                pool: await context.createPool(),
                executeOptions: { autoCommit: true },
            }),
        });

        try {
            const failed = await new Migrator({
                db: failing,
                provider: createProvider({
                    ...migrations,
                    "002_add_email": {
                        up: async () => {
                            throw new Error("Migration failed");
                        },
                    },
                }),
            }).migrateToLatest();

            expect(failed.error).toEqual(new Error("Migration failed"));
            expect(failed.results?.map((result) => [result.migrationName, result.status])).toEqual([
                ["001_create_users", "Success"],
                ["002_add_email", "Error"],
                ["003_seed_users", "NotExecuted"],
            ]);

            // A different pool means a different session, which would wait if the lock had been left held.
            const result = await createMigrator(other).migrateToLatest();

            expect(result.error).toBeUndefined();
            expect(result.results?.map((result) => result.migrationName)).toEqual(["002_add_email", "003_seed_users"]);
        } finally {
            await other.destroy();
        }
    });

    it("should run each migration once when migrating concurrently", async (context) => {
        const runs: string[] = [];

        // Each migration runs DDL, which commits, and then sleeps, so a lock released on commit would let
        // the other migrator in.
        const slowMigrations = Object.fromEntries(
            ["001_first", "002_second"].map((name) => [
                name,
                {
                    up: async (db: Kysely<any>) => {
                        runs.push(name);
                        await db.schema.createTable(`table_${name}`).addColumn("id", "integer").execute();
                        await sql`begin dbms_session.sleep(1); end;`.execute(db);
                    },
                } satisfies Migration,
            ]),
        );

        const dbs = await Promise.all([createDb(context), createDb(context)]);

        const results = await Promise.all(
            dbs.map((db) => new Migrator({ db, provider: createProvider(slowMigrations) }).migrateToLatest()),
        );

        expect(results.map((result) => result.error)).toEqual([undefined, undefined]);
        expect(runs.sort()).toEqual(["001_first", "002_second"]);
        expect(results.flatMap((result) => result.results ?? []).map((result) => result.status)).toEqual([
            "Success",
            "Success",
        ]);
    }, 30_000);
});

describe.each([
    { names: "uppercase", migrationTableName: "KYSELY_MIGRATION", migrationLockTableName: "KYSELY_MIGRATION_LOCK" },
    { names: "mixed-case", migrationTableName: "MigrationsTable", migrationLockTableName: "MigrationsLock" },
])("migrations with $names custom table names", ({ migrationTableName, migrationLockTableName }) => {
    it("should store the names as written and report the migrations as executed", async (context) => {
        const db = createDb(context);
        const props = { migrationTableName, migrationLockTableName };

        const first = await createMigrator(db, props).migrateToLatest();

        expect(first.error).toBeUndefined();
        expect(first.results).toHaveLength(3);

        const second = await createMigrator(db, props).migrateToLatest();

        expect(second.error).toBeUndefined();
        expect(second.results).toEqual([]);

        const executed = await createMigrator(db, props).getMigrations();

        expect(executed.every((migration) => migration.executedAt instanceof Date)).toBe(true);

        const tables = await sql<{ TABLE_NAME: string }>`
            select table_name from user_tables where table_name in (${migrationTableName}, ${migrationLockTableName})
        `.execute(db);

        expect(tables.rows.map((row) => row.TABLE_NAME).sort()).toEqual(
            [migrationLockTableName, migrationTableName].sort(),
        );
    });
});

describe.each([
    { filter: "tables", introspectorOptions: { tables: ["ITEMS"] } },
    { filter: "type", introspectorOptions: { type: "views" as const } },
])("migrations with an introspector $filter filter", ({ introspectorOptions }) => {
    it("should still find the migration tables", async (context) => {
        const db = createDb(context, true, { introspectorOptions });

        const first = await createMigrator(db).migrateToLatest();
        const second = await createMigrator(db).migrateToLatest();

        expect(first.error).toBeUndefined();
        expect(second.error).toBeUndefined();
        expect(second.results).toEqual([]);

        const executed = await createMigrator(db).getMigrations();

        expect(executed.every((migration) => migration.executedAt instanceof Date)).toBe(true);
    });
});

describe("migrations with non-quoted identifiers", () => {
    it("should fail with an error on every run", async (context) => {
        const db = createDb(context, true, { compilerOptions: { useNonQuotedIdentifiers: true } });

        // Run twice to check initial migration and re-run both fail with the same error.
        for (let run = 0; run < 2; run++) {
            const result = await createMigrator(db).migrateToLatest();

            expect(result.error).toEqual(
                new Error(
                    "Migrations need quoted identifiers. Give the Migrator a Kysely instance without `useNonQuotedIdentifiers`.",
                ),
            );
            expect(result.results).toBeUndefined();
        }

        const users = await sql`select table_name from user_tables where table_name = 'USERS'`.execute(db);

        expect(users.rows).toEqual([]);
    });
});

describe("migration lock release", () => {
    it("should release the lock when the commit fails", async (context) => {
        const db = createDb(context, false);
        const other = new Kysely<any>({
            dialect: new OracleDialect({
                pool: await context.createPool(),
                executeOptions: { autoCommit: true },
            }),
        });

        try {
            const failed = await new Migrator({
                db,
                provider: createProvider({
                    "001_deferred_check": {
                        up: async (db) => {
                            await sql`create table deferred_check (id integer constraint deferred_check_positive check (id > 0) deferrable initially deferred)`.execute(
                                db,
                            );
                            await sql`insert into deferred_check (id) values (-1)`.execute(db);
                        },
                    },
                }),
            }).migrateToLatest();

            expect(failed.error).toBeDefined();

            // A different pool means a different session, which would wait an hour for the lock if it had
            // been left held. Kysely acquires the lock before checking for migrations, even with no provider.
            const result = await new Migrator({ db: other, provider: createProvider({}) }).migrateToLatest();

            expect(result.error).toBeUndefined();
            expect(result.results).toEqual([]);
        } finally {
            await other.destroy();
        }
    }, 30_000);
});

describe("migrations with a migration table schema", () => {
    it("should migrate with the schema in the introspector schemas", async (context) => {
        const db = new Kysely<any>({
            dialect: new OracleDialect({
                pool: context.getPool(),
                executeOptions: { autoCommit: true },
                introspectorOptions: { schemas: [context.testId] },
            }),
        });
        const props = { migrationTableSchema: context.testId };

        const first = await createMigrator(db, props).migrateToLatest();

        expect(first.error).toBeUndefined();
        expect(first.results).toHaveLength(3);

        const second = await createMigrator(db, props).migrateToLatest();

        expect(second.error).toBeUndefined();
        expect(second.results).toEqual([]);
    });
});

describe("migration lock", () => {
    it("should explain a missing grant on DBMS_LOCK", async (context) => {
        await withSys((connection) => connection.execute(`revoke execute on sys.dbms_lock from ${context.testId}`));

        const db = createDb(context);

        const result = await createMigrator(db).migrateToLatest();

        expect(result.error).toEqual(new Error("Migrations need EXECUTE on DBMS_LOCK for the migration lock."));
    });
});
