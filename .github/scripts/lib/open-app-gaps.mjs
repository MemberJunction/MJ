/**
 * Rules of the Open App gap check: what an app calls and imports from MJ, compared with what
 * this MJ has. Pure functions, no file or database access.
 *
 * A gap is `{ Rule, Severity, Object, Detail }`. Severity `install` stops the database install
 * of the app, `build` stops the Explorer or server bundle, `app-build` stops only the build of
 * the app itself.
 */

const MJ_SCHEMA = String.raw`\[?(?:__mj|\$\{mjSchema\}|\$\{mjCoreSchema\})\]?`;
const PROCEDURE_CALL = new RegExp(String.raw`\bEXEC(?:UTE)?\s+${MJ_SCHEMA}\.\[?(\w+)\]?([\s\S]*?)(?=;|\bEXEC(?:UTE)?\s|\nGO\b|$(?![\s\S]))`, 'gi');
const SQL_STRING = /N?'(?:[^']|'')*'/g;
const SQL_LINE_COMMENT = /--[^\n]*/g;
const NAMED_IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"](@memberjunction\/[\w.-]+)(?:\/[\w./-]+)?['"]/g;
const DECLARATION = String.raw`export\s+(?:declare\s+)?(?:abstract\s+)?(?:default\s+)?(?:async\s+)?(?:class|function\*?|const|let|var|interface|type|enum|namespace)\s+`;

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The parameters of a procedure, from its definition text: `{ Name, HasDefault }`, names in lower case. */
export function ProcedureParams(definition) {
    const header = definition.split(/\n\s*AS\s*(?:\n|$)/i, 1)[0].replace(SQL_LINE_COMMENT, '');
    return [...header.matchAll(/(@\w+)\s+[\w[\]]+(?:\([^)]*\))?\s*(=)?/g)]
        .map((match) => ({ Name: match[1].toLowerCase(), HasDefault: match[2] === '=' }));
}

/** The calls to MJ procedures in a migration: `{ Procedure, Given }`, parameter names in lower case. */
export function ProcedureCalls(sql) {
    const text = sql.replace(SQL_LINE_COMMENT, '').replace(SQL_STRING, "''");
    return [...text.matchAll(PROCEDURE_CALL)].map((match) => ({
        Procedure: match[1],
        Given: [...match[2].matchAll(/(@\w+)\s*=/g)].map((given) => given[1].toLowerCase()),
    }));
}

function procedureCallDetail(call, params) {
    if (!params) return 'the procedure does not exist on this MJ';
    const known = new Set(params.map((p) => p.Name));
    const extra = call.Given.filter((name) => !known.has(name));
    const missing = call.Given.length === 0 ? [] : params.filter((p) => !p.HasDefault && !call.Given.includes(p.Name)).map((p) => p.Name);
    return [
        extra.length > 0 ? `gives ${extra.join(', ')} (not on this MJ)` : '',
        missing.length > 0 ? `does not give ${missing.join(', ')} (required)` : '',
    ].filter(Boolean).join('; ');
}

/**
 * The gaps of procedure calls against `surface.Procedures` (procedure name to its parameters).
 * A call with positional arguments only is checked for the procedure name alone. Equal gaps are
 * reported one time.
 */
export function ProcedureCallGaps(calls, surface) {
    const gaps = new Map();
    for (const call of calls) {
        const detail = procedureCallDetail(call, surface.Procedures[call.Procedure]);
        if (detail) gaps.set(`${call.Procedure}|${detail}`, { Rule: 'procedure-call', Severity: 'install', Object: call.Procedure, Detail: detail });
    }
    return [...gaps.values()];
}

/** The named imports from `@memberjunction/*` packages in a TypeScript file: `{ Package, Name, TypeOnly }`. */
export function NamedImports(code) {
    const imports = [];
    for (const match of code.matchAll(NAMED_IMPORT)) {
        for (const part of match[2].split(',').map((p) => p.trim()).filter(Boolean)) {
            const typeOnly = Boolean(match[1]) || part.startsWith('type ');
            imports.push({ Package: match[3], Name: part.replace(/^type\s+/, '').split(/\s+as\s+/)[0], TypeOnly: typeOnly });
        }
    }
    return imports;
}

/** True when the source text of a package declares or lists `name` as an export. */
export function ExportsName(source, name) {
    const safe = escapeRegExp(name);
    return new RegExp(`${DECLARATION}${safe}\\b`).test(source)
        || new RegExp(String.raw`export\s*(?:type\s*)?\{[^}]*\b${safe}\b\s*(?:,|\})`).test(source);
}

/** True when the source text declares `name` as an exported interface or type. */
export function DeclaresType(source, name) {
    return new RegExp(String.raw`export\s+(?:declare\s+)?(?:interface|type)\s+${escapeRegExp(name)}\b`).test(source);
}

/** True when the source text exports all names of a package outside the source folder. */
function exportsAllOfExternalPackage(source) {
    return /export\s*\*\s*from\s*['"][^.'"][^'"]*['"]/.test(source);
}

/**
 * The gaps of imports against `sources` (package name to the joined source text of the package).
 * A missing value import stops a bundle; a missing type stops only the build of the app. A name
 * that is imported as a value is a type when `isTypeName(name)` says so. A package that exports
 * all of an external package is not checked, because its names are not in the source text.
 */
export function ImportGaps(imports, sources, isTypeName = () => false) {
    const gaps = new Map();
    for (const { Package, Name, TypeOnly } of imports) {
        if (!Object.hasOwn(sources, Package)) {
            gaps.set(Package, { Rule: 'import', Severity: 'build', Object: Package, Detail: 'the package is not in this MJ' });
        } else if (!exportsAllOfExternalPackage(sources[Package]) && !ExportsName(sources[Package], Name)) {
            const asType = TypeOnly || isTypeName(Name);
            const gap = asType ? { Rule: 'import-type', Severity: 'app-build' } : { Rule: 'import', Severity: 'build' };
            const key = `${Package}|${Name}`;
            if (!gaps.has(key) || !asType) gaps.set(key, { ...gap, Object: Name, Detail: `not exported by ${Package}` });
        }
    }
    return [...gaps.values()];
}

/** The report as markdown: the gaps of each app, then the apps with no gap. */
export function GapsMarkdown(report) {
    const lines = [`# Open App gaps against MJ ${report.MJVersion} (${report.Commit})`, ''];
    const withGaps = [...new Set(report.Gaps.map((gap) => gap.App))];
    for (const app of withGaps) {
        const gaps = report.Gaps.filter((gap) => gap.App === app);
        lines.push(`## ${app} ${gaps[0].Version}`, '');
        for (const gap of gaps) lines.push(`- ${gap.Severity}: ${gap.Object} in ${gap.File}: ${gap.Detail}`);
        lines.push('');
    }
    const clean = report.Apps.filter((app) => !withGaps.includes(app));
    if (clean.length > 0) lines.push(`No gap found: ${clean.join(', ')}`, '');
    lines.push('The check reads procedure calls in migrations and named imports from MJ packages. It does not read update and select statements, and it does not see a change of behavior where a name stays the same.', '');
    return lines.join('\n');
}
