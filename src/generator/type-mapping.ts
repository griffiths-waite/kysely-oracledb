import { ColumnMetadata } from "kysely";
import oracledb from "oracledb";

export interface TypeImport {
    module: string;
    name: string;
}

export interface MappedType {
    select: string;
    insert: string;
    update: string;
    imports: TypeImport[];
}

export interface TypeOverride {
    /** The select type, and the insert and update type unless given. */
    type: string;
    /** @default type */
    insertType?: string;
    /** @default type */
    updateType?: string;
    imports?: TypeImport[];
}

export type TypeOverrides = Record<string, string | TypeOverride>;

export interface TypeMappingOptions {
    intervalSupport: boolean;
    typeOverrides: Map<string, MappedType>;
}

const plain = (text: string): MappedType => ({ select: text, insert: text, update: text, imports: [] });

const typeMap = new Map<string, MappedType>([
    [oracledb.DB_TYPE_VARCHAR.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_NVARCHAR.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_CHAR.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_NCHAR.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_LONG.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_CLOB.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_NCLOB.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_ROWID.columnTypeName, plain("string")],
    [oracledb.DB_TYPE_XMLTYPE.columnTypeName, plain("string")],
    ["UROWID", plain("string")],

    [oracledb.DB_TYPE_NUMBER.columnTypeName, plain("number")],
    [oracledb.DB_TYPE_BINARY_FLOAT.columnTypeName, plain("number")],
    [oracledb.DB_TYPE_BINARY_DOUBLE.columnTypeName, plain("number")],
    ["FLOAT", plain("number")],

    [oracledb.DB_TYPE_BOOLEAN.columnTypeName, plain("boolean")],

    [oracledb.DB_TYPE_DATE.columnTypeName, plain("Date")],
    [oracledb.DB_TYPE_TIMESTAMP.columnTypeName, plain("Date")],
    [oracledb.DB_TYPE_TIMESTAMP_TZ.columnTypeName, plain("Date")],
    [oracledb.DB_TYPE_TIMESTAMP_LTZ.columnTypeName, plain("Date")],

    [oracledb.DB_TYPE_BLOB.columnTypeName, plain("Buffer")],
    [oracledb.DB_TYPE_RAW.columnTypeName, plain("Buffer")],
    [oracledb.DB_TYPE_LONG_RAW.columnTypeName, plain("Buffer")],

    [oracledb.DB_TYPE_VECTOR.columnTypeName, plain("Float32Array | Float64Array | Int8Array | Uint8Array")],
]);

const stripParameters = (dataType: string): string =>
    dataType.replace(/\s*\(\s*\d+\s*(?:,\s*\d+\s*)?(?:\s*(?:char|byte))?\s*\)/gi, "");

const normaliseKey = (dataType: string): string => stripParameters(dataType).replace(/\s+/g, " ").trim().toUpperCase();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const identifierPattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const forbiddenTypePattern = /\b(?:ColumnType|Generated|GeneratedAlways)\s*</;

const ensureNoForbiddenType = (key: string, text: string): void => {
    if (forbiddenTypePattern.test(text)) {
        throw new TypeError(
            `Type override for "${key}" must not use ColumnType or Generated; use insertType and updateType instead`,
        );
    }
};

const ensureKnownFields = (prefix: string, key: string, value: Record<string, unknown>, allowed: string[]): void => {
    for (const field of Object.keys(value)) {
        if (!allowed.includes(field)) {
            throw new TypeError(`${prefix} for "${key}" has an unknown field "${field}"`);
        }
    }
};

const normaliseType = (key: string, field: "type" | "insertType" | "updateType", value: unknown): string => {
    if (typeof value !== "string" || value.trim() === "") {
        throw new TypeError(`Type override for "${key}" must have a non-empty ${field}`);
    }

    if (/[\r\n]/.test(value)) {
        throw new TypeError(`Type override for "${key}" must have a single-line ${field}`);
    }

    ensureNoForbiddenType(key, value);

    return value;
};

const normaliseImport = (key: string, value: unknown): TypeImport => {
    if (!isPlainObject(value)) {
        throw new TypeError(`Type override import for "${key}" must have a non-empty module`);
    }

    ensureKnownFields("Type override import", key, value, ["module", "name"]);

    if (typeof value.module !== "string" || value.module.trim() === "") {
        throw new TypeError(`Type override import for "${key}" must have a non-empty module`);
    }

    if (typeof value.name !== "string" || !identifierPattern.test(value.name)) {
        throw new TypeError(`Type override import for "${key}" must have a valid name`);
    }

    return { module: value.module, name: value.name };
};

export const normaliseTypeOverrides = (overrides: TypeOverrides | undefined): Map<string, MappedType> => {
    const normalised = new Map<string, MappedType>();

    if (overrides === undefined) {
        return normalised;
    }

    if (!isPlainObject(overrides)) {
        throw new TypeError("Type overrides must be a plain object");
    }

    const keys = new Map<string, string>();

    for (const [key, value] of Object.entries(overrides)) {
        const name = normaliseKey(key);

        const duplicate = keys.get(name);

        if (duplicate !== undefined) {
            throw new TypeError(`Duplicate type override for "${name}": "${duplicate}" and "${key}"`);
        }

        let mapped: MappedType;

        if (typeof value === "string") {
            const type = normaliseType(key, "type", value);

            mapped = plain(type);
        } else if (isPlainObject(value)) {
            ensureKnownFields("Type override", key, value, ["type", "insertType", "updateType", "imports"]);

            const imports = value.imports;

            if (imports !== undefined && !Array.isArray(imports)) {
                throw new TypeError(`Type override imports for "${key}" must be an array`);
            }

            const type = normaliseType(key, "type", value.type);

            mapped = {
                select: type,
                insert: value.insertType === undefined ? type : normaliseType(key, "insertType", value.insertType),
                update: value.updateType === undefined ? type : normaliseType(key, "updateType", value.updateType),
                imports: (imports ?? []).map((value) => normaliseImport(key, value)),
            };
        } else {
            throw new TypeError(`Type override for "${key}" must be a string or an object`);
        }

        keys.set(name, key);
        normalised.set(name, mapped);
    }

    return normalised;
};

const mapDataType = (dataType: string, options: TypeMappingOptions): MappedType => {
    const name = stripParameters(dataType);

    const override = options.typeOverrides.get(name);

    if (override) {
        return override;
    }

    const mapped = typeMap.get(name);

    if (mapped) {
        return mapped;
    }

    if (options.intervalSupport) {
        if (name === oracledb.DB_TYPE_INTERVAL_YM.columnTypeName) {
            return { ...plain("IntervalYM"), imports: [{ module: "oracledb", name: "IntervalYM" }] };
        }

        if (name === oracledb.DB_TYPE_INTERVAL_DS.columnTypeName) {
            return { ...plain("IntervalDS"), imports: [{ module: "oracledb", name: "IntervalDS" }] };
        }
    }

    return plain("unknown");
};

export const mapColumnType = (
    column: ColumnMetadata,
    options: TypeMappingOptions,
): { text: string; imports: TypeImport[] } => {
    const base = mapDataType(column.dataType, options);
    const nullSuffix = column.isNullable ? " | null" : "";
    const select = `${base.select}${nullSuffix}`;
    const insert = `${base.insert}${nullSuffix}`;
    const update = `${base.update}${nullSuffix}`;

    if (select === insert && insert === update) {
        if (column.isAutoIncrementing) {
            return {
                text: `Generated<${select}>`,
                imports: [...base.imports, { module: "kysely", name: "Generated" }],
            };
        }

        if (column.hasDefaultValue) {
            return {
                text: `ColumnType<${select}, ${select} | undefined, ${select}>`,
                imports: [...base.imports, { module: "kysely", name: "ColumnType" }],
            };
        }

        return { text: select, imports: base.imports };
    }

    const insertType = column.isAutoIncrementing || column.hasDefaultValue ? `${insert} | undefined` : insert;

    return {
        text: `ColumnType<${select}, ${insertType}, ${update}>`,
        imports: [...base.imports, { module: "kysely", name: "ColumnType" }],
    };
};
