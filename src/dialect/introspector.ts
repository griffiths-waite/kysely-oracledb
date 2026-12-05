import {
    ColumnMetadata,
    DatabaseIntrospector,
    DatabaseMetadataOptions,
    Kysely,
    SchemaMetadata,
    sql,
    TableMetadata,
} from "kysely";
import { DEFAULT_MIGRATION_LOCK_TABLE, DEFAULT_MIGRATION_TABLE } from "kysely/migration";

const INTERNAL_TABLES = [DEFAULT_MIGRATION_TABLE, DEFAULT_MIGRATION_LOCK_TABLE];

export interface IntrospectorOptions {
    /**
     * Filter by object type.
     */
    type?: "tables" | "views";
    /**
     * Filter by schema name.
     */
    schemas?: string[];
    /**
     * Filter by table or view name.
     */
    tables?: string[];
}

export interface OracleColumnMetadata extends ColumnMetadata {
    dataLength: number | null;
    dataPrecision: number | null;
    dataScale: number | null;
}

export interface OracleTableMetadata extends TableMetadata {
    columns: OracleColumnMetadata[];
}

export class OracleIntrospector implements DatabaseIntrospector {
    readonly #db: Kysely<IntropsectorDB>;
    readonly #options: IntrospectorOptions;

    constructor(db: Kysely<any>, options: IntrospectorOptions = {}) {
        this.#db = db;
        this.#options = options;
    }

    async getSchemas(): Promise<SchemaMetadata[]> {
        const schemaFilter = this.#options.schemas ?? [];

        const schemas = await this.#db
            .selectFrom("ALL_USERS")
            .select("USERNAME as name")
            .$if(schemaFilter.length > 0, (qb) => qb.where("USERNAME", "in", schemaFilter))
            .execute();

        return schemas;
    }

    async getTables(options?: DatabaseMetadataOptions): Promise<OracleTableMetadata[]> {
        const schemaFilter = this.#options.schemas ?? [];
        const tableFilter = options?.withInternalKyselyTables ? [] : (this.#options.tables ?? []);
        const typeFilter = options?.withInternalKyselyTables ? undefined : this.#options.type;

        // Prevent the migrator from finding migration tables in other schemas when no `migrationTableSchema` is given.
        const currentSchemaOnly = !!options?.withInternalKyselyTables && schemaFilter.length === 0;
        const currentSchema = sql<string>`sys_context('USERENV', 'CURRENT_SCHEMA')`;

        const tablesQuery = this.#db
            .selectFrom("ALL_TABLES as tables")
            .innerJoin("ALL_TAB_COLUMNS as columns", (join) =>
                join.onRef("columns.TABLE_NAME", "=", "tables.TABLE_NAME").onRef("columns.OWNER", "=", "tables.OWNER"),
            )
            .$if(schemaFilter.length > 0, (qb) => qb.where("tables.OWNER", "in", schemaFilter))
            .$if(currentSchemaOnly, (qb) => qb.where("tables.OWNER", "=", currentSchema))
            .$if(tableFilter.length > 0, (qb) => qb.where("tables.TABLE_NAME", "in", tableFilter))
            .$if(!options?.withInternalKyselyTables, (qb) =>
                qb.where("tables.TABLE_NAME", "not in", [
                    ...INTERNAL_TABLES,
                    ...INTERNAL_TABLES.map((table) => table.toUpperCase()),
                ]),
            )
            .select((eb) => [
                "tables.OWNER as schema",
                "tables.TABLE_NAME as tableName",
                eb.val("table").$castTo<"table" | "view">().as("tableType"),
                "columns.COLUMN_NAME as columnName",
                "columns.COLUMN_ID as columnId",
                "columns.DATA_TYPE as dataType",
                "columns.DATA_LENGTH as dataLength",
                "columns.DATA_PRECISION as dataPrecision",
                "columns.DATA_SCALE as dataScale",
                "columns.NULLABLE as isNullable",
                "columns.DATA_DEFAULT as dataDefault",
                "columns.IDENTITY_COLUMN as identityColumn",
            ]);

        const viewsQuery = this.#db
            .selectFrom("ALL_VIEWS as views")
            .innerJoin("ALL_TAB_COLUMNS as columns", (join) =>
                join.onRef("columns.TABLE_NAME", "=", "views.VIEW_NAME").onRef("columns.OWNER", "=", "views.OWNER"),
            )
            .$if(schemaFilter.length > 0, (qb) => qb.where("views.OWNER", "in", schemaFilter))
            .$if(currentSchemaOnly, (qb) => qb.where("views.OWNER", "=", currentSchema))
            .$if(tableFilter.length > 0, (qb) => qb.where("views.VIEW_NAME", "in", tableFilter))
            .select((eb) => [
                "views.OWNER as schema",
                "views.VIEW_NAME as tableName",
                eb.val("view").$castTo<"table" | "view">().as("tableType"),
                "columns.COLUMN_NAME as columnName",
                "columns.COLUMN_ID as columnId",
                "columns.DATA_TYPE as dataType",
                "columns.DATA_LENGTH as dataLength",
                "columns.DATA_PRECISION as dataPrecision",
                "columns.DATA_SCALE as dataScale",
                "columns.NULLABLE as isNullable",
                "columns.DATA_DEFAULT as dataDefault",
                "columns.IDENTITY_COLUMN as identityColumn",
            ]);

        const pickQuery = () => {
            switch (typeFilter) {
                case "tables":
                    return tablesQuery;
                case "views":
                    return viewsQuery;
                default:
                    return tablesQuery.unionAll(viewsQuery);
            }
        };

        const columns = await pickQuery().execute();

        columns.sort(
            (a, b) =>
                a.schema.localeCompare(b.schema) || a.tableName.localeCompare(b.tableName) || a.columnId - b.columnId,
        );

        const tablesMap = new Map<string, OracleTableMetadata>();

        for (const column of columns) {
            const tableKey = `${column.schema}.${column.tableName}`;

            if (!tablesMap.has(tableKey)) {
                tablesMap.set(tableKey, {
                    schema: column.schema,
                    name: column.tableName,
                    isView: column.tableType === "view",
                    isForeign: false,
                    columns: [],
                });
            }

            const table = tablesMap.get(tableKey);

            if (table) {
                table.columns.push({
                    name: column.columnName,
                    dataType: column.dataType,
                    dataLength: column.dataLength,
                    dataPrecision: column.dataPrecision,
                    dataScale: column.dataScale,
                    isNullable: column.isNullable === "Y",
                    hasDefaultValue: column.dataDefault !== null,
                    isAutoIncrementing: column.identityColumn === "YES",
                });
            }
        }

        return Array.from(tablesMap.values());
    }
}

interface IntropsectorDB {
    ALL_USERS: {
        USERNAME: string;
    };
    ALL_TABLES: {
        OWNER: string;
        TABLE_NAME: string;
    };
    ALL_VIEWS: {
        OWNER: string;
        VIEW_NAME: string;
    };
    ALL_TAB_COLUMNS: {
        OWNER: string;
        TABLE_NAME: string;
        COLUMN_NAME: string;
        COLUMN_ID: number;
        DATA_TYPE: string;
        DATA_LENGTH: number | null;
        DATA_PRECISION: number | null;
        DATA_SCALE: number | null;
        NULLABLE: string;
        DATA_DEFAULT: string | null;
        IDENTITY_COLUMN: string;
    };
}
