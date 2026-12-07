/**
 * @fileoverview Decision C15 / A55 / A69 / Finding 1258 helpers evaluating `MJ: Record Changes`
 * audit rows for:
 * - `MJ: AI Agent Learning Cycle Proposals`
 * - `MJ: AI Agent Learning Cycle Proposal Sources`
 * - `MJ: Graph Contradiction Sweep Verdicts`
 *
 * Extracted from `GraphRecordChangesReadSecurityHook.ts` to keep each module focused and compact
 * while sharing the authoritative visibility evaluators in `CanonProposalAndContextReadSecurityHooks`
 * and `GraphContradictionSweepVerdictGuards`.
 *
 * Every entity evaluates the **stricter of live DB state and historical `FullRecordJSON` /
 * `ChangesJSON` snapshots** (`Drop` > A69 `RedactRecordChangeRowByAllowList` > strip virtual names >
 * `Keep`) and fails closed on parse errors or failed lookups.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    FormatVisibilityNodeKey,
    type IMetadataProvider,
    LogError,
    ResolveVisibility,
    RunView,
    type RunViewParams,
    type UserInfo,
    type VisibilityNodeRef,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    CONTRADICTION_SWEEP_VERDICTS_ENTITY,
    LoadCoreVisibilityRules,
} from '@memberjunction/core-entities';
import {
    type DetailedProposalRowDecision,
    type DetailedProposalSourceRowDecision,
    EvaluateProposalRowsDetailedForRecordChanges,
    EvaluateProposalSourceRowsDetailedForRecordChanges,
    LEARNING_CYCLE_PROPOSALS_ENTITY,
    LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
    PROPOSAL_REQUIRED_FIELDS,
    PROPOSAL_SOURCE_REQUIRED_FIELDS,
} from './CanonProposalAndContextReadSecurityHooks';
import { ResolveCallerReadablePromptRunIds } from './GraphContradictionSweepVerdictGuards.server';
import { ReadJsonFieldCaseInsensitive, ReadRecordChangeRowField } from './GraphRecordChangePayloadHelpers';
import { QuoteSqlColumnForProvider } from './ProtectedEntityReadHookHelper';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const VERDICT_SECURITY_FIELDS = ['ID', 'GraphID', 'ConceptAID', 'ConceptBID', 'PromptRunID'] as const;

export interface ProposalRelatedRecordChangeInput {
    readonly RowIndex: number;
    readonly EntityName: string;
    readonly RecordId: string | null;
    readonly RawRow: unknown;
}

export interface ProposalRelatedRecordChangeEvaluation {
    readonly Denied: Set<number>;
    readonly Redacted: Set<number>;
    readonly StripAppliedConceptFromPayload: Set<number>;
}

interface ParsedChangeSnapshots {
    readonly ParseError: boolean;
    readonly FullState: Record<string, unknown> | null;
    readonly ChangeOldState: Record<string, unknown> | null;
    readonly ChangeNewState: Record<string, unknown> | null;
}

function parseJsonObjectStrictly(raw: unknown, label: string): { readonly Obj: Record<string, unknown> | null; readonly ParseError: boolean } {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return { Obj: null, ParseError: false };
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            LogError(`GraphRecordChangesReadSecurityHook: non-object JSON in ${label}; failing closed.`);
            return { Obj: null, ParseError: true };
        }
        return { Obj: parsed as Record<string, unknown>, ParseError: false };
    } catch (err: unknown) {
        LogError(
            `GraphRecordChangesReadSecurityHook: failed parsing ${label}; failing closed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return { Obj: null, ParseError: true };
    }
}

function extractSnapshotsFromChangeRow(
    rawRow: unknown,
    recordId: string | null,
    fields: readonly string[],
): ParsedChangeSnapshots {
    const rawFull = ReadRecordChangeRowField(rawRow, 'FullRecordJSON');
    const rawChanges = ReadRecordChangeRowField(rawRow, 'ChangesJSON');
    const fullRes = parseJsonObjectStrictly(rawFull, 'FullRecordJSON');
    const changesRes = parseJsonObjectStrictly(rawChanges, 'ChangesJSON');
    if (fullRes.ParseError || changesRes.ParseError) {
        return { ParseError: true, FullState: null, ChangeOldState: null, ChangeNewState: null };
    }

    const projectFromObj = (source: Record<string, unknown>): Record<string, unknown> => {
        const projected: Record<string, unknown> = {};
        for (const f of fields) {
            const val = ReadJsonFieldCaseInsensitive(source, f.toLowerCase());
            if (val !== undefined) {
                projected[f] = val;
            }
        }
        if (projected['ID'] == null && recordId) {
            projected['ID'] = recordId;
        }
        return projected;
    };

    const fullState = fullRes.Obj ? projectFromObj(fullRes.Obj) : null;
    let changeOldState: Record<string, unknown> | null = null;
    let changeNewState: Record<string, unknown> | null = null;
    if (changesRes.Obj) {
        const oldPatch: Record<string, unknown> = {};
        const newPatch: Record<string, unknown> = {};
        let hasDelta = false;
        for (const f of fields) {
            const entry = ReadJsonFieldCaseInsensitive(changesRes.Obj, f.toLowerCase());
            if (entry === undefined) {
                continue;
            }
            if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                const delta = entry as Record<string, unknown>;
                const oldVal = ReadJsonFieldCaseInsensitive(delta, 'oldvalue');
                const newVal = ReadJsonFieldCaseInsensitive(delta, 'newvalue');
                if (oldVal !== undefined) {
                    oldPatch[f] = oldVal;
                    hasDelta = true;
                }
                if (newVal !== undefined) {
                    newPatch[f] = newVal;
                    hasDelta = true;
                }
            } else {
                oldPatch[f] = entry;
                newPatch[f] = entry;
                hasDelta = true;
            }
        }
        if (hasDelta) {
            changeOldState = { ...(fullState ?? {}), ...oldPatch };
            changeNewState = { ...(fullState ?? {}), ...newPatch };
            if (changeOldState['ID'] == null && recordId) changeOldState['ID'] = recordId;
            if (changeNewState['ID'] == null && recordId) changeNewState['ID'] = recordId;
        }
    }

    return { ParseError: false, FullState: fullState, ChangeOldState: changeOldState, ChangeNewState: changeNewState };
}

function buildOverlaySnapshotStates(
    liveRow: Record<string, unknown> | undefined,
    snaps: ParsedChangeSnapshots,
    recordId: string | null,
): Record<string, unknown>[] {
    const base = snaps.FullState ?? liveRow ?? {};
    const states: Record<string, unknown>[] = [];
    if (liveRow) {
        states.push(liveRow);
    }
    if (snaps.FullState) {
        states.push({ ...(liveRow ?? {}), ...snaps.FullState, ...(snaps.FullState['ID'] ? {} : recordId ? { ID: recordId } : {}) });
    }
    if (snaps.ChangeOldState) {
        states.push({ ...base, ...snaps.ChangeOldState, ...(recordId ? { ID: snaps.ChangeOldState['ID'] ?? recordId } : {}) });
    }
    if (snaps.ChangeNewState) {
        states.push({ ...base, ...snaps.ChangeNewState, ...(recordId ? { ID: snaps.ChangeNewState['ID'] ?? recordId } : {}) });
    }
    return states;
}

async function lookupLiveRowsByRecordIds(
    entityName: string,
    recordIds: readonly string[],
    fields: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<{ readonly Ok: boolean; readonly RowsById: UUIDMap<Record<string, unknown>> }> {
    const out = new UUIDMap<Record<string, unknown>>();
    const unique = Array.from(new UUIDSet(recordIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0 || !provider.EntityByName?.(entityName)) {
        return { Ok: true, RowsById: out };
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
    const params: RunViewParams = {
        EntityName: entityName,
        ExtraFilter: `${QuoteSqlColumnForProvider(provider, 'ID')} IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        Fields: [...fields],
        ResultType: 'simple',
        IgnoreMaxRows: true,
        BypassCache: true,
    };
    markInternal(params);
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(`GraphRecordChangesReadSecurityHook: live lookup on '${entityName}' failed; failing closed: ${res.ErrorMessage ?? 'unknown error'}`);
            return { Ok: false, RowsById: out };
        }
        for (const row of res.Results) {
            const id = typeof row['ID'] === 'string' ? row['ID'].trim() : '';
            if (id) {
                out.Set(id, row);
            }
        }
        return { Ok: true, RowsById: out };
    } catch (err: unknown) {
        LogError(
            `GraphRecordChangesReadSecurityHook: live lookup on '${entityName}' threw; failing closed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return { Ok: false, RowsById: out };
    }
}

/**
 * Strips the virtual `AppliedGraphConcept` display field from `FullRecordJSON` / `ChangesJSON`
 * (and clears `ChangesDescription` if present in diffs) for A38 deleted/retracted non-contradiction
 * proposal change rows (Decision C15 / Finding 465).
 */
export function StripAppliedGraphConceptFromRecordChangePayload(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    const stripField = (raw: unknown): { readonly Value: string | null; readonly HadKey: boolean; readonly Failed: boolean } => {
        if (typeof raw !== 'string' || raw.trim().length === 0) {
            return { Value: typeof raw === 'string' ? raw : null, HadKey: false, Failed: false };
        }
        const parsed = parseJsonObjectStrictly(raw, 'proposal record change payload');
        if (parsed.ParseError || !parsed.Obj) {
            return { Value: null, HadKey: false, Failed: true };
        }
        const copy: Record<string, unknown> = { ...parsed.Obj };
        let hadKey = false;
        for (const k of Object.keys(copy)) {
            if (k.trim().toLowerCase() === 'appliedgraphconcept') {
                delete copy[k];
                hadKey = true;
            }
        }
        return { Value: hadKey ? JSON.stringify(copy) : raw, HadKey: hadKey, Failed: false };
    };

    const fullRes = stripField(ReadRecordChangeRowField(row, 'FullRecordJSON'));
    const changesRes = stripField(ReadRecordChangeRowField(row, 'ChangesJSON'));
    const nullBoth = fullRes.Failed || changesRes.Failed;
    const nextFull = nullBoth ? null : fullRes.Value;
    const nextChanges = nullBoth ? null : changesRes.Value;
    const clearDesc = nullBoth || changesRes.HadKey;

    if (row instanceof BaseEntity) {
        const fullField = row.GetFieldByName('FullRecordJSON');
        if (fullField && fullField.Value !== nextFull) {
            fullField.Value = nextFull;
            fullField.ResetOldValue();
        }
        const changesField = row.GetFieldByName('ChangesJSON');
        if (changesField && changesField.Value !== nextChanges) {
            changesField.Value = nextChanges;
            changesField.ResetOldValue();
        }
        if (clearDesc) {
            const descField = row.GetFieldByName('ChangesDescription');
            if (descField && descField.Value != null) {
                descField.Value = null;
                descField.ResetOldValue();
            }
        }
        return row;
    }

    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const key of Object.keys(copy)) {
        const lower = key.trim().toLowerCase();
        if (lower === 'fullrecordjson') {
            copy[key] = nextFull;
        } else if (lower === 'changesjson') {
            copy[key] = nextChanges;
        } else if (clearDesc && lower === 'changesdescription') {
            copy[key] = null;
        }
    }
    return copy;
}

/**
 * Evaluates `MJ: Record Changes` rows targeting `MJ: AI Agent Learning Cycle Proposals`,
 * `MJ: AI Agent Learning Cycle Proposal Sources`, and `MJ: Graph Contradiction Sweep Verdicts`
 * for Decision C15 / Q5 / Finding 1258.
 */
export async function EvaluateProposalAndVerdictRecordChangeRows(
    items: readonly ProposalRelatedRecordChangeInput[],
    canReadGraph: (graphId: string) => boolean | Promise<boolean>,
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<ProposalRelatedRecordChangeEvaluation> {
    const denied = new Set<number>();
    const redacted = new Set<number>();
    const stripAppliedConcept = new Set<number>();

    if (items.length === 0) {
        return { Denied: denied, Redacted: redacted, StripAppliedConceptFromPayload: stripAppliedConcept };
    }

    const proposalItems: ProposalRelatedRecordChangeInput[] = [];
    const sourceItems: ProposalRelatedRecordChangeInput[] = [];
    const verdictItems: ProposalRelatedRecordChangeInput[] = [];

    for (const item of items) {
        if (item.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
            proposalItems.push(item);
        } else if (item.EntityName === LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY) {
            sourceItems.push(item);
        } else if (item.EntityName === CONTRADICTION_SWEEP_VERDICTS_ENTITY) {
            verdictItems.push(item);
        }
    }

    const [liveProposals, liveSources, liveVerdicts] = await Promise.all([
        lookupLiveRowsByRecordIds(
            LEARNING_CYCLE_PROPOSALS_ENTITY,
            proposalItems.map((i) => i.RecordId).filter((id): id is string => Boolean(id)),
            PROPOSAL_REQUIRED_FIELDS,
            user,
            provider,
            markInternal,
        ),
        lookupLiveRowsByRecordIds(
            LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
            sourceItems.map((i) => i.RecordId).filter((id): id is string => Boolean(id)),
            PROPOSAL_SOURCE_REQUIRED_FIELDS,
            user,
            provider,
            markInternal,
        ),
        lookupLiveRowsByRecordIds(
            CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            verdictItems.map((i) => i.RecordId).filter((id): id is string => Boolean(id)),
            VERDICT_SECURITY_FIELDS,
            user,
            provider,
            markInternal,
        ),
    ]);

    await Promise.all([
        evaluateProposalChangeRows(proposalItems, liveProposals, denied, redacted, stripAppliedConcept, user, provider, markInternal),
        evaluateProposalSourceChangeRows(sourceItems, liveSources, denied, redacted, user, provider, markInternal),
        evaluateVerdictChangeRows(verdictItems, liveVerdicts, canReadGraph, denied, redacted, user, provider, markInternal),
    ]);

    return { Denied: denied, Redacted: redacted, StripAppliedConceptFromPayload: stripAppliedConcept };
}

async function evaluateProposalChangeRows(
    items: readonly ProposalRelatedRecordChangeInput[],
    liveLookup: { readonly Ok: boolean; readonly RowsById: UUIDMap<Record<string, unknown>> },
    denied: Set<number>,
    redacted: Set<number>,
    stripAppliedConcept: Set<number>,
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<void> {
    if (items.length === 0) return;
    if (!liveLookup.Ok) {
        for (const item of items) denied.add(item.RowIndex);
        return;
    }
    const candidateStates: Record<string, unknown>[] = [];
    const sliceRanges: Array<{ readonly RowIndex: number; readonly Start: number; readonly End: number }> = [];

    for (const item of items) {
        const snaps = extractSnapshotsFromChangeRow(item.RawRow, item.RecordId, PROPOSAL_REQUIRED_FIELDS);
        if (snaps.ParseError) {
            denied.add(item.RowIndex);
            continue;
        }
        const liveRow = item.RecordId ? liveLookup.RowsById.Get(item.RecordId) : undefined;
        const states = buildOverlaySnapshotStates(liveRow, snaps, item.RecordId);
        if (states.length === 0) {
            denied.add(item.RowIndex);
            continue;
        }
        const start = candidateStates.length;
        candidateStates.push(...states);
        sliceRanges.push({ RowIndex: item.RowIndex, Start: start, End: candidateStates.length });
    }

    if (candidateStates.length === 0) return;

    let decisions: DetailedProposalRowDecision[];
    try {
        decisions = await EvaluateProposalRowsDetailedForRecordChanges(candidateStates, user, provider, markInternal);
    } catch (err: unknown) {
        LogError(
            `GraphRecordChangesReadSecurityHook: proposal record-change visibility check failed; failing closed: ${err instanceof Error ? err.message : String(err)}`,
        );
        for (const range of sliceRanges) denied.add(range.RowIndex);
        return;
    }

    for (const range of sliceRanges) {
        let shouldDrop = false;
        let shouldRedactA69 = false;
        let shouldStripAppliedConcept = false;
        for (let idx = range.Start; idx < range.End; idx++) {
            const entry = decisions[idx];
            if (!entry || entry.Decision.Action === 'Drop') {
                shouldDrop = true;
                break;
            }
            if (entry.RedactKind === 'a69_contradiction') {
                shouldRedactA69 = true;
            } else if (entry.RedactKind === 'a38_applied_concept_name') {
                shouldStripAppliedConcept = true;
            }
        }
        if (shouldDrop) {
            denied.add(range.RowIndex);
        } else if (shouldRedactA69) {
            redacted.add(range.RowIndex);
        } else if (shouldStripAppliedConcept) {
            stripAppliedConcept.add(range.RowIndex);
        }
    }
}

async function evaluateProposalSourceChangeRows(
    items: readonly ProposalRelatedRecordChangeInput[],
    liveLookup: { readonly Ok: boolean; readonly RowsById: UUIDMap<Record<string, unknown>> },
    denied: Set<number>,
    redacted: Set<number>,
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<void> {
    if (items.length === 0) return;
    if (!liveLookup.Ok) {
        for (const item of items) denied.add(item.RowIndex);
        return;
    }
    const candidateStates: Record<string, unknown>[] = [];
    const sliceRanges: Array<{ readonly RowIndex: number; readonly Start: number; readonly End: number }> = [];

    for (const item of items) {
        const snaps = extractSnapshotsFromChangeRow(item.RawRow, item.RecordId, PROPOSAL_SOURCE_REQUIRED_FIELDS);
        if (snaps.ParseError) {
            denied.add(item.RowIndex);
            continue;
        }
        const liveRow = item.RecordId ? liveLookup.RowsById.Get(item.RecordId) : undefined;
        const states = buildOverlaySnapshotStates(liveRow, snaps, item.RecordId);
        if (states.length === 0) {
            denied.add(item.RowIndex);
            continue;
        }
        const start = candidateStates.length;
        candidateStates.push(...states);
        sliceRanges.push({ RowIndex: item.RowIndex, Start: start, End: candidateStates.length });
    }

    if (candidateStates.length === 0) return;

    try {
        const decisions: DetailedProposalSourceRowDecision[] =
            await EvaluateProposalSourceRowsDetailedForRecordChanges(candidateStates, user, provider, markInternal);
        for (const range of sliceRanges) {
            let shouldDrop = false;
            let shouldRedactA69 = false;
            for (let idx = range.Start; idx < range.End; idx++) {
                const entry = decisions[idx];
                if (!entry || entry.Decision.Action === 'Drop') {
                    shouldDrop = true;
                    break;
                }
                if (entry.RedactKind === 'a69_contradiction') {
                    shouldRedactA69 = true;
                }
            }
            if (shouldDrop) {
                denied.add(range.RowIndex);
            } else if (shouldRedactA69) {
                redacted.add(range.RowIndex);
            }
        }
    } catch (err: unknown) {
        LogError(
            `GraphRecordChangesReadSecurityHook: proposal-source record-change visibility check failed; failing closed: ${err instanceof Error ? err.message : String(err)}`,
        );
        for (const range of sliceRanges) denied.add(range.RowIndex);
    }
}

async function evaluateVerdictChangeRows(
    items: readonly ProposalRelatedRecordChangeInput[],
    liveLookup: { readonly Ok: boolean; readonly RowsById: UUIDMap<Record<string, unknown>> },
    canReadGraph: (graphId: string) => boolean | Promise<boolean>,
    denied: Set<number>,
    redacted: Set<number>,
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<void> {
    if (items.length === 0) return;
    if (!liveLookup.Ok) {
        for (const item of items) denied.add(item.RowIndex);
        return;
    }
    const conceptsEntity = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY);
    if (!conceptsEntity) {
        for (const item of items) denied.add(item.RowIndex);
        return;
    }

    const rowChecks: Array<{
        readonly RowIndex: number;
        readonly ConceptIds: string[];
        readonly PromptRunIds: string[];
    }> = [];
    const allConceptIds = new UUIDSet();
    const allPromptRunIds = new UUIDSet();

    for (const item of items) {
        const snaps = extractSnapshotsFromChangeRow(item.RawRow, item.RecordId, VERDICT_SECURITY_FIELDS);
        if (snaps.ParseError) {
            denied.add(item.RowIndex);
            continue;
        }
        const liveRow = item.RecordId ? liveLookup.RowsById.Get(item.RecordId) : undefined;
        const states = buildOverlaySnapshotStates(liveRow, snaps, item.RecordId);
        if (states.length === 0) {
            denied.add(item.RowIndex);
            continue;
        }
        const graphIds = new UUIDSet();
        const conceptIds = new UUIDSet();
        const promptRunIds = new UUIDSet();
        for (const st of states) {
            const g = typeof st['GraphID'] === 'string' ? st['GraphID'].trim() : '';
            if (g) graphIds.Add(g);
            const cA = typeof st['ConceptAID'] === 'string' ? st['ConceptAID'].trim() : '';
            if (cA) conceptIds.Add(cA);
            const cB = typeof st['ConceptBID'] === 'string' ? st['ConceptBID'].trim() : '';
            if (cB) conceptIds.Add(cB);
            const pr = typeof st['PromptRunID'] === 'string' ? st['PromptRunID'].trim() : '';
            if (pr) promptRunIds.Add(pr);
        }

        let allGraphsReadable = graphIds.Size > 0;
        if (allGraphsReadable) {
            for (const gid of graphIds) {
                if (!(await canReadGraph(gid))) {
                    allGraphsReadable = false;
                    break;
                }
            }
        }
        if (!allGraphsReadable || conceptIds.Size < 2) {
            denied.add(item.RowIndex);
            continue;
        }
        for (const cid of conceptIds) allConceptIds.Add(cid);
        for (const pid of promptRunIds) allPromptRunIds.Add(pid);
        rowChecks.push({
            RowIndex: item.RowIndex,
            ConceptIds: Array.from(conceptIds),
            PromptRunIds: Array.from(promptRunIds),
        });
    }

    if (rowChecks.length === 0) return;

    LoadCoreVisibilityRules();
    const refs: VisibilityNodeRef[] = Array.from(allConceptIds).map((id) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY,
        EntityID: conceptsEntity.ID,
        RecordID: id,
    }));
    const [decisions, promptRunAccess] = await Promise.all([
        ResolveVisibility(refs, user, {
            Provider: provider,
            Caller: 'GraphRecordChangesReadSecurityHook',
        }),
        ResolveCallerReadablePromptRunIds(Array.from(allPromptRunIds), user, provider, markInternal),
    ]);

    const outcomeOf = (id: string) =>
        decisions.get(
            FormatVisibilityNodeKey(
                { EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: conceptsEntity.ID, RecordID: id },
                provider,
            ),
        )?.Outcome;

    for (const check of rowChecks) {
        let hasHidden = false;
        let hasRedacted = false;
        for (const cid of check.ConceptIds) {
            const outcome = outcomeOf(cid);
            if (!outcome || outcome === 'Hidden') {
                hasHidden = true;
                break;
            }
            if (outcome === 'Redacted') {
                hasRedacted = true;
            }
        }
        if (hasHidden) {
            denied.add(check.RowIndex);
            continue;
        }
        const promptRunUnreadable =
            !promptRunAccess.Exempt &&
            check.PromptRunIds.some((pid) => !promptRunAccess.ReadableIds.Has(pid));
        if (hasRedacted || promptRunUnreadable) {
            redacted.add(check.RowIndex);
        }
    }
}
