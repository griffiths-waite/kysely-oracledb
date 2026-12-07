import { createHash } from "crypto";
import { ColumnMetadata, TableMetadata } from "kysely";
import { NamingOptions, toFieldName, toTypeName } from "./naming.js";
import { mapColumnType, TypeImport, TypeMappingOptions } from "./type-mapping.js";

export interface RenderOptions extends NamingOptions, TypeMappingOptions {}

interface RenderedTable {
    text: string;
    entry: string;
    imports: TypeImport[];
}

const header = "// This file was generated automatically. Please don't edit it manually!";

const fingerprintPrefix = "// kysely-oracledb:";

const fingerprintPattern = /^\/\/ kysely-oracledb:([0-9a-f]+)$/m;

const indent = "    ";

const baseImports: TypeImport[] = [
    { module: "kysely", name: "Insertable" },
    { module: "kysely", name: "Selectable" },
    { module: "kysely", name: "Updateable" },
];

const toKey = (name: string): string => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : `"${name}"`);

const renderInterface = (name: string, members: string[], exported = false): string =>
    [`${exported ? "export " : ""}interface ${name} {`, ...members.map((member) => `${indent}${member};`), "}"].join(
        "\n",
    );

const renderColumn = (column: ColumnMetadata, options: RenderOptions): { text: string; imports: TypeImport[] } => {
    const { text, imports } = mapColumnType(column, options);

    return { text: `${toKey(toFieldName(column.name, options))}: ${text}`, imports };
};

const renderTable = (table: TableMetadata, options: RenderOptions): RenderedTable => {
    const columns = table.columns.map((column) => renderColumn(column, options));

    const typeName = toTypeName(table.name);

    return {
        text: [
            renderInterface(
                `${typeName}Table`,
                columns.map((column) => column.text),
            ),
            "",
            `export type ${typeName} = Selectable<${typeName}Table>;`,
            `export type New${typeName} = Insertable<${typeName}Table>;`,
            `export type ${typeName}Update = Updateable<${typeName}Table>;`,
        ].join("\n"),
        entry: `${toKey(toFieldName(table.name, options))}: ${typeName}Table`,
        imports: [...baseImports, ...columns.flatMap((column) => column.imports)],
    };
};

const generatedIdentifiers = (tables: TableMetadata[]): Map<string, string | null> => {
    const identifiers = new Map<string, string | null>();

    for (const { name } of tables) {
        const typeName = toTypeName(name);

        identifiers.set(`${typeName}Table`, name);
        identifiers.set(typeName, name);
        identifiers.set(`New${typeName}`, name);
        identifiers.set(`${typeName}Update`, name);
    }

    identifiers.set("DB", null);

    return identifiers;
};

const checkImportClashes = (imports: TypeImport[], generated: Map<string, string | null>): void => {
    const modules = new Map<string, string>();

    for (const { module, name } of imports) {
        const importedFrom = modules.get(name);

        if (importedFrom !== undefined && importedFrom !== module) {
            throw new TypeError(
                `Imported name "${name}" is declared in both "${importedFrom}" and "${module}"; names must not clash`,
            );
        }

        modules.set(name, module);
    }

    for (const [name, module] of modules) {
        if (!generated.has(name)) {
            continue;
        }

        const table = generated.get(name);

        if (table === null) {
            throw new TypeError(`Imported name "${name}" from "${module}" clashes with the generated "DB" interface`);
        }

        throw new TypeError(
            `Imported name "${name}" from "${module}" clashes with a generated type name for table "${table}"`,
        );
    }
};

const renderImports = (imports: TypeImport[]): string => {
    const modules = new Map<string, Set<string>>();

    for (const { module, name } of imports) {
        const names = modules.get(module) ?? new Set<string>();
        names.add(name);
        modules.set(module, names);
    }

    return [...modules.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([module, names]) => `import type { ${[...names].sort().join(", ")} } from ${JSON.stringify(module)};`)
        .join("\n");
};

const renderBody = (tables: TableMetadata[], options: RenderOptions): string => {
    const rendered = [...tables]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((table) => renderTable(table, options));

    const imports = rendered.flatMap((table) => table.imports);

    checkImportClashes(imports, generatedIdentifiers(tables));

    const sections = [
        renderImports(imports),
        rendered.map((table) => table.text).join("\n\n"),
        renderInterface(
            "DB",
            rendered.map((table) => table.entry),
            true,
        ),
    ];

    return sections.filter(Boolean).join("\n\n");
};

const fingerprint = (body: string): string => createHash("sha256").update(body).digest("hex").slice(0, 16);

export const readFingerprint = (content: string | undefined): string | undefined =>
    content?.match(fingerprintPattern)?.[1];

export const renderTypes = (tables: TableMetadata[], options: RenderOptions): string => {
    const body = renderBody(tables, options);

    return `${header}\n${fingerprintPrefix}${fingerprint(body)}\n\n${body}\n`;
};
