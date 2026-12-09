import { describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import type { MJFieldSuggestionEntity, ResolvedEvidenceSummary } from '@memberjunction/core-entities';
import { CoalescePendingFieldSuggestions } from '../field-suggestion-coalescing';
import { FieldSuggestionCardComponent } from '../field-suggestion-card.component';
import type { CommentCardDriverContext } from '../comment-card-driver-host.component';
import type { FormRecordCommentsCoordinatorService } from '../form-record-comments-coordinator.service';

function makeSuggestion(overrides: Partial<MJFieldSuggestionEntity>): MJFieldSuggestionEntity {
    return {
        ID: '10000000-0000-4000-8000-000000000001',
        AnchorKey: 'Status',
        SuggestedValue: 'In Progress',
        Source: 'Agent',
        Confidence: 0.9,
        Outcome: null,
        EvidenceEntityID: null,
        EvidenceRecordID: null,
        EvidencePassageRef: null,
        ...overrides,
    } as MJFieldSuggestionEntity;
}

function makeCardInstance(): FieldSuggestionCardComponent {
    const card = Object.create(FieldSuggestionCardComponent.prototype) as FieldSuggestionCardComponent;
    const mockCdr = { markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
    Object.defineProperty(card, 'cdr', { value: mockCdr, configurable: true });
    card.ActiveAction = null;
    card.SelectedOptionIndex = 0;
    card.ResolvedEvidence = null;
    Object.defineProperty(card, '_evidenceRequestToken', { value: 0, writable: true, configurable: true });
    Object.defineProperty(card, '_lastEvidenceKey', { value: '', writable: true, configurable: true });
    card.RecordMutated = { emit: vi.fn() } as unknown as FieldSuggestionCardComponent['RecordMutated'];
    return card;
}

describe('FieldSuggestionCoalescing & FieldSuggestionCardComponent Wave 4b UI', () => {
    it('stacks identical values with combined evidence refs and separates competing values by confidence', () => {
        const s1 = makeSuggestion({
            ID: '10000000-0000-4000-8000-000000000001',
            AnchorKey: 'DueDate',
            SuggestedValue: '2026-12-15',
            Confidence: 0.85,
            EvidenceEntityID: 'ev-entity',
            EvidenceRecordID: 'ev-rec-1',
            EvidencePassageRef: 'seg:1',
        });
        const s2 = makeSuggestion({
            ID: '10000000-0000-4000-8000-000000000002',
            AnchorKey: 'duedate',
            SuggestedValue: '2026-12-15',
            Confidence: 0.96,
            EvidenceEntityID: 'ev-entity',
            EvidenceRecordID: 'ev-rec-2',
            EvidencePassageRef: 'seg:9',
        });
        const s3 = makeSuggestion({
            ID: '10000000-0000-4000-8000-000000000003',
            AnchorKey: 'DueDate',
            SuggestedValue: '2026-12-20',
            Confidence: 0.72,
        });
        const alreadyAccepted = makeSuggestion({
            ID: '10000000-0000-4000-8000-000000000004',
            AnchorKey: 'DueDate',
            SuggestedValue: '2026-12-10',
            Outcome: 'Accepted',
        });

        const map = CoalescePendingFieldSuggestions([s1, s2, s3, alreadyAccepted]);
        expect(map.size).toBe(1);
        const group = map.get('duedate')!;
        expect(group.TotalPendingCount).toBe(3);
        expect(group.HasCompetingValues).toBe(true);
        expect(group.Options).toHaveLength(2);

        // First option is the stacked '2026-12-15' (highest confidence 0.96 -> s2 is primary)
        expect(group.Options[0].SuggestedValue).toBe('2026-12-15');
        expect(group.Options[0].PrimarySuggestion.ID).toBe(s2.ID);
        expect(group.Options[0].SupportingSuggestions).toHaveLength(2);
        expect(group.Options[0].EvidenceRefs).toHaveLength(2);
        expect(group.Options[0].HighestConfidence).toBe(0.96);

        // Second option is competing '2026-12-20'
        expect(group.Options[1].SuggestedValue).toBe('2026-12-20');
        expect(group.Options[1].PrimarySuggestion.ID).toBe(s3.ID);
    });

    it('supports Auto Applied & Undone badges, Undo action, competing option switcher, and permission-checked evidence chip', async () => {
        const sHigh = makeSuggestion({
            ID: '20000000-0000-4000-8000-000000000001',
            AnchorKey: 'Status',
            SuggestedValue: 'Done',
            Confidence: 0.95,
            EvidenceEntityID: 'ev-entity',
            EvidenceRecordID: 'ev-readable',
            EvidencePassageRef: 'seg:12',
        });
        const sAlt = makeSuggestion({
            ID: '20000000-0000-4000-8000-000000000002',
            AnchorKey: 'Status',
            SuggestedValue: 'Blocked',
            Confidence: 0.75,
            EvidenceEntityID: 'ev-entity',
            EvidenceRecordID: 'ev-denied',
            EvidencePassageRef: 'seg:99',
        });

        const coalesced = CoalescePendingFieldSuggestions([sHigh, sAlt]).get('status')!;
        const acceptSpy = vi.fn(async () => sAlt);
        const undoSpy = vi.fn(async () => sHigh);
        const resolveEvidenceSpy = vi.fn(
            async (_entityId: string, recordId: string, passageRef?: string | null): Promise<ResolvedEvidenceSummary> =>
                recordId === 'ev-readable'
                    ? {
                          Readable: true,
                          EntityDisplayName: 'Transcript Segments',
                          RecordLabel: 'Weekly Sync',
                          PassageRef: passageRef ?? null,
                      }
                    : {
                          Readable: false,
                          EntityDisplayName: '',
                          RecordLabel: '',
                          PassageRef: null,
                      }
        );

        const coordinator = {
            GetCoalescedPendingSuggestionsForField: () => coalesced,
            AcceptFieldSuggestion: acceptSpy,
            RejectFieldSuggestion: vi.fn(),
            UndoFieldSuggestion: undoSpy,
            ResolveEvidenceReference: resolveEvidenceSpy,
        } as unknown as FormRecordCommentsCoordinatorService;

        const card = makeCardInstance();
        card.ChildRecord = sHigh;
        card.DriverContext = {
            Coordinator: coordinator,
            CanUserUpdateTargetField: true,
            CanUserDiscuss: true,
            OnDiscuss: vi.fn(),
            OnError: vi.fn(),
        } as unknown as CommentCardDriverContext;

        // 1. Readable evidence renders chip
        card.ngOnInit();
        await Promise.resolve();
        expect(card.ShowEvidenceChip).toBe(true);
        expect(card.ResolvedEvidence?.RecordLabel).toBe('Weekly Sync');

        // 2. Switching to competing option with unreadable evidence hides evidence chip and targets sAlt
        card.SelectCoalescedOption(1);
        await Promise.resolve();
        expect(card.Suggestion?.ID).toBe(sAlt.ID);
        expect(card.ShowEvidenceChip).toBe(false);
        expect(card.ResolvedEvidence).toBeNull();

        await card.OnAccept();
        expect(acceptSpy).toHaveBeenCalledWith(sAlt.ID);

        // 3. Auto Applied card exposes Undo and invokes UndoFieldSuggestion
        const autoApplied = makeSuggestion({
            ID: '30000000-0000-4000-8000-000000000001',
            Outcome: 'Auto Applied',
        });
        card.ChildRecord = autoApplied;
        card.ngOnChanges();
        expect(card.OutcomeBadgeLabel).toBe('Auto-applied');
        expect(card.OutcomeBadgeModifier).toBe('auto-applied');
        expect(card.CanUserUndo).toBe(true);
        await card.OnUndo();
        expect(undoSpy).toHaveBeenCalledWith(autoApplied.ID);

        // 4. Undone card disables Undo
        card.ChildRecord = makeSuggestion({ ID: autoApplied.ID, Outcome: 'Undone' });
        expect(card.OutcomeBadgeLabel).toBe('Undone');
        expect(card.CanUserUndo).toBe(false);
    });
});
