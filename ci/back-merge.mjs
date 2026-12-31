/**
 * The post-publish `main` -> `next` back-merge, as logic.
 *
 * Pure Node.js stdlib (zero external dependencies) so `ci-scripts.yml` runs install-free and
 * `publish.yml` can copy `ci/back-merge.mjs` into `$RUNNER_TEMP` alongside `candidate-cut.mjs`.
 */

import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LOCKFILE = 'pnpm-lock.yaml';

export function nextPushRemote() {
    const remote = (process.env.MJ_NEXT_PUSH_REMOTE ?? '').trim();
    return remote === '' ? 'origin' : remote;
}

const REGENERABLE_ON_CONFLICT = new Set([LOCKFILE]);
const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const INTERNAL_SCOPE = '@memberjunction/';
const METADATA_CONFIG_BASENAMES = new Set(['.mj-sync.json', '.mj-folder.json', 'mj-sync.json', 'package.json']);

export function isManifestPath(filePath) {
    return filePath === 'package.json' || filePath.endsWith('/package.json');
}

export function isMetadataJsonPath(filePath) {
    if (typeof filePath !== 'string') return false;
    if (!filePath.startsWith('metadata/') || !filePath.endsWith('.json')) return false;
    const base = path.posix.basename(filePath);
    if (METADATA_CONFIG_BASENAMES.has(base)) return false;
    return true;
}

export function classifyMergeConflicts(conflictedPaths = []) {
    const remaining = conflictedPaths.filter((p) => !REGENERABLE_ON_CONFLICT.has(p));
    const manifests = [];
    const metadataFiles = [];
    const unresolvable = [];
    for (const p of remaining) {
        if (isManifestPath(p)) {
            manifests.push(p);
        } else if (isMetadataJsonPath(p)) {
            metadataFiles.push(p);
        } else {
            unresolvable.push(p);
        }
    }
    return {
        unresolvable,
        manifests,
        metadataFiles,
        lockfileConflicted: conflictedPaths.includes(LOCKFILE),
    };
}

// --- MetadataSync-compatible checksum & 3-way JSON merge --------------------------------

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sortedReplacer(_key, value) {
    if (isPlainObject(value)) {
        const sorted = {};
        for (const k of Object.keys(value).sort()) {
            sorted[k] = value[k];
        }
        return sorted;
    }
    return value;
}

function canonicalJson(value) {
    return JSON.stringify(value, sortedReplacer);
}

function deepEqual(a, b) {
    return canonicalJson(a) === canonicalJson(b);
}

export function buildRecordChecksumPayload(record) {
    const fields = isPlainObject(record.fields) ? record.fields : {};
    const hasCollections = isPlainObject(record.collections) && Object.keys(record.collections).length > 0;
    const hasEmbeds = isPlainObject(record.embeds) && Object.keys(record.embeds).length > 0;
    const hasExtension = isPlainObject(record.extension) && Object.keys(record.extension).length > 0;
    if (!hasCollections && !hasEmbeds && !hasExtension) {
        return fields;
    }
    const payload = { fields };
    if (hasCollections) payload.collections = record.collections;
    if (hasEmbeds) payload.embeds = record.embeds;
    if (hasExtension) payload.extension = record.extension;
    return payload;
}

export function calculateMetadataChecksum(data) {
    const hash = crypto.createHash('sha256');
    const sortedJson = JSON.stringify(data, sortedReplacer, 2);
    hash.update(sortedJson);
    return hash.digest('hex');
}

function resolveFileRefsForChecksum(obj, entityDir, readDiskFile) {
    if (!obj || typeof obj !== 'object') return { ok: true, value: obj };
    if (Array.isArray(obj)) {
        const out = [];
        for (const item of obj) {
            const res = resolveFileRefsForChecksum(item, entityDir, readDiskFile);
            if (!res.ok) return res;
            out.push(res.value);
        }
        return { ok: true, value: out };
    }
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' && v.startsWith('@file:')) {
            if (!entityDir || !readDiskFile) {
                return { ok: false, reason: `cannot recompute @file checksum without entityDir for "${v}"` };
            }
            const relRef = v.slice('@file:'.length);
            const fullPath = path.isAbsolute(relRef) ? relRef : path.join(entityDir, relRef);
            const raw = readDiskFile(fullPath);
            if (raw === null || raw === undefined) {
                out[k] = v;
            } else {
                if (raw.includes('@include')) {
                    return { ok: false, reason: `@file target "${relRef}" uses @include directives requiring full MetadataSync preprocessor` };
                }
                let processedContent = raw;
                if (fullPath.endsWith('.json')) {
                    try {
                        const parsed = JSON.parse(raw);
                        const nested = resolveFileRefsForChecksum(parsed, path.dirname(fullPath), readDiskFile);
                        if (!nested.ok) return nested;
                        processedContent = JSON.stringify(nested.value, null, 2);
                    } catch {
                        processedContent = raw;
                    }
                }
                out[k] = {
                    _checksumType: 'file',
                    _reference: v,
                    _content: processedContent,
                };
            }
        } else if (v && typeof v === 'object') {
            const res = resolveFileRefsForChecksum(v, entityDir, readDiskFile);
            if (!res.ok) return res;
            out[k] = res.value;
        } else {
            out[k] = v;
        }
    }
    return { ok: true, value: out };
}

export function computeMetadataRecordChecksum(record, { entityDir = null, readDiskFile = null } = {}) {
    const payload = buildRecordChecksumPayload(record);
    const resolved = resolveFileRefsForChecksum(payload, entityDir, readDiskFile);
    if (!resolved.ok) return resolved;
    return { ok: true, checksum: calculateMetadataChecksum(resolved.value) };
}

/**
 * Remove ONLY a MetadataSync entity record's own top-level `sync` block (never touches
 * nested `fields.sync` connector config keys or `relatedEntities` children!).
 * Also strips `sync` on direct `relatedEntities` child records ONLY for semantic equality checks.
 */
function stripTopLevelSync(record) {
    if (!isPlainObject(record)) return record;
    const copy = {};
    for (const [k, v] of Object.entries(record)) {
        if (k === 'sync') continue;
        copy[k] = v;
    }
    return copy;
}

function stripRecordSyncForCompare(record) {
    if (!isPlainObject(record)) return record;
    const copy = stripTopLevelSync(record);
    if (isPlainObject(copy.primaryKey) && Object.keys(copy.primaryKey).length > 0) {
        copy.primaryKey = normalizePrimaryKeyForIdentity(copy.primaryKey);
    }
    if (isPlainObject(copy.relatedEntities)) {
        const rel = {};
        for (const [relName, arr] of Object.entries(copy.relatedEntities)) {
            rel[relName] = Array.isArray(arr) ? arr.map(stripRecordSyncForCompare) : arr;
        }
        copy.relatedEntities = rel;
    }
    return copy;
}

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizePrimaryKeyForIdentity(pk) {
    const normalized = {};
    for (const [k, v] of Object.entries(pk)) {
        normalized[k] = typeof v === 'string' && UUID_RX.test(v) ? v.toLowerCase() : v;
    }
    return normalized;
}

function recordIdentityKey(record) {
    if (!isPlainObject(record)) return null;
    if (isPlainObject(record.primaryKey) && Object.keys(record.primaryKey).length > 0) {
        return `pk:${canonicalJson(normalizePrimaryKeyForIdentity(record.primaryKey))}`;
    }
    if (isPlainObject(record.fields) && typeof record.fields.Name === 'string' && record.fields.Name.length > 0) {
        return `name:${record.fields.Name}`;
    }
    return null;
}

function normalizedRecordName(record) {
    const name = record?.fields?.Name;
    return typeof name === 'string' && name.trim().length > 0 ? name.trim().toLowerCase() : null;
}

function maxIsoTimestamp(a, b) {
    const ta = typeof a === 'string' ? Date.parse(a) : Number.NaN;
    const tb = typeof b === 'string' ? Date.parse(b) : Number.NaN;
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta >= tb ? a : b;
    if (!Number.isNaN(ta)) return a;
    if (!Number.isNaN(tb)) return b;
    return new Date().toISOString();
}

function mergeThreeWayValue(base, ours, theirs, keyPath) {
    if (deepEqual(ours, theirs)) return { ok: true, value: structuredClone(ours) };
    if (deepEqual(ours, base)) return { ok: true, value: structuredClone(theirs) };
    if (deepEqual(theirs, base)) return { ok: true, value: structuredClone(ours) };

    if (isPlainObject(ours) && isPlainObject(theirs) && (base === undefined || isPlainObject(base))) {
        const baseObj = isPlainObject(base) ? base : {};
        const merged = {};
        const allKeys = new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(baseObj)]);
        for (const k of allKeys) {
            const hasB = Object.prototype.hasOwnProperty.call(baseObj, k);
            const hasO = Object.prototype.hasOwnProperty.call(ours, k);
            const hasT = Object.prototype.hasOwnProperty.call(theirs, k);
            const childPath = keyPath ? `${keyPath}.${k}` : k;

            if (!hasO && !hasT) continue;
            if (!hasB) {
                if (hasO && !hasT) merged[k] = structuredClone(ours[k]);
                else if (!hasO && hasT) merged[k] = structuredClone(theirs[k]);
                else {
                    const sub = mergeThreeWayValue(undefined, ours[k], theirs[k], childPath);
                    if (!sub.ok) return sub;
                    merged[k] = sub.value;
                }
                continue;
            }
            if (!hasO && hasT) {
                if (deepEqual(theirs[k], baseObj[k])) continue;
                return { ok: false, reason: `delete/modify conflict at ${childPath}` };
            }
            if (hasO && !hasT) {
                if (deepEqual(ours[k], baseObj[k])) continue;
                return { ok: false, reason: `modify/delete conflict at ${childPath}` };
            }
            const sub = mergeThreeWayValue(baseObj[k], ours[k], theirs[k], childPath);
            if (!sub.ok) return sub;
            merged[k] = sub.value;
        }
        return { ok: true, value: merged };
    }

    return { ok: false, reason: `concurrent conflicting edits at ${keyPath || '<root>'}` };
}

/**
 * Merge a single MetadataSync entity record across base/ours(next)/theirs(main).
 *
 * Critical MetadataSync `--incremental` invariant:
 *   `mj sync push --incremental` skips a record when `record.sync.checksum` matches the current
 *   fields on disk. Therefore:
 *     - If ONLY `theirs` (main, just released) changed semantically -> take `theirs` verbatim
 *       (its `sync` reflects the released DB).
 *     - If ONLY `ours` (next) changed semantically -> take `ours` verbatim (preserving whether
 *       `ours` is still dirty/unpushed vs already synced, and keeping any `fields.sync` untouched!).
 *     - If BOTH sides converged to identical semantic content -> regenerate authoritative checksum
 *       with max timestamp.
 *     - If BOTH sides made disjoint semantic edits -> merge both cleanly and keep `theirs.sync`
 *       (last released DB checksum) when `syncStrategy === 'preserve-dirty'` (default), so the
 *       next `mj sync push --incremental` is GUARANTEED to detect the unpushed `next` edits and
 *       push them! Callers that explicitly want freshly computed checksums pass
 *       `syncStrategy: 'regenerate'`.
 */
function hasDeleteRecordFlag(record) {
    if (!isPlainObject(record)) return false;
    return record.deleteRecord === true || (isPlainObject(record.deleteRecord) && record.deleteRecord.delete === true);
}

function mergeRecord(baseRec, oursRec, theirsRec, keyPath, checksumOpts) {
    const bCmp = baseRec ? stripRecordSyncForCompare(baseRec) : undefined;
    const oCmp = oursRec ? stripRecordSyncForCompare(oursRec) : undefined;
    const tCmp = theirsRec ? stripRecordSyncForCompare(theirsRec) : undefined;

    // Fail closed if one side marks deleteRecord while the other side semantically modifies the record.
    const bDel = hasDeleteRecordFlag(baseRec);
    const oDel = hasDeleteRecordFlag(oursRec);
    const tDel = hasDeleteRecordFlag(theirsRec);
    if (oDel !== tDel) {
        if (oDel && !bDel && bCmp !== undefined && !deepEqual(tCmp, bCmp)) {
            return { ok: false, reason: `deleteRecord on next conflicts with semantic edit on main at ${keyPath}` };
        }
        if (tDel && !bDel && bCmp !== undefined && !deepEqual(oCmp, bCmp)) {
            return { ok: false, reason: `semantic edit on next conflicts with deleteRecord on main at ${keyPath}` };
        }
    }

    // Fast path 0: concurrent identical add (only sync or primaryKey UUID case differed)
    if (bCmp === undefined && deepEqual(oCmp, tCmp)) {
        return { ok: true, value: structuredClone(theirsRec) };
    }
    // Fast path 1: neither side changed semantically (only sync timestamps/checksums or UUID case differed)
    if (bCmp !== undefined && deepEqual(oCmp, bCmp) && deepEqual(tCmp, bCmp)) {
        return { ok: true, value: structuredClone(theirsRec) };
    }
    // Fast path 2: only `theirs` (main) changed semantically
    if (bCmp !== undefined && deepEqual(oCmp, bCmp) && !deepEqual(tCmp, bCmp)) {
        return { ok: true, value: structuredClone(theirsRec) };
    }
    // Fast path 3: only `ours` (next) changed semantically (`main` only bumped `sync`)
    if (bCmp !== undefined && deepEqual(tCmp, bCmp) && !deepEqual(oCmp, bCmp)) {
        const kept = structuredClone(oursRec);
        // If ours had a dirty/missing sync relative to main's newly pushed base, keep theirs.sync
        // when ours hadn't been pushed yet, or keep ours.sync verbatim so dirty records stay dirty!
        if (!kept.sync && theirsRec?.sync) {
            kept.sync = structuredClone(theirsRec.sync);
        }
        return { ok: true, value: kept };
    }

    // Both sides changed semantically (or both added the same record key):
    // Strip ONLY top-level `sync` and `relatedEntities` (preserving `fields.sync` and child `sync`!)
    const stripTopAndRel = (rec) => {
        if (!isPlainObject(rec)) return rec;
        const copy = stripTopLevelSync(rec);
        delete copy.relatedEntities;
        if (isPlainObject(copy.primaryKey) && Object.keys(copy.primaryKey).length > 0) {
            copy.primaryKey = normalizePrimaryKeyForIdentity(copy.primaryKey);
        }
        return copy;
    };

    const mergedTop = mergeThreeWayValue(
        stripTopAndRel(baseRec),
        stripTopAndRel(oursRec),
        stripTopAndRel(theirsRec),
        keyPath
    );
    if (!mergedTop.ok) return mergedTop;
    const result = mergedTop.value;

    // Pass ORIGINAL (un-stripped!) relatedEntities arrays so child records preserve their own `sync`!
    const baseRel = baseRec?.relatedEntities;
    const oursRel = oursRec?.relatedEntities;
    const theirsRel = theirsRec?.relatedEntities;
    if (baseRel !== undefined || oursRel !== undefined || theirsRel !== undefined) {
        const relResult = mergeRelatedEntities(baseRel, oursRel, theirsRel, `${keyPath}.relatedEntities`, checksumOpts);
        if (!relResult.ok) return relResult;
        if (relResult.value !== undefined) {
            result.relatedEntities = relResult.value;
        }
    }

    // Reconstruct top-level `sync` block cleanly
    const hasSync = isPlainObject(oursRec?.sync) || isPlainObject(theirsRec?.sync) || isPlainObject(baseRec?.sync);
    if (hasSync) {
        // Even when both branches converged to the same unpushed semantic edit,
        // keep main's released sync block under `preserve-dirty` so `mj sync push --incremental`
        // never silently skips pushing that edit to the database.
        const strategy = checksumOpts.syncStrategy ?? 'preserve-dirty';
        if (strategy === 'regenerate') {
            const cs = computeMetadataRecordChecksum(result, checksumOpts);
            if (!cs.ok) return cs;
            result.sync = {
                lastModified: maxIsoTimestamp(oursRec?.sync?.lastModified, theirsRec?.sync?.lastModified),
                checksum: cs.checksum,
            };
        } else {
            // Preserve the last released DB checksum (`theirs.sync`, or `base.sync`/`ours.sync` fallback)
            // so `mj sync push --incremental` sees the checksum mismatch and pushes the merged record!
            const releasedSync = theirsRec?.sync ?? baseRec?.sync ?? oursRec?.sync;
            result.sync = structuredClone(releasedSync);
        }
    }

    return { ok: true, value: result };
}

function mergeRelatedEntities(baseRel, oursRel, theirsRel, keyPath, checksumOpts) {
    if (deepEqual(oursRel, theirsRel)) return { ok: true, value: structuredClone(oursRel) };
    if (deepEqual(oursRel, baseRel)) return { ok: true, value: structuredClone(theirsRel) };
    if (deepEqual(theirsRel, baseRel)) return { ok: true, value: structuredClone(oursRel) };

    const bObj = isPlainObject(baseRel) ? baseRel : {};
    const oObj = isPlainObject(oursRel) ? oursRel : {};
    const tObj = isPlainObject(theirsRel) ? theirsRel : {};
    if ((oursRel !== undefined && !isPlainObject(oursRel)) || (theirsRel !== undefined && !isPlainObject(theirsRel))) {
        return { ok: false, reason: `non-object relatedEntities at ${keyPath}` };
    }

    const keys = new Set([...Object.keys(oObj), ...Object.keys(tObj), ...Object.keys(bObj)]);
    const merged = {};
    for (const relName of keys) {
        const bArr = bObj[relName];
        const oArr = oObj[relName];
        const tArr = tObj[relName];
        if (oArr === undefined && tArr === undefined) continue;
        if (bArr !== undefined && oArr === undefined && deepEqual(tArr, bArr)) continue;
        if (bArr !== undefined && tArr === undefined && deepEqual(oArr, bArr)) continue;
        if (!Array.isArray(oArr ?? []) || !Array.isArray(tArr ?? []) || !Array.isArray(bArr ?? [])) {
            return { ok: false, reason: `relatedEntities.${relName} is not an array at ${keyPath}` };
        }
        const sub = mergeRecordArray(bArr ?? [], oArr ?? [], tArr ?? [], `${keyPath}[${relName}]`, checksumOpts);
        if (!sub.ok) return sub;
        merged[relName] = sub.value;
    }
    return { ok: true, value: merged };
}

function indexRecords(records, label) {
    const map = new Map();
    const order = [];
    for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        const key = recordIdentityKey(rec);
        if (!key) {
            return { ok: false, reason: `${label}[${i}] has no primaryKey or unique fields.Name` };
        }
        if (map.has(key)) {
            return { ok: false, reason: `duplicate record key ${key} in ${label}` };
        }
        map.set(key, rec);
        order.push(key);
    }
    return { ok: true, map, order };
}

function mergeRecordArray(baseArr, oursArr, theirsArr, keyPath, checksumOpts) {
    const bIdx = indexRecords(baseArr, `${keyPath}(base)`);
    if (!bIdx.ok) return bIdx;
    const oIdx = indexRecords(oursArr, `${keyPath}(ours)`);
    if (!oIdx.ok) return oIdx;
    const tIdx = indexRecords(theirsArr, `${keyPath}(theirs)`);
    if (!tIdx.ok) return tIdx;

    // Refuse if both sides independently added a record with the same fields.Name
    // under different identity keys (e.g. one side generated a primaryKey UUID and the other didn't)
    const addedOnlyOursNames = new Map();
    for (const k of oIdx.order) {
        if (!bIdx.map.has(k) && !tIdx.map.has(k)) {
            const nm = normalizedRecordName(oIdx.map.get(k));
            if (nm) addedOnlyOursNames.set(nm, k);
        }
    }
    for (const k of tIdx.order) {
        if (!bIdx.map.has(k) && !oIdx.map.has(k)) {
            const nm = normalizedRecordName(tIdx.map.get(k));
            if (nm && addedOnlyOursNames.has(nm)) {
                return {
                    ok: false,
                    reason: `duplicate record added on both sides with matching fields.Name "${tIdx.map.get(k).fields.Name}" but different keys (${addedOnlyOursNames.get(nm)} vs ${k})`,
                };
            }
        }
    }

    const orderedKeys = [];
    const seen = new Set();
    for (const k of oIdx.order) {
        orderedKeys.push(k);
        seen.add(k);
    }
    for (const k of tIdx.order) {
        if (!seen.has(k)) {
            orderedKeys.push(k);
            seen.add(k);
        }
    }

    const merged = [];
    for (const k of orderedKeys) {
        const bRec = bIdx.map.get(k);
        const oRec = oIdx.map.get(k);
        const tRec = tIdx.map.get(k);

        if (bRec === undefined) {
            if (oRec !== undefined && tRec === undefined) {
                merged.push(structuredClone(oRec));
            } else if (oRec === undefined && tRec !== undefined) {
                merged.push(structuredClone(tRec));
            } else {
                // Both sides independently added a record with the same identity key.
                // Only auto-merge when both sides added semantically identical content; otherwise fail closed.
                if (!deepEqual(stripRecordSyncForCompare(oRec), stripRecordSyncForCompare(tRec))) {
                    return {
                        ok: false,
                        reason: `concurrent add of record ${k} with differing content at ${keyPath}`,
                    };
                }
                const res = mergeRecord(undefined, oRec, tRec, `${keyPath}<${k}>`, checksumOpts);
                if (!res.ok) return res;
                merged.push(res.value);
            }
            continue;
        }

        if (oRec === undefined && tRec !== undefined) {
            if (deepEqual(stripRecordSyncForCompare(tRec), stripRecordSyncForCompare(bRec))) continue;
            return { ok: false, reason: `record ${k} deleted on next but modified on main` };
        }
        if (oRec !== undefined && tRec === undefined) {
            if (deepEqual(stripRecordSyncForCompare(oRec), stripRecordSyncForCompare(bRec))) continue;
            return { ok: false, reason: `record ${k} modified on next but deleted on main` };
        }
        if (oRec === undefined && tRec === undefined) continue;

        const res = mergeRecord(bRec, oRec, tRec, `${keyPath}<${k}>`, checksumOpts);
        if (!res.ok) return res;
        merged.push(res.value);
    }

    return { ok: true, value: merged };
}

export function analyzeMetadataJsonConflict({
    base,
    ours,
    theirs,
    filePath = '',
    readDiskFile = defaultReadDiskFile,
    syncStrategy = 'preserve-dirty',
}) {
    let baseJson;
    let oursJson;
    let theirsJson;
    try {
        baseJson = JSON.parse(base);
        oursJson = JSON.parse(ours);
        theirsJson = JSON.parse(theirs);
    } catch (error) {
        return { resolvable: false, reason: `a side is not valid JSON (${error.message})` };
    }

    const entityDir = filePath ? path.dirname(filePath) : null;
    const checksumOpts = { entityDir, readDiskFile, syncStrategy };

    let merged;
    let recordsMerged = 0;

    if (Array.isArray(baseJson) && Array.isArray(oursJson) && Array.isArray(theirsJson)) {
        const res = mergeRecordArray(baseJson, oursJson, theirsJson, filePath || 'records', checksumOpts);
        if (!res.ok) return { resolvable: false, reason: res.reason };
        merged = res.value;
        recordsMerged = merged.length;
    } else if (isPlainObject(baseJson) && isPlainObject(oursJson) && isPlainObject(theirsJson)) {
        const isRecordObj = isPlainObject(baseJson.fields) || isPlainObject(oursJson.fields) || isPlainObject(theirsJson.fields);
        if (!isRecordObj) {
            return { resolvable: false, reason: 'JSON object is not a MetadataSync entity record' };
        }
        const res = mergeRecord(baseJson, oursJson, theirsJson, filePath || 'record', checksumOpts);
        if (!res.ok) return { resolvable: false, reason: res.reason };
        merged = res.value;
        recordsMerged = 1;
    } else {
        return { resolvable: false, reason: 'conflicting top-level JSON types across merge sides' };
    }

    // Match the first indented non-whitespace token (e.g. `  {` in an array file), not the first quoted key at depth 2.
    const indent = /^([ \t]+)\S/m.exec(ours)?.[1] ?? '  ';
    const content = JSON.stringify(merged, null, indent) + (ours.endsWith('\n') || ours === '' ? '\n' : '');
    return { resolvable: true, content, recordsMerged };
}

function defaultReadDiskFile(fullPath) {
    try {
        return fs.readFileSync(fullPath, 'utf8');
    } catch {
        return null;
    }
}

// --- package.json manifest conflict resolution ------------------------------------------

function versionEntries(manifest) {
    const entries = new Map();
    if (typeof manifest.version === 'string') entries.set('version', manifest.version);
    for (const section of DEPENDENCY_SECTIONS) {
        const deps = manifest[section];
        if (deps === null || typeof deps !== 'object') continue;
        for (const [name, value] of Object.entries(deps)) {
            if (name.startsWith(INTERNAL_SCOPE) && typeof value === 'string') {
                entries.set(`${section}:${name}`, value);
            }
        }
    }
    return entries;
}

function mapVersionEntries(manifest, pick) {
    const copy = structuredClone(manifest);
    if (typeof copy.version === 'string') copy.version = pick('version', copy.version);
    for (const section of DEPENDENCY_SECTIONS) {
        const deps = copy[section];
        if (deps === null || typeof deps !== 'object') continue;
        for (const [name, value] of Object.entries(deps)) {
            if (name.startsWith(INTERNAL_SCOPE) && typeof value === 'string') {
                deps[name] = pick(`${section}:${name}`, value);
            }
        }
    }
    return copy;
}

export function analyzeManifestConflict({ base, ours, theirs }) {
    let baseJson;
    let oursJson;
    let theirsJson;
    try {
        baseJson = JSON.parse(base);
        oursJson = JSON.parse(ours);
        theirsJson = JSON.parse(theirs);
    } catch (error) {
        return { resolvable: false, reason: `a side is not valid JSON (${error.message})` };
    }

    // What main changed, entry by entry. An entry main added or removed is not a bump.
    const baseVersions = versionEntries(baseJson);
    const theirVersions = versionEntries(theirsJson);
    const bumps = [];
    for (const [key, value] of theirVersions) {
        if (!baseVersions.has(key)) {
            return { resolvable: false, reason: `main added ${key}` };
        }
        if (baseVersions.get(key) !== value) bumps.push({ key, from: baseVersions.get(key), to: value });
    }
    for (const key of baseVersions.keys()) {
        if (!theirVersions.has(key)) return { resolvable: false, reason: `main removed ${key}` };
    }

    // Main's side with its version moves undone must be the merge base exactly — same
    // fields, same values, same key order. Anything else is a real change on main.
    const theirsUnbumped = mapVersionEntries(theirsJson, (key) => baseVersions.get(key));
    if (JSON.stringify(theirsUnbumped) !== JSON.stringify(baseJson)) {
        return { resolvable: false, reason: 'main changed more than version strings' };
    }
    if (bumps.length === 0) {
        return { resolvable: false, reason: 'main changed no version strings' };
    }

    const targets = new Set(bumps.map((b) => b.to));
    if (targets.size !== 1) {
        return {
            resolvable: false,
            reason: `main moved versions to more than one value (${[...targets].join(', ')})`,
        };
    }
    const [releaseVersion] = targets;
    const oldVersions = new Set(bumps.map((b) => b.from));

    const resolved = mapVersionEntries(oursJson, (_key, value) =>
        oldVersions.has(value) ? releaseVersion : value
    );

    const stale = findStaleVersions(resolved, oldVersions);
    if (stale.length > 0) {
        return { resolvable: false, reason: `still at a pre-release version: ${stale.join(', ')}` };
    }

    return {
        resolvable: true,
        content: serializeLike(ours, resolved, oldVersions, releaseVersion),
        releaseVersion,
        oldVersions: [...oldVersions],
    };
}

export function findStaleVersions(manifest, oldVersions) {
    return [...versionEntries(manifest)]
        .filter(([, value]) => oldVersions.has(value))
        .map(([key, value]) => `${key}@${value}`);
}

function serializeLike(oursText, resolved, oldVersions, releaseVersion) {
    const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    const olds = [...oldVersions].map(escape).join('|');
    const pattern = new RegExp(`("(?:version|${escape(INTERNAL_SCOPE)}[^"]+)"\\s*:\\s*")(${olds})(")`, 'g');
    const edited = oursText.replace(pattern, (_match, prefix, _old, suffix) => `${prefix}${releaseVersion}${suffix}`);
    try {
        if (JSON.stringify(JSON.parse(edited)) === JSON.stringify(resolved)) return edited;
    } catch {
        // fall through to a full rewrite
    }
    const indent = /^([ \t]+)"/m.exec(oursText)?.[1] ?? '  ';
    return JSON.stringify(resolved, null, indent) + (oursText.endsWith('\n') ? '\n' : '');
}

async function readConflictSides(client, filePath) {
    try {
        const [base, ours, theirs] = await Promise.all(
            [1, 2, 3].map((stage) => client.raw(['show', `:${stage}:${filePath}`]))
        );
        return { base, ours, theirs };
    } catch {
        return null;
    }
}

export async function mergeMainIntoNext(
    client,
    {
        writeFile = defaultWriteFile,
        readDiskFile = defaultReadDiskFile,
        sourceRef = 'origin/main',
        skipFetch = false,
        allowBranch = 'next',
        syncStrategy = 'preserve-dirty',
    } = {}
) {
    const branch = (await client.revparse(['--abbrev-ref', 'HEAD'])).trim();
    if (allowBranch && branch !== allowBranch) {
        throw new Error(`the main -> next back-merge must run on ${allowBranch}, but HEAD is '${branch}'.`);
    }

    if (!skipFetch) {
        await client.fetch('origin', 'main');
    }
    try {
        await client.merge(['--no-edit', sourceRef]);
        return { lockfileConflicted: false, manifestsResolved: [], metadataResolved: [] };
    } catch (mergeError) {
        const status = await client.status();
        const conflicted = status.conflicted ?? [];

        if (conflicted.length === 0) {
            throw new Error(
                `main -> next merge failed with no conflicts to resolve, so there is nothing to ` +
                    `fix up automatically. next is unchanged. Original error: ${mergeError.message}`
            );
        }

        const { unresolvable, manifests, metadataFiles, lockfileConflicted } = classifyMergeConflicts(conflicted);

        // Decide every manifest and metadata file before touching the tree, so a single real
        // conflict aborts the whole merge with nothing half-written.
        const manifestResolutions = [];
        const metadataResolutions = [];
        const reasons = [];

        for (const filePath of manifests) {
            const sides = await readConflictSides(client, filePath);
            const verdict = sides
                ? analyzeManifestConflict(sides)
                : { resolvable: false, reason: 'a side is missing (added or deleted)' };
            if (verdict.resolvable) {
                manifestResolutions.push({ path: filePath, content: verdict.content, releaseVersion: verdict.releaseVersion });
            } else {
                unresolvable.push(filePath);
                reasons.push(`${filePath}: ${verdict.reason}`);
            }
        }

        for (const filePath of metadataFiles) {
            const sides = await readConflictSides(client, filePath);
            const verdict = sides
                ? analyzeMetadataJsonConflict({ ...sides, filePath, readDiskFile, syncStrategy })
                : { resolvable: false, reason: 'a side is missing (added or deleted)' };
            if (verdict.resolvable) {
                metadataResolutions.push({ path: filePath, content: verdict.content, recordsMerged: verdict.recordsMerged });
            } else {
                unresolvable.push(filePath);
                reasons.push(`${filePath}: ${verdict.reason}`);
            }
        }

        if (unresolvable.length > 0) {
            await client.merge(['--abort']);
            const detail = reasons.length > 0 ? ` (${reasons.join('; ')})` : '';
            throw new Error(
                `main -> next back-merge conflicts that are not a lockfile, a version-only ` +
                    `package.json bump, or a clean 3-way metadata JSON merge: ${unresolvable.join(', ')}${detail}. ` +
                    `The merge was aborted and next is unchanged on the remote. The release itself is ` +
                    `already published — only the back-merge is outstanding, so resolve it by hand: ` +
                    `git checkout next && git merge origin/main. Original error: ${mergeError.message}`
            );
        }

        for (const { path: filePath, content, releaseVersion } of manifestResolutions) {
            console.log(`${filePath}: main's side is only the bump to ${releaseVersion}; keeping next's file at that version.`);
            writeFile(filePath, content);
            await client.add(filePath);
        }

        for (const { path: filePath, content, recordsMerged } of metadataResolutions) {
            console.log(`${filePath}: 3-way merged ${recordsMerged} metadata record(s).`);
            writeFile(filePath, content);
            await client.add(filePath);
        }

        if (lockfileConflicted) {
            await client.raw(['checkout', '--ours', '--', LOCKFILE]);
            await client.add(LOCKFILE);
        }
        await client.raw(['commit', '--no-edit']);
        return {
            lockfileConflicted,
            manifestsResolved: manifestResolutions.map((r) => r.path),
            metadataResolved: metadataResolutions.map((r) => r.path),
        };
    }
}

const defaultWriteFile = (filePath, content) => fs.writeFileSync(filePath, content);
const defaultInstall = () => execSync('pnpm install --lockfile-only', { stdio: 'inherit' });

export async function refreshLockfile(client, { required, runInstall = defaultInstall }) {
    console.log(`\nUpdating ${LOCKFILE} with new package versions...`);
    try {
        runInstall();
    } catch (error) {
        if (required) {
            throw new Error(
                `${LOCKFILE} could not be regenerated after a merge conflict, so the tree still holds ` +
                    `the placeholder copy taken from next. Refusing to push it. next is unchanged on the ` +
                    `remote and the release is already published; resolve by hand with ` +
                    `git checkout next && git merge origin/main && pnpm install --lockfile-only. ` +
                    `Original error: ${error.message}`
            );
        }
        console.error(`Error updating ${LOCKFILE}:`, error);
        console.log(
            `Continuing despite the ${LOCKFILE} update error — the merge itself resolved cleanly, ` +
                `so the back-merge is still safe to push.`
        );
        return false;
    }

    const status = await client.status();
    const lockFileModified =
        status.modified.includes(LOCKFILE) || status.not_added.includes(LOCKFILE);
    if (!lockFileModified) {
        console.log(`No changes to ${LOCKFILE} needed`);
        return false;
    }

    const { version } = JSON.parse(fs.readFileSync('packages/MJCore/package.json', 'utf8'));
    await client.add(LOCKFILE);
    await client.commit(
        `chore: Update ${LOCKFILE} with v${version} dependencies\n\n` +
            `Updates @memberjunction/* package versions in lock file after publishing v${version}`
    );
    console.log(`Committed ${LOCKFILE} updates`);
    return true;
}
