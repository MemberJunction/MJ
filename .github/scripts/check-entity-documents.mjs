#!/usr/bin/env node
/**
 * check-entity-documents.mjs
 *
 * A shipped Entity Document must fit the vector pool its type puts it in.
 *
 * ── WHY ─────────────────────────────────────────────────────────────────────────
 * The Entity Document Type decides who writes and reads a document's vectors. The seeded
 * `Entity Vector Sync - Daily` job vectorizes every Active `Search` document, and
 * `Provider.SearchEntity` reads the entity's Active `Search` document. MJ#7923: six Canon documents
 * shipped as Active `Search` documents with no vector index, because Canon writes their vectors
 * itself. The daily job failed on every install, and `Canon Grounding — Entities` took the place of
 * `MJ Entities Search`, so the entity search index went stale. Nothing caught it: the metadata
 * pushes cleanly either way.
 *
 * ── THE RULES ───────────────────────────────────────────────────────────────────
 * For every Active document of a type the `Vectorize Entity` action serves (`Search`,
 * `Record Duplicate`):
 *   1. VectorIndexID, VectorDatabaseID and AIModelID are set; and
 *   2. no other Active `Search` document ships for the same entity.
 * A document whose vectors another subsystem writes, or that needs none, belongs in its own type
 * (`Canon`, `Context`), not in one of these with the index left out.
 *
 * And for every Active document, whatever its type: TypeID names a shipped type (one in
 * entity-document-types/, or one the baseline migration seeds) and EntityID is set.
 * A name that matches no shipped type is reported, not skipped: a misspelled "Search" would
 * otherwise turn both rules off for that document.
 *
 * Usage (from any directory):
 *   node check-entity-documents.mjs          # metadata/ of this repository
 *   node check-entity-documents.mjs <dir>    # another metadata root (holds entity-documents/ and entity-document-types/)
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve, sep } from 'node:path';

const RED = '\x1b[0;31m', YELLOW = '\x1b[0;33m', GREEN = '\x1b[0;32m', NC = '\x1b[0m';
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'metadata');
const TYPE_LOOKUP_PREFIX = '@lookup:MJ: Entity Document Types.Name=';
const SEARCH_TYPE = 'search';
/** Types the `Vectorize Entity` action is run for, so every Active document of one must be vectorizable. */
const VECTORIZED_TYPES = new Set([SEARCH_TYPE, 'record duplicate']);
/**
 * Types the baseline migration seeds, with no record in metadata/entity-document-types: lower-cased
 * name by upper-cased ID.
 */
const BASELINE_TYPES = [['ACAECCEC-6A37-EF11-86D4-000D3A4E707E', 'record duplicate']];
const REQUIRED_FIELDS = ['VectorIndexID', 'VectorDatabaseID', 'AIModelID'];

/** Every record MetadataSync reads from a directory tree: dot-prefixed JSON, minus its own config and backups. */
export function loadRecords(dir) {
    if (!existsSync(dir)) throw new Error(`Metadata directory not found: ${dir}`);
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile() && d.name.startsWith('.') && d.name.endsWith('.json') && d.name !== '.mj-sync.json')
        .map((d) => relative(dir, join(d.parentPath, d.name)))
        .filter((rel) => !rel.split(sep).includes('.backups'))
        .sort()
        .flatMap((rel) => {
            const parsed = JSON.parse(readFileSync(join(dir, rel), 'utf8'));
            return (Array.isArray(parsed) ? parsed : [parsed]).map((record) => ({ file: rel, record }));
        });
}

const isBlank = (value) => value === null || value === undefined || String(value).trim() === '';

/** The lower-cased name of the shipped type a TypeID (a Name lookup or a raw UUID) points at, or null when there is none. */
function resolveTypeName(typeID, typeNameByID) {
    if (typeof typeID !== 'string') return null;
    if (!typeID.startsWith(TYPE_LOOKUP_PREFIX)) return typeNameByID.get(typeID.trim().toUpperCase()) ?? null;
    const name = typeID.slice(TYPE_LOOKUP_PREFIX.length).trim().toLowerCase();
    return [...typeNameByID.values()].includes(name) ? name : null;
}

/**
 * @param {{ file: string, record: { fields: Record<string, unknown> } }[]} documents
 * @param {{ record: { fields: Record<string, unknown>, primaryKey?: { ID?: string } } }[]} types
 * @returns {{ file: string, name: string, problem: string }[]}
 */
export function findEntityDocumentViolations(documents, types) {
    const typeNameByID = new Map([...BASELINE_TYPES, ...types
        .filter((t) => t.record.primaryKey?.ID)
        .map((t) => [t.record.primaryKey.ID.toUpperCase(), String(t.record.fields.Name).trim().toLowerCase()])]);
    const violations = [];
    const searchDocumentByEntity = new Map();
    for (const { file, record } of documents) {
        const f = record.fields;
        // The column defaults to Active, so a document that leaves Status out is Active too.
        if (!isBlank(f.Status) && f.Status !== 'Active') continue;
        const report = (problem) => violations.push({ file, name: String(f.Name), problem });

        const type = resolveTypeName(f.TypeID, typeNameByID);
        if (!type) {
            report(`TypeID ${String(f.TypeID)} does not name a shipped Entity Document Type, by a plain Name lookup or by ID`);
            continue;
        }
        if (isBlank(f.EntityID)) report('no EntityID');
        if (!VECTORIZED_TYPES.has(type)) continue;

        const missing = REQUIRED_FIELDS.filter((name) => isBlank(f[name]));
        if (missing.length > 0) report(`Active "${type}" document without ${missing.join(', ')}`);

        if (type === SEARCH_TYPE && !isBlank(f.EntityID)) {
            const entity = String(f.EntityID).trim().toLowerCase();
            const first = searchDocumentByEntity.get(entity);
            if (first) report(`a second Active "search" document for its entity; "${first}" is the first`);
            else searchDocumentByEntity.set(entity, String(f.Name));
        }
    }
    return violations;
}

const REMEDIATION = `
${RED}Shipped Entity Documents do not fit their type${NC}

The daily vector sync vectorizes every Active "Search" document, and SearchEntity reads the
entity's "Search" document. A document with no index fails that job on every install; a second
one for an entity competes with the first.

If the document is for entity search, give it an index, a vector database and a model. If another
subsystem writes its vectors, or it needs none, give it that subsystem's Entity Document Type
(see metadata/entity-document-types, e.g. "Canon" and "Context").

Background: MJ#7923.`;

function main(argv) {
    const root = argv[0] ? resolve(argv[0]) : DEFAULT_ROOT;
    const documents = loadRecords(join(root, 'entity-documents'));
    const violations = findEntityDocumentViolations(documents, loadRecords(join(root, 'entity-document-types')));
    for (const v of violations) {
        console.log(`${RED}✗ ${v.file}${NC}: ${YELLOW}${v.name}${NC} — ${v.problem}`);
    }
    if (violations.length > 0) {
        console.log(REMEDIATION);
        return 1;
    }
    console.log(`${GREEN}✓ ${documents.length} shipped Entity Documents fit their type${NC}`);
    return 0;
}

/** True when this module is the process entry point, comparing real paths so a symlinked checkout still runs. */
function isEntryPoint() {
    if (!process.argv[1]) return false;
    try {
        return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
    } catch {
        return false;
    }
}

if (isEntryPoint()) {
    process.exit(main(process.argv.slice(2)));
}
