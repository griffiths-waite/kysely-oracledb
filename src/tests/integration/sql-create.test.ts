import { describe, expect, it } from "vitest";

describe("create", () => {
    it("should create a table if not exists", async (context) => {
        const db = context.db.$extendTables<{ IF_NOT_EXISTS_TEST: { ID: number } }>();
        const createTable = () =>
            db.schema.createTable("IF_NOT_EXISTS_TEST").ifNotExists().addColumn("ID", "integer").execute();

        await createTable();
        await db.insertInto("IF_NOT_EXISTS_TEST").values({ ID: 1 }).execute();
        await createTable();

        const rows = await db.selectFrom("IF_NOT_EXISTS_TEST").selectAll().execute();

        expect(rows).toEqual([{ ID: 1 }]);
    });
});
