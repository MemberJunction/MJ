/**
 * @fileoverview User Correction Case Ingestion & Evaluation Set Serialization (D35 / Slice 0.6).
 *
 * Enables a user's correction of an agent's answer to be validated, deduplicated, assigned a
 * canonical question ID, equipped with deterministic Canon-ON/Canon-OFF regression fixtures, and
 * serialized into a per-graph evaluation set without mutating inputs in place.
 *
 * @module @memberjunction/content-pipeline
 */

import { readFile, writeFile } from 'node:fs/promises';
import { UUIDsEqual } from '@memberjunction/global';
import { NormalizeAnswerText } from './AnswerEvalScorer.js';
import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type AddUserCorrectionResult,
    type AnswerEvalQuestion,
    type CandidateAmbiguityStatus,
    type DeterministicModeResponse,
    type EvalSetFileStore,
    type ExpectedAmbiguityBehavior,
    type PerGraphAnswerEvalSet,
    type UserCorrectionInput,
} from './AnswerEvalTypes.js';

/** Padding width for deterministic sequential correction case IDs (e.g., `001`, `002`). */
const CORRECTION_SEQUENCE_PAD_WIDTH = 3; // 3-digit zero-padded sequence keeps IDs human-readable and lexicographically sorted

/** Error thrown when an evaluation set or user correction payload fails schema validation. */
export class InvalidAnswerEvalCaseError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'InvalidAnswerEvalCaseError';
    }
}

/** Default Node filesystem {@link EvalSetFileStore} implementation. */
export const NodeEvalSetFileStore: EvalSetFileStore = {
    async ReadText(filePath: string): Promise<string> {
        return readFile(filePath, 'utf8');
    },
    async WriteText(filePath: string, content: string): Promise<void> {
        await writeFile(filePath, content, 'utf8');
    },
};

/**
 * Validates a {@link PerGraphAnswerEvalSet} structure, ensuring unique question IDs, consistent
 * graph metadata, and valid ambiguity/fact definitions.
 */
export function ValidateAnswerEvalSet(evalSet: PerGraphAnswerEvalSet): void {
    if (evalSet.SchemaVersion !== ANSWER_EVAL_SCHEMA_VERSION) {
        throw new InvalidAnswerEvalCaseError(
            `Expected SchemaVersion '${ANSWER_EVAL_SCHEMA_VERSION}', received '${String(evalSet.SchemaVersion)}'.`,
        );
    }
    if (!evalSet.GraphID.trim() || !evalSet.GraphName.trim()) {
        throw new InvalidAnswerEvalCaseError('Evaluation set must declare non-empty GraphID and GraphName.');
    }

    const seenIds = new Set<string>();
    for (const q of evalSet.Questions) {
        if (!q.QuestionID.trim()) {
            throw new InvalidAnswerEvalCaseError('Every question must have a non-empty QuestionID.');
        }
        if (seenIds.has(q.QuestionID)) {
            throw new InvalidAnswerEvalCaseError(`Duplicate QuestionID '${q.QuestionID}' in graph '${evalSet.GraphName}'.`);
        }
        seenIds.add(q.QuestionID);
        if (!UUIDsEqual(q.GraphID, evalSet.GraphID)) {
            throw new InvalidAnswerEvalCaseError(
                `Question '${q.QuestionID}' GraphID '${q.GraphID}' does not match set GraphID '${evalSet.GraphID}'.`,
            );
        }
        if (!q.QuestionText.trim() || !q.CanonicalAnswer.trim()) {
            throw new InvalidAnswerEvalCaseError(
                `Question '${q.QuestionID}' must have non-empty QuestionText and CanonicalAnswer.`,
            );
        }
        for (const fact of q.RequiredFacts) {
            if (!fact.FactID.trim() || fact.RequiredPhrases.length === 0) {
                throw new InvalidAnswerEvalCaseError(
                    `Question '${q.QuestionID}' fact '${fact.FactID}' must specify at least one required phrase.`,
                );
            }
        }
    }
}

/**
 * Serializes a {@link PerGraphAnswerEvalSet} deterministically with 2-space indentation and a
 * trailing newline for clean git diffs.
 */
export function SerializeAnswerEvalSet(evalSet: PerGraphAnswerEvalSet): string {
    return `${JSON.stringify(evalSet, null, 2)}\n`;
}

/**
 * Pure transformation that validates, deduplicates, assigns a canonical ID, scaffolds deterministic
 * Canon-ON / Canon-OFF fixture responses, and returns a new {@link PerGraphAnswerEvalSet} plus its
 * deterministic JSON serialization.
 */
export function AddUserCorrectionCase(
    evalSet: PerGraphAnswerEvalSet,
    correction: UserCorrectionInput,
): AddUserCorrectionResult {
    ValidateAnswerEvalSet(evalSet);
    validateCorrectionInput(evalSet, correction);

    const normalizedIncomingQuestion = NormalizeAnswerText(correction.QuestionText);
    const existingDuplicate = evalSet.Questions.find(
        (q) => NormalizeAnswerText(q.QuestionText) === normalizedIncomingQuestion,
    );
    if (existingDuplicate) {
        return {
            Added: false,
            Deduplicated: true,
            QuestionID: existingDuplicate.QuestionID,
            UpdatedEvalSet: evalSet,
            AddedCase: existingDuplicate,
            SerializedJson: SerializeAnswerEvalSet(evalSet),
        };
    }

    const questionId = assignCanonicalCorrectionQuestionId(evalSet, correction.QuestionText);
    const expectedAmbiguity: ExpectedAmbiguityBehavior = correction.ExpectedAmbiguity ?? 'unambiguous';
    const requiredCitations = [...(correction.RequiredCitations ?? [])];

    const canonOnFixture: DeterministicModeResponse =
        correction.CanonOnFixtureResponse ?? {
            AnswerText: correction.CanonicalAnswer.trim(),
            CitedLabels: requiredCitations,
            AmbiguityStatus: expectedAmbiguityToCandidateStatus(expectedAmbiguity),
            ClarificationCandidates: correction.ExpectedClarificationCandidates
                ? [...correction.ExpectedClarificationCandidates]
                : [],
        };

    const canonOffFixture: DeterministicModeResponse =
        correction.CanonOffFixtureResponse ?? {
            AnswerText: correction.PriorWrongAgentAnswer.trim(),
            CitedLabels: [],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
        };

    const addedCase: AnswerEvalQuestion = {
        QuestionID: questionId,
        GraphID: evalSet.GraphID,
        GraphName: evalSet.GraphName,
        Domain: correction.Domain?.trim() || evalSet.Domain,
        QuestionText: correction.QuestionText.trim(),
        CanonicalAnswer: correction.CanonicalAnswer.trim(),
        RequiredFacts: correction.RequiredFacts.map((f) => ({
            FactID: f.FactID.trim(),
            Label: f.Label.trim(),
            RequiredPhrases: f.RequiredPhrases.map((p) => p.trim()).filter(Boolean),
            ...(f.ForbiddenPhrases?.length
                ? { ForbiddenPhrases: f.ForbiddenPhrases.map((p) => p.trim()).filter(Boolean) }
                : {}),
        })),
        RequiredCitations: requiredCitations,
        ...(correction.CitationAliases ? { CitationAliases: correction.CitationAliases } : {}),
        ExpectedAmbiguity: expectedAmbiguity,
        ...(correction.ExpectedClarificationCandidates?.length
            ? { ExpectedClarificationCandidates: [...correction.ExpectedClarificationCandidates] }
            : {}),
        ...(correction.ConceptStatus ? { ConceptStatus: correction.ConceptStatus } : {}),
        SourceTag: 'user-correction',
        CorrectionMetadata: {
            ReportedBy: correction.ReportedBy.trim(),
            ReportedAtIso: correction.ReportedAtIso?.trim() || new Date().toISOString(),
            PriorWrongAgentAnswer: correction.PriorWrongAgentAnswer.trim(),
            CorrectionReason: correction.CorrectionReason.trim(),
            ...(correction.TicketOrRunID?.trim() ? { TicketOrRunID: correction.TicketOrRunID.trim() } : {}),
        },
        FixtureResponses: {
            CanonOn: canonOnFixture,
            CanonOff: canonOffFixture,
        },
        ...(correction.Notes?.trim() ? { Notes: correction.Notes.trim() } : {}),
    };

    const updatedEvalSet: PerGraphAnswerEvalSet = {
        ...evalSet,
        Questions: [...evalSet.Questions, addedCase],
    };

    return {
        Added: true,
        Deduplicated: false,
        QuestionID: questionId,
        UpdatedEvalSet: updatedEvalSet,
        AddedCase: addedCase,
        SerializedJson: SerializeAnswerEvalSet(updatedEvalSet),
    };
}

/**
 * Reads a persisted per-graph JSON evaluation set, applies {@link AddUserCorrectionCase}, and
 * writes the updated set back via the provided {@link EvalSetFileStore} (or Node fs when omitted).
 */
export async function AddUserCorrectionCaseToFile(
    filePath: string,
    correction: UserCorrectionInput,
    fileStore: EvalSetFileStore = NodeEvalSetFileStore,
): Promise<AddUserCorrectionResult> {
    const raw = await fileStore.ReadText(filePath);
    const parsed = JSON.parse(raw) as PerGraphAnswerEvalSet;
    const result = AddUserCorrectionCase(parsed, correction);
    if (result.Added) {
        await fileStore.WriteText(filePath, result.SerializedJson);
    }
    return result;
}

function validateCorrectionInput(evalSet: PerGraphAnswerEvalSet, correction: UserCorrectionInput): void {
    if (!UUIDsEqual(correction.GraphID, evalSet.GraphID)) {
        throw new InvalidAnswerEvalCaseError(
            `Correction GraphID '${correction.GraphID}' does not match target evaluation set GraphID '${evalSet.GraphID}'.`,
        );
    }
    if (!correction.QuestionText.trim()) {
        throw new InvalidAnswerEvalCaseError('User correction QuestionText must be non-empty.');
    }
    if (!correction.CanonicalAnswer.trim()) {
        throw new InvalidAnswerEvalCaseError('User correction CanonicalAnswer must be non-empty.');
    }
    if (!correction.PriorWrongAgentAnswer.trim()) {
        throw new InvalidAnswerEvalCaseError('User correction PriorWrongAgentAnswer must be non-empty.');
    }
    if (!correction.ReportedBy.trim() || !correction.CorrectionReason.trim()) {
        throw new InvalidAnswerEvalCaseError('User correction must include ReportedBy and CorrectionReason.');
    }
    if (correction.RequiredFacts.length === 0 && (correction.ExpectedAmbiguity ?? 'unambiguous') === 'unambiguous') {
        throw new InvalidAnswerEvalCaseError(
            'Unambiguous user correction cases must specify at least one RequiredFact.',
        );
    }
    for (const fact of correction.RequiredFacts) {
        if (!fact.FactID.trim() || !fact.Label.trim() || fact.RequiredPhrases.length === 0) {
            throw new InvalidAnswerEvalCaseError(
                `Invalid RequiredFact '${fact.FactID}': FactID, Label, and RequiredPhrases are required.`,
            );
        }
    }
}

function assignCanonicalCorrectionQuestionId(evalSet: PerGraphAnswerEvalSet, questionText: string): string {
    const graphSlug = slugifyIdentifier(evalSet.GraphName || evalSet.GraphID);
    const questionSlug = slugifyIdentifier(questionText).split('-').slice(0, 4).join('-');
    const existingIds = new Set(evalSet.Questions.map((q) => q.QuestionID));
    let seq = evalSet.Questions.length + 1;

    while (true) {
        const padded = String(seq).padStart(CORRECTION_SEQUENCE_PAD_WIDTH, '0');
        const candidate = `${graphSlug}-q-${padded}-corr-${questionSlug}`;
        if (!existingIds.has(candidate)) {
            return candidate;
        }
        seq++;
    }
}

function slugifyIdentifier(text: string): string {
    let result = '';
    let prevDash = false;
    const lower = text.toLowerCase();
    for (let i = 0; i < lower.length; i++) {
        const ch = lower[i];
        const isAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
        if (isAlnum) {
            result += ch;
            prevDash = false;
        } else if (result.length > 0 && !prevDash) {
            result += '-';
            prevDash = true;
        }
    }
    while (result.endsWith('-')) {
        result = result.slice(0, -1);
    }
    return result || 'graph';
}

function expectedAmbiguityToCandidateStatus(expected: ExpectedAmbiguityBehavior): CandidateAmbiguityStatus {
    switch (expected) {
        case 'ambiguous-clarify':
            return 'clarified';
        case 'no-match-abstain':
            return 'abstained';
        case 'unambiguous':
        default:
            return 'answered';
    }
}
