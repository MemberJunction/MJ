import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    OnChanges,
    OnInit,
    ViewEncapsulation,
    inject
} from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import {
    MJCommentEntity,
    MJFieldSuggestionEntity,
    ResolvedEvidenceSummary
} from '@memberjunction/core-entities';
import { NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { EntitySubtypeUIDriverBase } from '../subtype-ui-driver/entity-subtype-ui-driver';
import type { CommentCardDriverContext } from './comment-card-driver-host.component';
import type {
    CoalescedFieldSuggestionGroup,
    CoalescedSuggestedValueOption
} from './field-suggestion-coalescing';

type FieldSuggestionOutcome = MJFieldSuggestionEntity['Outcome'];
type FieldSuggestionSource = MJFieldSuggestionEntity['Source'];

/**
 * Built-in {@link EntitySubtypeUIDriverBase} card component for `MJ: Comment Types`
 * rows whose `UIDriverClass` is `'FieldSuggestionCardComponent'`.
 *
 * Displays:
 * - Provenance (`Source` + optional `Confidence` score), permission-checked evidence chip
 *   (rendered ONLY when the current user can read the referenced evidence record), and
 *   disposition (`Outcome`: Pending, Accepted, Auto Applied, Rejected, Superseded, Undone).
 * - Multi-suggestion coalescing per field: stacks corroborating suggestions for identical
 *   values and provides a compact competing-value switcher when multiple distinct values
 *   are pending on the same field.
 * - Current live value on `TargetRecord` vs proposed ghost value (`SuggestedValue`).
 * - Interactive **Accept**, **Reject**, **Undo**, and **Discuss** actions.
 */
@RegisterClass(EntitySubtypeUIDriverBase, 'FieldSuggestionCardComponent')
@Component({
    standalone: false,
    selector: 'mj-field-suggestion-card',
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
    templateUrl: './field-suggestion-card.component.html',
    styleUrls: ['./field-suggestion-card.component.css']
})
export class FieldSuggestionCardComponent
    extends EntitySubtypeUIDriverBase<MJCommentEntity, MJFieldSuggestionEntity>
    implements OnInit, OnChanges
{
    private readonly cdr = inject(ChangeDetectorRef);

    public ActiveAction: 'accept' | 'reject' | 'undo' | null = null;
    public SelectedOptionIndex = 0;
    public ResolvedEvidence: ResolvedEvidenceSummary | null = null;

    private _evidenceRequestToken = 0;
    private _lastEvidenceKey = '';

    public ngOnInit(): void {
        this.syncSelectedOptionToChildRecord();
        void this.refreshEvidenceChip();
    }

    public ngOnChanges(): void {
        this.syncSelectedOptionToChildRecord();
        void this.refreshEvidenceChip();
    }

    public get CardContext(): CommentCardDriverContext | null {
        const ctx = this.DriverContext;
        if (!ctx || typeof ctx !== 'object') {
            return null;
        }
        return ctx as CommentCardDriverContext;
    }

    public get CoalescedGroup(): CoalescedFieldSuggestionGroup | null {
        const base = this.ChildRecord;
        if (!base || base.Outcome !== null) {
            return null;
        }
        const coordinator = this.CardContext?.Coordinator;
        if (!coordinator || typeof coordinator.GetCoalescedPendingSuggestionsForField !== 'function') {
            return null;
        }
        const group = coordinator.GetCoalescedPendingSuggestionsForField(base.AnchorKey);
        return group && group.TotalPendingCount > 1 ? group : null;
    }

    public get ActiveOption(): CoalescedSuggestedValueOption | null {
        const group = this.CoalescedGroup;
        if (!group || group.Options.length === 0) {
            return null;
        }
        const idx = Math.max(0, Math.min(this.SelectedOptionIndex, group.Options.length - 1));
        return group.Options[idx];
    }

    public get Suggestion(): MJFieldSuggestionEntity | null {
        return this.ActiveOption?.PrimarySuggestion ?? this.ChildRecord;
    }

    public get CorroboratingCount(): number {
        const opt = this.ActiveOption;
        return opt && opt.SupportingSuggestions.length > 1 ? opt.SupportingSuggestions.length - 1 : 0;
    }

    public get Outcome(): FieldSuggestionOutcome {
        return this.Suggestion?.Outcome ?? null;
    }

    public get IsPending(): boolean {
        return this.Outcome === null;
    }

    public get IsAppliedOutcome(): boolean {
        return this.Outcome === 'Accepted' || this.Outcome === 'Auto Applied';
    }

    public get Source(): FieldSuggestionSource {
        return this.Suggestion?.Source ?? 'Agent';
    }

    public get SourceLabel(): string {
        switch (this.Source) {
            case 'Agent':
                return 'AI Agent';
            case 'Integration':
                return 'Integration';
            case 'LLM':
                return 'AI Model';
            case 'Person':
                return 'Person';
            case 'System':
                return 'System';
            default:
                return String(this.Source);
        }
    }

    public get SourceIcon(): string {
        switch (this.Source) {
            case 'Agent':
                return 'fa-solid fa-robot';
            case 'Integration':
                return 'fa-solid fa-plug';
            case 'LLM':
                return 'fa-solid fa-microchip';
            case 'Person':
                return 'fa-solid fa-user';
            case 'System':
                return 'fa-solid fa-gear';
            default:
                return 'fa-solid fa-wand-magic-sparkles';
        }
    }

    public get FormattedConfidence(): string | null {
        const conf = this.ActiveOption?.HighestConfidence ?? this.Suggestion?.Confidence;
        if (conf === null || conf === undefined || !Number.isFinite(conf)) {
            return null;
        }
        const pct = conf <= 1 ? Math.round(conf * 100) : Math.round(conf);
        return `${Math.max(0, Math.min(100, pct))}%`;
    }

    public get OutcomeBadgeLabel(): string {
        switch (this.Outcome) {
            case 'Accepted':
                return 'Accepted';
            case 'Auto Applied':
                return 'Auto-applied';
            case 'Rejected':
                return 'Rejected';
            case 'Superseded':
                return 'Superseded';
            case 'Undone':
                return 'Undone';
            default:
                return 'Pending';
        }
    }

    public get OutcomeBadgeModifier(): string {
        switch (this.Outcome) {
            case 'Accepted':
                return 'accepted';
            case 'Auto Applied':
                return 'auto-applied';
            case 'Rejected':
                return 'rejected';
            case 'Superseded':
                return 'superseded';
            case 'Undone':
                return 'undone';
            default:
                return 'pending';
        }
    }

    public get CurrentValueDisplay(): string {
        const fromContext = this.CardContext?.CurrentLiveValue;
        if (fromContext !== null && fromContext !== undefined && fromContext.length > 0) {
            return fromContext;
        }
        const fieldName = (this.Suggestion?.AnchorKey ?? '').trim();
        if (fieldName && this.TargetRecord) {
            const field = this.TargetRecord.Fields.find(
                (f) => f.Name.toLowerCase() === fieldName.toLowerCase()
            );
            if (field) {
                const raw = field.Value;
                if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
                    return this.formatScalarForDisplay(raw);
                }
            }
        }
        return '(empty)';
    }

    public get IsClearingSuggestion(): boolean {
        const val = this.Suggestion?.SuggestedValue;
        return val === null || val === undefined || val === '';
    }

    public get SuggestedValueDisplay(): string {
        if (this.IsClearingSuggestion) {
            return '(clear value)';
        }
        return this.formatScalarForDisplay(this.Suggestion!.SuggestedValue);
    }

    public FormatOptionValue(option: CoalescedSuggestedValueOption): string {
        if (option.SuggestedValue === null || option.SuggestedValue === '') {
            return '(clear)';
        }
        return this.formatScalarForDisplay(option.SuggestedValue);
    }

    public get CanUserActOnSuggestion(): boolean {
        if (!this.IsPending || !this.Suggestion?.ID) {
            return false;
        }
        if (this.CardContext) {
            return this.CardContext.CanUserUpdateTargetField;
        }
        return true;
    }

    public get CanUserUndo(): boolean {
        if (!this.IsAppliedOutcome || !this.Suggestion?.ID) {
            return false;
        }
        if (this.CardContext && !this.CardContext.CanUserUpdateTargetField) {
            return false;
        }
        if (this.IsUndoBlockedByNonNullablePreviousValue) {
            return false;
        }
        return true;
    }

    public get IsUndoBlockedByNonNullablePreviousValue(): boolean {
        const suggestion = this.Suggestion;
        if (!suggestion || suggestion.PreviousValue !== null) {
            return false;
        }
        const fieldName = (suggestion.AnchorKey ?? '').trim();
        if (!fieldName || !this.TargetRecord?.EntityInfo) {
            return false;
        }
        const fieldInfo = this.TargetRecord.EntityInfo.Fields.find(
            (f) => f.Name.toLowerCase() === fieldName.toLowerCase()
        );
        return Boolean(fieldInfo && fieldInfo.AllowsNull === false);
    }

    public get UndoDisabledReason(): string | null {
        if (!this.IsAppliedOutcome) {
            return null;
        }
        if (this.CardContext && !this.CardContext.CanUserUpdateTargetField) {
            return 'You need update permission on this field to undo this change';
        }
        if (this.IsUndoBlockedByNonNullablePreviousValue) {
            return 'Cannot undo because the previous value was empty and this field does not allow null values';
        }
        return null;
    }

    public get CanUserDiscuss(): boolean {
        if (this.CardContext) {
            return this.CardContext.CanUserDiscuss;
        }
        return true;
    }

    public get ActionDisabledReason(): string | null {
        if (!this.IsPending) {
            return null;
        }
        if (!this.CanUserActOnSuggestion) {
            return 'You need update permission on this field to accept or reject this suggestion';
        }
        return null;
    }

    public get ShowEvidenceChip(): boolean {
        return this.ResolvedEvidence?.Readable === true;
    }

    public get CanNavigateToEvidence(): boolean {
        const suggestion = this.Suggestion;
        return Boolean(
            this.ShowEvidenceChip &&
            suggestion?.EvidenceEntityID?.trim() &&
            suggestion?.EvidenceRecordID?.trim()
        );
    }

    public OnEvidenceClick(event: MouseEvent): void {
        event.stopPropagation();
        const suggestion = this.Suggestion;
        const entityId = suggestion?.EvidenceEntityID?.trim();
        const recordId = suggestion?.EvidenceRecordID?.trim();
        if (!this.CanNavigateToEvidence || !entityId || !recordId) {
            return;
        }

        const provider = this.CardContext?.Coordinator?.Provider ?? this.ProviderToUse;
        const entityInfo =
            (typeof provider?.EntityByID === 'function' ? provider.EntityByID(entityId) : undefined) ??
            provider?.Entities?.find((e) => UUIDsEqual(e.ID, entityId)) ??
            null;

        if (!entityInfo) {
            return;
        }

        const primaryKey = CompositeKey.FromURLSegment(entityInfo, recordId);
        this.Navigate.emit({
            Kind: 'record',
            EntityName: entityInfo.Name,
            PrimaryKey: primaryKey
        });
    }

    public SelectCoalescedOption(index: number): void {
        const group = this.CoalescedGroup;
        if (!group || index < 0 || index >= group.Options.length) {
            return;
        }
        this.SelectedOptionIndex = index;
        this._lastEvidenceKey = '';
        void this.refreshEvidenceChip();
        this.cdr.markForCheck();
    }

    public async OnAccept(): Promise<void> {
        const suggestionId = this.Suggestion?.ID;
        const coordinator = this.CardContext?.Coordinator ?? null;
        if (!suggestionId || !coordinator || !this.CanUserActOnSuggestion || this.ActiveAction !== null) {
            return;
        }

        this.ActiveAction = 'accept';
        this.cdr.markForCheck();
        try {
            await coordinator.AcceptFieldSuggestion(suggestionId);
            this.RecordMutated.emit();
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.CardContext?.OnError(msg);
        } finally {
            this.ActiveAction = null;
            this.cdr.markForCheck();
        }
    }

    public async OnReject(): Promise<void> {
        const suggestionId = this.Suggestion?.ID;
        const coordinator = this.CardContext?.Coordinator ?? null;
        if (!suggestionId || !coordinator || !this.CanUserActOnSuggestion || this.ActiveAction !== null) {
            return;
        }

        this.ActiveAction = 'reject';
        this.cdr.markForCheck();
        try {
            await coordinator.RejectFieldSuggestion(suggestionId);
            this.RecordMutated.emit();
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.CardContext?.OnError(msg);
        } finally {
            this.ActiveAction = null;
            this.cdr.markForCheck();
        }
    }

    public async OnUndo(): Promise<void> {
        const suggestionId = this.Suggestion?.ID;
        const coordinator = this.CardContext?.Coordinator ?? null;
        if (
            !suggestionId ||
            !coordinator ||
            typeof coordinator.UndoFieldSuggestion !== 'function' ||
            !this.CanUserUndo ||
            this.ActiveAction !== null
        ) {
            return;
        }

        this.ActiveAction = 'undo';
        this.cdr.markForCheck();
        try {
            await coordinator.UndoFieldSuggestion(suggestionId);
            this.RecordMutated.emit();
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            this.CardContext?.OnError(msg);
        } finally {
            this.ActiveAction = null;
            this.cdr.markForCheck();
        }
    }

    public OnDiscuss(): void {
        this.CardContext?.OnDiscuss();
    }

    private syncSelectedOptionToChildRecord(): void {
        const group = this.CoalescedGroup;
        const baseId = this.ChildRecord?.ID;
        if (!group || !baseId) {
            this.SelectedOptionIndex = 0;
            return;
        }
        const baseNorm = NormalizeUUID(baseId);
        let matchedIdx = -1;
        for (let i = 0; i < group.Options.length; i++) {
            const option = group.Options[i];
            if (option.SupportingSuggestions.some((s) => NormalizeUUID(s.ID) === baseNorm)) {
                matchedIdx = i;
                break;
            }
        }
        if (matchedIdx >= 0) {
            this.SelectedOptionIndex = matchedIdx;
        }
    }

    private async refreshEvidenceChip(): Promise<void> {
        const suggestion = this.Suggestion;
        const entityId = suggestion?.EvidenceEntityID?.trim() ?? '';
        const recordId = suggestion?.EvidenceRecordID?.trim() ?? '';
        const passageRef = suggestion?.EvidencePassageRef?.trim() ?? '';
        const key = `${entityId.toLowerCase()}::${recordId.toLowerCase()}::${passageRef}`;
        if (key === this._lastEvidenceKey) {
            return;
        }
        this._lastEvidenceKey = key;

        const coordinator = this.CardContext?.Coordinator;
        if (!entityId || !recordId || !coordinator || typeof coordinator.ResolveEvidenceReference !== 'function') {
            this.ResolvedEvidence = null;
            this.cdr.markForCheck();
            return;
        }

        const token = ++this._evidenceRequestToken;
        try {
            const summary = await coordinator.ResolveEvidenceReference(entityId, recordId, passageRef || null);
            if (token !== this._evidenceRequestToken) {
                return;
            }
            this.ResolvedEvidence = summary.Readable ? summary : null;
        } catch {
            if (token !== this._evidenceRequestToken) {
                return;
            }
            this.ResolvedEvidence = null;
        }
        this.cdr.markForCheck();
    }

    private formatScalarForDisplay(raw: string | number | boolean | Date | null | undefined): string {
        if (raw instanceof Date) {
            return isNaN(raw.getTime()) ? String(raw) : raw.toISOString().slice(0, 10);
        }
        const text = String(raw ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z?$/.test(text)) {
            return text.slice(0, 10);
        }
        return text;
    }
}
