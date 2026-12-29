import {
    ParseDocumentBlocks, PatchDocumentBlockSpec,
    ValidateDocumentBlockSource, type BlockDataValue, type DocumentBlockSpec, type DocumentBlockExecutionResult,
} from './document-blocks.js';
import { IsValidUuid, NormalizeUuid } from '../common/uuid.js';

/** Preserve array order and normalize object key order at every nesting level, including parameters. */
function canonicalJson(value: BlockDataValue): string | undefined {
    return JSON.stringify(value, (_name: string, item: BlockDataValue) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    });
}

/** Exact, collision-free identity of the whole persisted descriptor including extensions and snapshot. */
export function CanonicalDocumentBlockKey(block: DocumentBlockSpec): string {
    return canonicalJson(block)!;
}

const sourceFields = [
    'EntityName', 'ViewID', 'ViewName', 'ExtraFilter', 'OrderBy', 'Fields', 'MaxRows',
    'QueryID', 'QueryName', 'CategoryPath', 'Parameters', 'DashboardID', 'DashboardPartID',
    'ComponentID', 'ComponentName', 'ComponentSpec', 'ArtifactID', 'VersionID', 'EmbedMode',
    'SheetID', 'SheetChartID', 'SheetRange',
] as const satisfies readonly (keyof DocumentBlockSpec)[];

type ExecutionSource = Pick<DocumentBlockSpec, 'Kind' | 'Mode' | 'BlockID' | typeof sourceFields[number]>;

function sourceValue(source: ExecutionSource, key: typeof sourceFields[number]): BlockDataValue {
    const value = source[key];
    if (key.endsWith('ID') && typeof value === 'string' && IsValidUuid(value)) return NormalizeUuid(value);
    if ((key === 'EntityName' || key === 'ViewName' || key === 'QueryName') && typeof value === 'string') {
        return value.trim().toLowerCase();
    }
    if (key === 'VersionID' && value === null) return undefined;
    return value;
}

/** Bind an execution to its requested data, including nested parameters but excluding presentation. */
export function DocumentBlockSourceFingerprint(source: ExecutionSource): string {
    const fields = Object.fromEntries(sourceFields.map(key => [key, sourceValue(source, key)]));
    return canonicalJson({ BlockID: source.BlockID, Kind: source.Kind, Mode: source.Mode, ...fields })!;
}

/** Older callers can supply the source fields directly. A bare block ID never proves strict provenance. */
export function MatchesDocumentExecution(
    spec: DocumentBlockSpec, result: DocumentBlockExecutionResult, strict: boolean,
): boolean {
    if (result.Kind !== spec.Kind || result.Mode !== spec.Mode || result.BlockID !== spec.BlockID) return false;
    if (spec.Mode === 'Frozen' || !result.Success || result.AccessDenied) return true;
    const fingerprint = result.DescriptorFingerprint;
    if (fingerprint !== undefined && fingerprint !== DocumentBlockSourceFingerprint(spec)) return false;
    for (const key of sourceFields) {
        const requested = sourceValue(spec, key);
        const supplied = sourceValue(result, key);
        // A saved view may resolve additional metadata such as EntityName and ViewName.
        if (requested !== undefined && supplied !== undefined && canonicalJson(requested) !== canonicalJson(supplied)) return false;
    }
    if (fingerprint !== undefined || !strict) return true;
    return !ValidateDocumentBlockSource(spec) && DocumentBlockSourceFingerprint(result) === DocumentBlockSourceFingerprint(spec);
}

/** Rebase a modal's explicit edits on the unique current block. Never reinsert a remotely deleted block. */
export function MergeDocumentBlockChanges(
    markdown: string, original: DocumentBlockSpec, patch: Partial<DocumentBlockSpec>, changesSource: boolean,
): DocumentBlockSpec | null {
    const matches = ParseDocumentBlocks(markdown).filter(segment => segment.BlockSpec?.BlockID === original.BlockID);
    const current = matches.length === 1 ? matches[0].BlockSpec : undefined;
    if (!current || current.Kind !== original.Kind) return null;
    const fields = Object.keys(patch) as (keyof DocumentBlockSpec)[];
    // Pins and selections have meaning only within a single artifact. A new source also
    // invalidates any concurrently edited selection even if it was initially empty.
    if (changesSource && original.Kind === 'Artifact') {
        fields.push('ArtifactID', 'VersionID', 'SheetID', 'SheetRange', 'SheetChartID');
    }
    if (changesSource && original.Kind === 'EntityView') fields.push('EntityName', 'ViewID', 'ViewName');
    for (const key of fields) {
        const latest = canonicalJson(current[key]);
        if (latest !== canonicalJson(original[key]) && (!(key in patch) || latest !== canonicalJson(patch[key]))) return null;
    }
    return PatchDocumentBlockSpec(current, changesSource && current.Mode === 'Frozen'
        ? { ...patch, Mode: 'Live', FrozenSnapshot: undefined } : patch);
}
