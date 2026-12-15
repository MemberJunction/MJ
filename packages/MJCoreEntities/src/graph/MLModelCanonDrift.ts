/**
 * Additive MJ Canon <-> ML Model Semantic Drift Bridge (Project Scale Step 4E).
 *
 * Models published Predictive Studio models (`MJ: ML Models`) as first-class nodes on the
 * MJ Canon graph linked via `Measures` / `Predicts` / `DependsOn` edges to `MJ: Graph Concepts`.
 * When any upstream Canon concept is superseded or gains a newer `EffectiveFrom` date after the
 * model's `TrainedAt` timestamp, flags `DefinitionDrifted = true` and emits a structured
 * challenger-retrain signal BEFORE statistical drift is even observable.
 *
 * Strictly additive: does not modify `CoreVisibilityRules` (5c), `GraphPermissionProvider`,
 * `RenderCanonDocument`, or any existing Betty graph contracts.
 */

export type ModelConceptLinkKind = 'Measures' | 'Predicts' | 'DependsOn';

export interface ModelConceptLink {
    ModelID: string;
    ModelName: string;
    ModelVersion: number;
    PipelineID: string;
    TrainedAt: string | Date;
    ConceptID: string;
    ConceptName: string;
    LinkKind: ModelConceptLinkKind;
}

export interface CanonConceptVersionState {
    ConceptID: string;
    ConceptName: string;
    EffectiveFrom: string | Date | null;
    SupersededAt?: string | Date | null;
    SupersededByConceptID?: string | null;
    SupersededByConceptName?: string | null;
    Status: 'Approved' | 'Superseded' | 'Deprecated' | 'Proposed';
}

export interface DriftedConceptReference {
    ConceptID: string;
    ConceptName: string;
    LinkKind: ModelConceptLinkKind;
    Reason: 'superseded' | 'effective-date-newer-than-training';
    ChangedAt: string;
    SupersededByConceptName?: string | null;
}

export interface ModelCanonDriftEvaluation {
    ModelID: string;
    ModelName: string;
    ModelVersion: number;
    PipelineID: string;
    TrainedAt: string;
    DefinitionDrifted: boolean;
    DriftedConcepts: DriftedConceptReference[];
    RecommendedAction: 'none' | 'retrain-challenger-at-cutover';
    CutoverDate: string | null;
    Summary: string;
}

function toTimestampMs(value: string | Date | null | undefined): number | null {
    if (value == null) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(ms) ? ms : null;
}

function toIso(ms: number): string {
    return new Date(ms).toISOString();
}

/**
 * Evaluates semantic drift for every linked ML Model against current MJ Canon concept versions.
 */
export function EvaluateMLModelCanonDrift(
    links: readonly ModelConceptLink[],
    concepts: readonly CanonConceptVersionState[],
): ModelCanonDriftEvaluation[] {
    const conceptById = new Map(concepts.map((c) => [c.ConceptID.toLowerCase(), c]));
    const byModel = new Map<string, ModelConceptLink[]>();
    for (const link of links) {
        const key = link.ModelID.toLowerCase();
        const list = byModel.get(key);
        if (list) list.push(link);
        else byModel.set(key, [link]);
    }

    const results: ModelCanonDriftEvaluation[] = [];
    for (const modelLinks of byModel.values()) {
        const head = modelLinks[0];
        const trainedMs = toTimestampMs(head.TrainedAt) ?? 0;
        const drifted: DriftedConceptReference[] = [];
        let latestChangeMs: number | null = null;

        for (const link of modelLinks) {
            const concept = conceptById.get(link.ConceptID.toLowerCase());
            if (!concept) continue;

            const supersededMs = toTimestampMs(concept.SupersededAt);
            const effMs = toTimestampMs(concept.EffectiveFrom);

            if (concept.Status === 'Superseded' || concept.Status === 'Deprecated' || concept.SupersededByConceptID) {
                const changeMs = supersededMs ?? effMs ?? Date.now();
                if (latestChangeMs == null || changeMs > latestChangeMs) latestChangeMs = changeMs;
                drifted.push({
                    ConceptID: concept.ConceptID,
                    ConceptName: concept.ConceptName,
                    LinkKind: link.LinkKind,
                    Reason: 'superseded',
                    ChangedAt: toIso(changeMs),
                    SupersededByConceptName: concept.SupersededByConceptName ?? null,
                });
            } else if (concept.Status === 'Approved' && effMs != null && effMs > trainedMs) {
                if (latestChangeMs == null || effMs > latestChangeMs) latestChangeMs = effMs;
                drifted.push({
                    ConceptID: concept.ConceptID,
                    ConceptName: concept.ConceptName,
                    LinkKind: link.LinkKind,
                    Reason: 'effective-date-newer-than-training',
                    ChangedAt: toIso(effMs),
                });
            }
        }

        const isDrifted = drifted.length > 0;
        const cutoverIso = latestChangeMs != null ? toIso(latestChangeMs) : null;
        results.push({
            ModelID: head.ModelID,
            ModelName: head.ModelName,
            ModelVersion: head.ModelVersion,
            PipelineID: head.PipelineID,
            TrainedAt: toIso(trainedMs),
            DefinitionDrifted: isDrifted,
            DriftedConcepts: drifted,
            RecommendedAction: isDrifted ? 'retrain-challenger-at-cutover' : 'none',
            CutoverDate: cutoverIso,
            Summary: isDrifted
                ? `Model "${head.ModelName} v${head.ModelVersion}" has Canon semantic drift on ${drifted.map((d) => d.ConceptName).join(', ')}; retrain challenger at cutover ${cutoverIso}.`
                : `Model "${head.ModelName} v${head.ModelVersion}" is aligned with current MJ Canon definitions.`,
        });
    }

    return results.sort((a, b) => Number(b.DefinitionDrifted) - Number(a.DefinitionDrifted) || a.ModelName.localeCompare(b.ModelName));
}
