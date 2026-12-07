import { ColumnMetadata } from "kysely";
import { describe, expect, it } from "vitest";
import { generateTypes } from "../../generator/generate";
import { readFingerprint } from "../../generator/render";
import { column, table } from "./fixtures/metadata";

const withColumns = (...columns: ColumnMetadata[]) => [table("ITEMS", columns)];

describe("generateTypes", () => {
    describe("data types", () => {
        it.each([
            ["VARCHAR2", "string"],
            ["NVARCHAR2", "string"],
            ["CHAR", "string"],
            ["NCHAR", "string"],
            ["LONG", "string"],
            ["CLOB", "string"],
            ["NCLOB", "string"],
            ["ROWID", "string"],
            ["UROWID", "string"],
            ["XMLTYPE", "string"],
            ["NUMBER", "number"],
            ["FLOAT", "number"],
            ["BINARY_FLOAT", "number"],
            ["BINARY_DOUBLE", "number"],
            ["BOOLEAN", "boolean"],
            ["DATE", "Date"],
            ["TIMESTAMP(6)", "Date"],
            ["TIMESTAMP(6) WITH TIME ZONE", "Date"],
            ["TIMESTAMP(6) WITH LOCAL TIME ZONE", "Date"],
            ["BLOB", "Buffer"],
            ["RAW", "Buffer"],
            ["LONG RAW", "Buffer"],
            ["VECTOR", "Float32Array | Float64Array | Int8Array | Uint8Array"],
            ["JSON", "unknown"],
            ["BFILE", "unknown"],
        ])("should map %s to %s", (dataType, expected) => {
            const types = generateTypes(withColumns(column("COL", dataType)));

            expect(types).toContain(`COL: ${expected};`);
        });

        it.each(["BINARY_INTEGER", "SYS_REFCURSOR", "PL/SQL BOOLEAN", "OBJECT", "MY_OBJECT_TYPE", "constructor"])(
            "should map %s to unknown",
            (dataType) => {
                expect(generateTypes(withColumns(column("COL", dataType)))).toContain("COL: unknown;");
            },
        );

        it("should map interval year types to IntervalYM", () => {
            const types = generateTypes(withColumns(column("COL", "INTERVAL YEAR(2) TO MONTH")));

            expect(types).toContain("COL: IntervalYM;");
            expect(types).toContain('import type { IntervalYM } from "oracledb";');
        });

        it("should map interval day types to IntervalDS", () => {
            const types = generateTypes(withColumns(column("COL", "INTERVAL DAY(2) TO SECOND(6)")));

            expect(types).toContain("COL: IntervalDS;");
            expect(types).toContain('import type { IntervalDS } from "oracledb";');
        });

        it("should map unrecognised data types to unknown", () => {
            expect(generateTypes(withColumns(column("COL", "SOMETHING_WEIRD")))).toContain("COL: unknown;");
        });
    });

    describe("column modifiers", () => {
        it("should render a standard column as the mapped type", () => {
            expect(generateTypes(withColumns(column("COL", "NUMBER")))).toContain("COL: number;");
        });

        it("should union a nullable column with null", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER", { isNullable: true })));

            expect(types).toContain("COL: number | null;");
        });

        it("should wrap an auto incrementing column in Generated", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER", { isAutoIncrementing: true })));

            expect(types).toContain("COL: Generated<number>;");
        });

        it("should wrap a defaulted column in ColumnType", () => {
            const types = generateTypes(withColumns(column("COL", "DATE", { hasDefaultValue: true })));

            expect(types).toContain("COL: ColumnType<Date, Date | undefined, Date>;");
        });

        it("should prefer Generated over ColumnType for identity columns", () => {
            const types = generateTypes(
                withColumns(column("COL", "NUMBER", { isAutoIncrementing: true, hasDefaultValue: true })),
            );

            expect(types).toContain("COL: Generated<number>;");
            expect(types).not.toContain("ColumnType");
        });

        it("should wrap a nullable auto incrementing column in a single Generated type argument", () => {
            const types = generateTypes(
                withColumns(column("COL", "NUMBER", { isAutoIncrementing: true, isNullable: true })),
            );

            expect(types).toContain("COL: Generated<number | null>;");
        });

        it("should wrap a nullable defaulted column in a valid ColumnType", () => {
            const types = generateTypes(
                withColumns(column("COL", "DATE", { hasDefaultValue: true, isNullable: true })),
            );

            expect(types).toContain("COL: ColumnType<Date | null, Date | null | undefined, Date | null>;");
        });
    });

    describe("naming", () => {
        const tables = [table("ITEM_TAGS", [column("ITEM_ID", "NUMBER")])];

        it("should retain database casing by default", () => {
            const types = generateTypes(tables);

            expect(types).toContain("ITEM_ID: number;");
            expect(types).toContain("ITEM_TAGS: ItemTagsTable;");
        });

        it("should camelize fields and database keys when enabled", () => {
            const types = generateTypes(tables, { camelCase: true });

            expect(types).toContain("itemId: number;");
            expect(types).toContain("itemTags: ItemTagsTable;");
        });

        it("should use pascal case type names regardless of the camelCase option", () => {
            expect(generateTypes(tables)).toContain("interface ItemTagsTable {");
            expect(generateTypes(tables, { camelCase: true })).toContain("interface ItemTagsTable {");
        });

        it("should use camelCase for column names with leading digits", () => {
            const types = generateTypes(withColumns(column("ISO_2CHAR_COUNTRY", "CHAR")), { camelCase: true });

            expect(types).toContain("iso2charCountry: string;");
        });

        it("should leave a quoted identifier untouched", () => {
            const types = generateTypes(withColumns(column("MyColumn", "CHAR")), { camelCase: true });

            expect(types).toContain("MyColumn: string;");
        });
    });

    describe("imports", () => {
        it("should only import the kysely helper types when nothing else is required", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER")));

            expect(types).toContain('import type { Insertable, Selectable, Updateable } from "kysely";');
            expect(types).not.toContain("Generated");
            expect(types).not.toContain('from "oracledb";');
        });

        it("should dedupe imports across tables and sort them alphabetically", () => {
            const types = generateTypes([
                table("A", [column("ID", "NUMBER", { isAutoIncrementing: true })]),
                table("B", [column("ID", "NUMBER", { isAutoIncrementing: true })]),
                table("C", [column("ID", "NUMBER", { hasDefaultValue: true })]),
            ]);

            expect(types.match(/^import /gm)).toHaveLength(1);
            expect(types).toContain(
                'import type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";',
            );
        });

        it("should import from oracledb after kysely", () => {
            const types = generateTypes(withColumns(column("COL", "INTERVAL DAY(2) TO SECOND(6)")));

            expect(types.indexOf('from "kysely"')).toBeLessThan(types.indexOf('from "oracledb"'));
        });
    });

    describe("tables", () => {
        const tables = [
            table("ITEMS", [column("ID", "NUMBER")]),
            table("TAGS", [column("ID", "NUMBER")]),
            table("ITEM_TAGS", [column("ID", "NUMBER")]),
        ];

        it("should sort tables by name", () => {
            const types = generateTypes(tables);

            expect(types.indexOf("interface ItemTagsTable")).toBeLessThan(types.indexOf("interface ItemsTable"));
            expect(types.indexOf("interface ItemsTable")).toBeLessThan(types.indexOf("interface TagsTable"));
        });

        it("should order database entries to match the interfaces", () => {
            const entries = generateTypes(tables)
                .split("export interface DB {")[1]
                .split("}")[0]
                .trim()
                .split("\n")
                .map((entry) => entry.trim());

            expect(entries).toEqual(["ITEM_TAGS: ItemTagsTable;", "ITEMS: ItemsTable;", "TAGS: TagsTable;"]);
        });

        it("should handle a table with no columns", () => {
            expect(generateTypes([table("EMPTY", [])])).toContain("interface EmptyTable {\n}");
        });

        it("should handle no tables", () => {
            expect(generateTypes([])).toMatchInlineSnapshot(`
              "// This file was generated automatically. Please don't edit it manually!
              // kysely-oracledb:645d93f14f17c220

              export interface DB {
              }
              "
            `);
        });
    });

    describe("fingerprint", () => {
        const tables = [
            table("ITEMS", [
                column("ID", "NUMBER", { isAutoIncrementing: true }),
                column("NAME", "VARCHAR2"),
                column("CREATED_AT", "DATE", { hasDefaultValue: true }),
            ]),
        ];

        it("should include a fingerprint in the header", () => {
            expect(generateTypes(tables)).toMatch(/^\/\/ kysely-oracledb:[0-9a-f]{16}$/m);
        });

        it("should return the same fingerprint for the same tables", () => {
            expect(readFingerprint(generateTypes(tables))).toBe(readFingerprint(generateTypes(tables)));
        });

        it("should return a different fingerprint when a column changes", () => {
            const changed = [table("ITEMS", [...tables[0].columns, column("AMOUNT", "NUMBER")])];

            expect(readFingerprint(generateTypes(changed))).not.toBe(readFingerprint(generateTypes(tables)));
        });

        it("should return a different fingerprint when naming options change", () => {
            expect(readFingerprint(generateTypes(tables, { camelCase: true }))).not.toBe(
                readFingerprint(generateTypes(tables)),
            );
        });

        it("should return undefined when there is no fingerprint", () => {
            expect(readFingerprint("interface ItemsTable {}")).toBeUndefined();
            expect(readFingerprint(undefined)).toBeUndefined();
        });
    });

    describe("type overrides", () => {
        it("should override a type with a string shorthand", () => {
            const types = generateTypes(withColumns(column("COL", "JSON")), {
                typeOverrides: { JSON: "Record<string, unknown>" },
            });

            expect(types).toContain("COL: Record<string, unknown>;");
        });

        it("should override a type with an object and import", () => {
            const types = generateTypes(withColumns(column("COL", "CLOB")), {
                typeOverrides: { CLOB: { type: "Lob", imports: [{ module: "oracledb", name: "Lob" }] } },
            });

            expect(types).toContain("COL: Lob;");
            expect(types).toContain('import type { Lob } from "oracledb";');
        });

        it("should share an import line with other types from the same module", () => {
            const types = generateTypes(
                withColumns(column("COL", "CLOB"), column("INTERVAL", "INTERVAL YEAR(2) TO MONTH")),
                {
                    typeOverrides: { CLOB: { type: "Lob", imports: [{ module: "oracledb", name: "Lob" }] } },
                },
            );

            expect(types).toContain("COL: Lob;");
            expect(types).toContain("INTERVAL: IntervalYM;");
            expect(types).toContain('import type { IntervalYM, Lob } from "oracledb";');
        });

        it("should normalise keys by stripping parameters and upper casing", () => {
            const types = generateTypes(withColumns(column("A", "NUMBER"), column("B", "NUMBER(10,2)")), {
                typeOverrides: { "number(10,2)": "bigint" },
            });

            expect(types).toContain("A: bigint;");
            expect(types).toContain("B: bigint;");
        });

        it("should normalise keys with whitespace before the parameters and char or byte semantics", () => {
            const types = generateTypes(
                withColumns(
                    column("A", "NUMBER(10,2)"),
                    column("B", "VARCHAR2(255 CHAR)"),
                    column("C", "RAW(10 BYTE)"),
                ),
                {
                    typeOverrides: {
                        "number (10,2)": "bigint",
                        "varchar2(255 char)": "MyString",
                        "raw(10 byte)": "Uint8Array",
                    },
                },
            );

            expect(types).toContain("A: bigint;");
            expect(types).toContain("B: MyString;");
            expect(types).toContain("C: Uint8Array;");
        });

        it("should apply nullability to the override", () => {
            const types = generateTypes(withColumns(column("COL", "JSON", { isNullable: true })), {
                typeOverrides: { JSON: "Record<string, unknown>" },
            });

            expect(types).toContain("COL: Record<string, unknown> | null;");
        });

        it("should wrap an auto incrementing override in Generated", () => {
            const types = generateTypes(withColumns(column("COL", "JSON", { isAutoIncrementing: true })), {
                typeOverrides: { JSON: "Record<string, unknown>" },
            });

            expect(types).toContain("COL: Generated<Record<string, unknown>>;");
        });

        it("should wrap a defaulted override in ColumnType", () => {
            const types = generateTypes(withColumns(column("COL", "DATE", { hasDefaultValue: true })), {
                typeOverrides: { DATE: "MyDate" },
            });

            expect(types).toContain("COL: ColumnType<MyDate, MyDate | undefined, MyDate>;");
        });

        it("should apply nullability to split select, insert and update types and merge imports", () => {
            const types = generateTypes(withColumns(column("COL", "CLOB", { isNullable: true })), {
                typeOverrides: {
                    CLOB: {
                        type: "Lob",
                        insertType: "string | Lob",
                        updateType: "string | Lob",
                        imports: [{ module: "oracledb", name: "Lob" }],
                    },
                },
            });

            expect(types).toContain("COL: ColumnType<Lob | null, string | Lob | null, string | Lob | null>;");
            expect(types).toContain(
                'import type { ColumnType, Insertable, Selectable, Updateable } from "kysely";\nimport type { Lob } from "oracledb";',
            );
        });

        it("should wrap different select, insert and update types in ColumnType", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER")), {
                typeOverrides: {
                    NUMBER: { type: "Decimal", insertType: "Decimal | number", updateType: "Decimal | string" },
                },
            });

            expect(types).toContain("COL: ColumnType<Decimal, Decimal | number, Decimal | string>;");
        });

        it("should default the update type to the type", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER")), {
                typeOverrides: { NUMBER: { type: "Decimal", insertType: "Decimal | number" } },
            });

            expect(types).toContain("COL: ColumnType<Decimal, Decimal | number, Decimal>;");
        });

        it("should add undefined to the insert type of a defaulted split override", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER", { hasDefaultValue: true })), {
                typeOverrides: {
                    NUMBER: { type: "Decimal", insertType: "Decimal | number", updateType: "Decimal | string" },
                },
            });

            expect(types).toContain("COL: ColumnType<Decimal, Decimal | number | undefined, Decimal | string>;");
        });

        it("should not wrap a split override on an identity column in Generated", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER", { isAutoIncrementing: true })), {
                typeOverrides: {
                    NUMBER: { type: "Decimal", insertType: "Decimal | number", updateType: "Decimal | string" },
                },
            });

            expect(types).toContain("COL: ColumnType<Decimal, Decimal | number | undefined, Decimal | string>;");
            expect(types).not.toContain("Generated<");
        });

        it("should keep the plain wrapping when the split types match", () => {
            const types = generateTypes(withColumns(column("COL", "NUMBER", { isAutoIncrementing: true })), {
                typeOverrides: { NUMBER: { type: "Decimal", insertType: "Decimal", updateType: "Decimal" } },
            });

            expect(types).toContain("COL: Generated<Decimal>;");
        });

        it("should prefer an override over the interval mapping", () => {
            const types = generateTypes(withColumns(column("COL", "INTERVAL YEAR(2) TO MONTH")), {
                typeOverrides: { "INTERVAL YEAR TO MONTH": "MyInterval" },
            });

            expect(types).toContain("COL: MyInterval;");
            expect(types).not.toContain('from "oracledb"');
        });

        it("should override a type that is not in the default mapping", () => {
            const types = generateTypes(withColumns(column("COL", "MY_OBJECT_TYPE")), {
                typeOverrides: { MY_OBJECT_TYPE: "MyObject" },
            });

            expect(types).toContain("COL: MyObject;");
        });

        it("should leave unrelated types unrecognised", () => {
            const types = generateTypes(withColumns(column("COL", "constructor")), {
                typeOverrides: { CLOB: "string" },
            });

            expect(types).toContain("COL: unknown;");
        });

        describe("import clashes", () => {
            it("should reject a name imported from two different modules", () => {
                expect(() =>
                    generateTypes(withColumns(column("A", "CLOB"), column("B", "NCLOB")), {
                        typeOverrides: {
                            CLOB: { type: "Lob", imports: [{ module: "oracledb", name: "Lob" }] },
                            NCLOB: { type: "Lob", imports: [{ module: "other", name: "Lob" }] },
                        },
                    }),
                ).toThrow('Imported name "Lob" is declared in both "oracledb" and "other"');
            });

            it("should reject an override that clashes with a kysely import", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: {
                            CLOB: { type: "Lob", imports: [{ module: "oracledb", name: "Selectable" }] },
                        },
                    }),
                ).toThrow('Imported name "Selectable" is declared in both "kysely" and "oracledb"');
            });

            it("should reject an import that clashes with a generated table type name", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: {
                            CLOB: { type: "Lob", imports: [{ module: "oracledb", name: "ItemsTable" }] },
                        },
                    }),
                ).toThrow(
                    'Imported name "ItemsTable" from "oracledb" clashes with a generated type name for table "ITEMS"',
                );
            });

            it("should merge the same name from the same module into one import", () => {
                const types = generateTypes(withColumns(column("A", "CLOB"), column("B", "NCLOB")), {
                    typeOverrides: {
                        CLOB: { type: "Lob", imports: [{ module: "oracledb", name: "Lob" }] },
                        NCLOB: { type: "Lob", imports: [{ module: "oracledb", name: "Lob" }] },
                    },
                });

                expect(types.match(/^import type \{ Lob \} from "oracledb";$/gm)).toHaveLength(1);
            });
        });

        describe("validation", () => {
            it("should reject an empty type", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: { type: "  " } },
                    }),
                ).toThrow(/CLOB/);
            });

            it("should reject ColumnType in the type", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: { type: "ColumnType<Lob, string, string>" } },
                    }),
                ).toThrow(/must not use ColumnType or Generated/);
            });

            it("should reject Generated in a string shorthand", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "NUMBER")), {
                        typeOverrides: { NUMBER: "Generated<number>" },
                    }),
                ).toThrow(/must not use ColumnType or Generated/);
            });

            it("should reject ColumnType in an insert type", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: { type: "Lob", insertType: "ColumnType<Lob, string, string>" } },
                    }),
                ).toThrow(/must not use ColumnType or Generated/);
            });

            it("should reject an empty insert type", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: { type: "Lob", insertType: "  " } },
                    }),
                ).toThrow(/CLOB/);
            });

            it("should reject an invalid import name", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: { type: "Lob", imports: [{ module: "oracledb", name: "not valid" }] } },
                    }),
                ).toThrow(/CLOB/);
            });

            it("should reject a newline in a type or split type", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: "Lob\nstring" },
                    }),
                ).toThrow('Type override for "CLOB" must have a single-line type');

                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: { type: "Lob", insertType: "Lob\r\nstring" } },
                    }),
                ).toThrow('Type override for "CLOB" must have a single-line insertType');
            });

            it("should reject duplicate keys after normalisation", () => {
                expect(() =>
                    generateTypes(withColumns(column("COL", "CLOB")), {
                        typeOverrides: { CLOB: "string", clob: "string" },
                    }),
                ).toThrow(/CLOB/);
            });
        });

        describe("fingerprint", () => {
            const tables = [table("ITEMS", [column("ID", "NUMBER")])];

            it("should return a different fingerprint with overrides", () => {
                expect(readFingerprint(generateTypes(tables, { typeOverrides: { NUMBER: "bigint" } }))).not.toBe(
                    readFingerprint(generateTypes(tables)),
                );
            });

            it("should return the same output for empty and omitted overrides", () => {
                expect(generateTypes(tables, { typeOverrides: {} })).toBe(generateTypes(tables));
            });
        });
    });

    it("should generate a complete types file", () => {
        const types = generateTypes([
            table("ITEMS", [
                column("ID", "NUMBER", { isAutoIncrementing: true, hasDefaultValue: true }),
                column("NAME", "VARCHAR2"),
                column("CODE", "CHAR", { hasDefaultValue: true }),
                column("UPDATED_AT", "DATE", { isNullable: true }),
            ]),
            table("TAGS", [
                column("ID", "NUMBER", { isAutoIncrementing: true, hasDefaultValue: true }),
                column("NAME", "VARCHAR2"),
            ]),
        ]);

        expect(types).toMatchInlineSnapshot(`
          "// This file was generated automatically. Please don't edit it manually!
          // kysely-oracledb:28f5a3a27c6edb93

          import type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";

          interface ItemsTable {
              ID: Generated<number>;
              NAME: string;
              CODE: ColumnType<string, string | undefined, string>;
              UPDATED_AT: Date | null;
          }

          export type Items = Selectable<ItemsTable>;
          export type NewItems = Insertable<ItemsTable>;
          export type ItemsUpdate = Updateable<ItemsTable>;

          interface TagsTable {
              ID: Generated<number>;
              NAME: string;
          }

          export type Tags = Selectable<TagsTable>;
          export type NewTags = Insertable<TagsTable>;
          export type TagsUpdate = Updateable<TagsTable>;

          export interface DB {
              ITEMS: ItemsTable;
              TAGS: TagsTable;
          }
          "
        `);
    });
});
