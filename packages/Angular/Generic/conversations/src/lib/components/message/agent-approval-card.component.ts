import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormControl, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { RunView, type UserInfo } from '@memberjunction/core';
import { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import type { AgentResponseForm, ChoiceQuestionType, FormQuestion } from '@memberjunction/ai-core-plus';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { DynamicFormsModule } from '@memberjunction/ng-forms';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** Persisted resolution statuses surfaced by the inline approval card. */
export type ApprovalCardStatus = MJAIAgentRequestEntity['Status'];

/** Structured decision payload emitted after an inline approval card persists cleanly. */
export interface AgentApprovalCardResult {
  Decision: 'approve' | 'reject';
  Status: 'Approved' | 'Rejected';
  ConfirmedApprovalRequestID?: string;
  RejectedApprovalRequestID?: string;
  FormData: Record<string, unknown>;
  ResponseText: string | null;
}

type RequestSummaryRow = Pick<
  MJAIAgentRequestEntity,
  'ID' | 'Status' | 'Response' | 'ResponseData' | 'RespondedAt' | 'ExpiresAt'
>;

const COMMENT_QUESTION_IDS = new Set(['comment', 'comments', 'note', 'notes', 'reason', 'feedback']);
const POSITIVE_OPTION_KEYWORDS = ['approv', 'yes', 'accept', 'confirm', 'enable', 'allow', 'send'];
const NEGATIVE_OPTION_KEYWORDS = ['reject', 'no', 'deny', 'declin', 'cancel'];

/**
 * Distinct inline approval card rendered in conversations whenever an agent returns a
 * `ResponseForm` with `variant: 'approval'` or a linked `approval.agentRequestId`.
 *
 * Hydrates persisted status from `MJ: AI Agent Requests`, saves user decisions directly as the
 * authenticated user (`ResponseSource = 'Conversation'`), displays server validation failures
 * inline, and emits {@link ApprovalResolved} with `ConfirmedApprovalRequestID` only on success.
 */
@Component({
  standalone: true,
  selector: 'mj-agent-approval-card',
  imports: [CommonModule, FormsModule, ReactiveFormsModule, MJButtonDirective, DynamicFormsModule],
  templateUrl: './agent-approval-card.component.html',
  styleUrls: ['./agent-approval-card.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgentApprovalCardComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private _formDefinition: AgentResponseForm | null = null;
  private _currentUser: UserInfo | null = null;
  private _lastHydratedRequestId: string | null = null;
  private isInitialized = false;
  private hydrationSeq = 0;

  /** Approval form schema driving the card's metadata and optional editable fields. */
  @Input()
  public set FormDefinition(value: AgentResponseForm | null) {
    if (value === this._formDefinition) {
      return;
    }
    this._formDefinition = value;
    this.rebuildFormState();
    const requestId = this.AgentRequestId;
    if (this.isInitialized && requestId !== this._lastHydratedRequestId) {
      void this.hydrateRequestState();
    } else if (!requestId) {
      this._lastHydratedRequestId = null;
      this.resetStatusToPending();
    }
    this.cdr.markForCheck();
  }
  public get FormDefinition(): AgentResponseForm | null {
    return this._formDefinition;
  }

  /** Current authenticated user saving the request decision (falls back to Provider.CurrentUser). */
  @Input()
  public set CurrentUser(value: UserInfo | null) {
    this._currentUser = value;
  }
  public get CurrentUser(): UserInfo | null {
    return this._currentUser;
  }

  /** External disable flag (e.g. while conversation turn is already processing). */
  @Input() public Disabled = false;

  /** Optional pre-seeded request status (e.g. in tests or parent-cached renders). */
  @Input() public InitialStatus: ApprovalCardStatus | null = null;

  /** Emitted only after the linked `MJ: AI Agent Requests` row (if any) saves cleanly. */
  @Output() public ApprovalResolved = new EventEmitter<AgentApprovalCardResult>();

  public FormGroup: FormGroup = new FormGroup({});
  public EditableQuestions: FormQuestion[] = [];
  public OptionalNote = '';
  public ShowOptionalNote = false;
  public IsHydrating = false;
  public IsSubmitting = false;
  public PendingDecision: 'approve' | 'reject' | null = null;
  public ErrorMessage: string | null = null;
  public RequestStatus: ApprovalCardStatus = 'Requested';
  public ResolvedAt: Date | null = null;
  public ResolvedResponseText: string | null = null;

  private decisionQuestion: FormQuestion | null = null;

  public ngOnInit(): void {
    this.isInitialized = true;
    if (this.InitialStatus) {
      this.RequestStatus = this.InitialStatus;
      if (this.RequestStatus !== 'Requested') {
        this.FormGroup.disable({ emitEvent: false });
      }
    }
    void this.hydrateRequestState();
  }

  /** Authoritative server-stamped `MJ: AI Agent Requests.ID` when linked, else `null`. */
  public get AgentRequestId(): string | null {
    const id = this._formDefinition?.approval?.agentRequestId;
    return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
  }

  /** Short action label displayed prominently on the card. */
  public get ActionLabel(): string {
    return (
      this._formDefinition?.approval?.actionLabel?.trim() ||
      this._formDefinition?.title?.trim() ||
      'Approval Request'
    );
  }

  /** Optional header title when distinct from the action label. */
  public get HeaderTitle(): string {
    return this._formDefinition?.title?.trim() || this.ActionLabel;
  }

  /** Target / parameter summary provided in `approval.targetSummary`. */
  public get TargetSummary(): string | null {
    const summary = this._formDefinition?.approval?.targetSummary?.trim();
    return summary || null;
  }

  /** Supporting rationale / description text shown in the card body. */
  public get Description(): string | null {
    const desc = this._formDefinition?.description?.trim();
    return desc || null;
  }

  /** Label for the positive confirmation button. */
  public get ApproveLabel(): string {
    return this._formDefinition?.approval?.approveLabel?.trim() || 'Approve';
  }

  /** Label for the decline button. */
  public get RejectLabel(): string {
    return this._formDefinition?.approval?.rejectLabel?.trim() || 'Reject';
  }

  /** Whether the request has not yet reached a terminal state. */
  public get IsPending(): boolean {
    return this.RequestStatus === 'Requested';
  }

  /** Whether the approve/reject controls must be disabled. */
  public get IsActionDisabled(): boolean {
    return this.Disabled || this.IsSubmitting || this.IsHydrating || !this.IsPending;
  }

  /** Whether the card already includes an explicit note/comment question from the agent. */
  public get HasCommentQuestion(): boolean {
    return this.EditableQuestions.some((q) => COMMENT_QUESTION_IDS.has(q.id.trim().toLowerCase()));
  }

  /** Semantic status pill label matching current `RequestStatus`. */
  public get StatusBadgeLabel(): string {
    switch (this.RequestStatus) {
      case 'Approved':
        return 'Approved';
      case 'Rejected':
        return 'Rejected';
      case 'Expired':
        return 'Expired';
      case 'Canceled':
        return 'Canceled';
      case 'Responded':
        return 'Responded';
      default:
        return 'Approval Required';
    }
  }

  /** Font Awesome icon class matching current `RequestStatus`. */
  public get StatusIconClass(): string {
    switch (this.RequestStatus) {
      case 'Approved':
        return 'fa-solid fa-circle-check';
      case 'Rejected':
        return 'fa-solid fa-circle-xmark';
      case 'Expired':
      case 'Canceled':
        return 'fa-solid fa-clock';
      case 'Responded':
        return 'fa-solid fa-check';
      default:
        return 'fa-solid fa-shield-halved';
    }
  }

  /** Visual tone CSS modifier (`pending` | `approved` | `rejected` | `muted`). */
  public get VisualStateClass(): string {
    switch (this.RequestStatus) {
      case 'Approved':
        return 'approval-card--approved';
      case 'Rejected':
        return 'approval-card--rejected';
      case 'Expired':
      case 'Canceled':
      case 'Responded':
        return 'approval-card--muted';
      default:
        return 'approval-card--pending';
    }
  }

  /** Returns the reactive `FormControl` bound to an editable question. */
  public GetControl(questionId: string): FormControl {
    return this.FormGroup.get(questionId) as FormControl;
  }

  /** Track-by identifier for rendered editable questions. */
  public TrackByQuestionId(_index: number, question: FormQuestion): string {
    return question.id;
  }

  /** Toggles the optional reviewer note input when no note question was supplied by the agent. */
  public ToggleOptionalNote(): void {
    this.ShowOptionalNote = !this.ShowOptionalNote;
    this.cdr.markForCheck();
  }

  /** Handles clicking **Approve**. */
  public async OnApproveClick(): Promise<void> {
    await this.submitDecision('approve');
  }

  /** Handles clicking **Reject**. */
  public async OnRejectClick(): Promise<void> {
    await this.submitDecision('reject');
  }

  private async submitDecision(decision: 'approve' | 'reject'): Promise<void> {
    if (this.IsActionDisabled || !this._formDefinition) {
      return;
    }

    if (this.FormGroup.invalid) {
      for (const control of Object.values(this.FormGroup.controls)) {
        control.markAsTouched();
      }
      this.cdr.markForCheck();
      return;
    }

    this.ErrorMessage = null;
    const formData = this.buildSubmittedFormData(decision);
    const responseText = this.resolveResponseText(formData, decision);
    const targetStatus: 'Approved' | 'Rejected' = decision === 'approve' ? 'Approved' : 'Rejected';
    const requestId = this.AgentRequestId;

    if (requestId) {
      const persisted = await this.persistDecision(requestId, targetStatus, responseText, formData, decision);
      if (!persisted) {
        return;
      }
    }

    this.RequestStatus = targetStatus;
    this.ResolvedAt = new Date();
    this.ResolvedResponseText = responseText;
    this.FormGroup.disable({ emitEvent: false });
    this.cdr.markForCheck();

    this.ApprovalResolved.emit({
      Decision: decision,
      Status: targetStatus,
      ...(decision === 'approve' && requestId ? { ConfirmedApprovalRequestID: requestId } : {}),
      ...(decision === 'reject' && requestId ? { RejectedApprovalRequestID: requestId } : {}),
      FormData: formData,
      ResponseText: responseText,
    });
  }

  private async persistDecision(
    requestId: string,
    targetStatus: 'Approved' | 'Rejected',
    responseText: string | null,
    formData: Record<string, unknown>,
    decision: 'approve' | 'reject'
  ): Promise<boolean> {
    this.IsSubmitting = true;
    this.PendingDecision = decision;
    this.cdr.markForCheck();

    try {
      const provider = this.ProviderToUse;
      const contextUser = this._currentUser ?? provider.CurrentUser;
      const request = await provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser);
      const loaded = await request.Load(requestId);
      if (!loaded) {
        this.ErrorMessage = `Could not load approval request (${requestId}). Please refresh and try again.`;
        return false;
      }

      if (request.Status !== 'Requested') {
        this.applyHydratedRow(request);
        this.ErrorMessage = `This approval request is already ${request.Status.toLowerCase()}.`;
        return false;
      }

      if (request.ExpiresAt && new Date(request.ExpiresAt).getTime() < Date.now()) {
        this.RequestStatus = 'Expired';
        this.FormGroup.disable({ emitEvent: false });
        this.ErrorMessage = 'This approval request has expired and can no longer be approved or rejected.';
        return false;
      }

      request.Status = targetStatus;
      request.ResponseSource = 'Conversation';
      request.RespondedAt = new Date();
      request.Response = responseText || targetStatus;
      request.ResponseData = JSON.stringify({
        ...formData,
        decision,
      });

      const saved = await request.Save();
      if (!saved) {
        this.ErrorMessage =
          request.LatestResult?.CompleteMessage ||
          'Failed to save approval response. Please check your permissions and try again.';
        return false;
      }

      return true;
    } catch (error: unknown) {
      this.ErrorMessage =
        error instanceof Error && error.message
          ? error.message
          : 'An unexpected error occurred while saving your approval response.';
      return false;
    } finally {
      this.IsSubmitting = false;
      this.PendingDecision = null;
      this.cdr.markForCheck();
    }
  }

  private async hydrateRequestState(): Promise<void> {
    const requestId = this.AgentRequestId;
    if (!requestId) {
      this._lastHydratedRequestId = null;
      return;
    }

    this._lastHydratedRequestId = requestId;
    const seq = ++this.hydrationSeq;
    this.IsHydrating = true;
    this.cdr.markForCheck();

    try {
      const provider = this.ProviderToUse;
      const contextUser = this._currentUser ?? provider.CurrentUser;
      const rv = RunView.FromMetadataProvider(provider);
      const result = await rv.RunView<RequestSummaryRow>(
        {
          EntityName: 'MJ: AI Agent Requests',
          ExtraFilter: `ID='${EscapeSQLString(requestId)}'`,
          Fields: ['ID', 'Status', 'Response', 'ResponseData', 'RespondedAt', 'ExpiresAt'],
          MaxRows: 1,
          SkipTotalRowCount: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        contextUser
      );

      if (seq !== this.hydrationSeq) {
        return;
      }

      if (result.Success && Array.isArray(result.Results) && result.Results.length > 0) {
        this.applyHydratedRow(result.Results[0]);
      }
    } catch {
      // Non-fatal: keep InitialStatus / Requested fallback if read fails transiently
    } finally {
      if (seq === this.hydrationSeq) {
        this.IsHydrating = false;
        this.cdr.markForCheck();
      }
    }
  }

  private applyHydratedRow(row: RequestSummaryRow): void {
    const expiredOpenRequest =
      row.Status === 'Requested' &&
      row.ExpiresAt != null &&
      new Date(row.ExpiresAt).getTime() < Date.now();
    this.RequestStatus = expiredOpenRequest ? 'Expired' : row.Status;
    this.ResolvedAt = row.RespondedAt ? new Date(row.RespondedAt) : null;
    this.ResolvedResponseText = row.Response ?? null;

    if (row.ResponseData) {
      try {
        const parsed = JSON.parse(row.ResponseData) as Record<string, unknown>;
        for (const question of this.EditableQuestions) {
          if (Object.prototype.hasOwnProperty.call(parsed, question.id)) {
            this.FormGroup.get(question.id)?.setValue(parsed[question.id], { emitEvent: false });
          }
        }
        if (!this.HasCommentQuestion && typeof parsed['comment'] === 'string' && parsed['comment'].trim()) {
          this.OptionalNote = parsed['comment'].trim();
          this.ShowOptionalNote = true;
        }
      } catch {
        // Ignore non-JSON ResponseData from legacy saves
      }
    }

    if (!this.IsPending) {
      this.FormGroup.disable({ emitEvent: false });
    }
  }

  private resetStatusToPending(): void {
    this.RequestStatus = this.InitialStatus ?? 'Requested';
    this.ResolvedAt = null;
    this.ResolvedResponseText = null;
    this.ErrorMessage = null;
    if (this.IsPending) {
      this.FormGroup.enable({ emitEvent: false });
    } else {
      this.FormGroup.disable({ emitEvent: false });
    }
  }

  private rebuildFormState(): void {
    const questions = this._formDefinition?.questions ?? [];
    this.decisionQuestion = questions.find((q) => this.isDecisionQuestion(q)) ?? null;
    this.EditableQuestions = this.decisionQuestion
      ? questions.filter((q) => q.id !== this.decisionQuestion!.id)
      : [...questions];

    const controls: Record<string, FormControl> = {};
    for (const question of this.EditableQuestions) {
      const validators = [];
      if (question.required) {
        validators.push(Validators.required);
      }
      const qType = typeof question.type === 'string' ? question.type : question.type.type;
      if (qType === 'email') {
        validators.push(Validators.email);
      }
      if ((qType === 'number' || qType === 'currency') && typeof question.type === 'object') {
        if ('min' in question.type && question.type.min != null) {
          validators.push(Validators.min(question.type.min));
        }
        if ('max' in question.type && question.type.max != null) {
          validators.push(Validators.max(question.type.max));
        }
      }
      const initial =
        question.defaultValue !== undefined && question.defaultValue !== null
          ? question.defaultValue
          : qType === 'checkbox' && typeof question.type === 'object' && 'multiple' in question.type && question.type.multiple
            ? []
            : null;
      controls[question.id] = new FormControl(initial, validators);
    }

    this.FormGroup = new FormGroup(controls);
    this.OptionalNote = '';
    this.ShowOptionalNote = false;
    this.ErrorMessage = null;
    if (!this.IsPending) {
      this.FormGroup.disable({ emitEvent: false });
    }
  }

  private isDecisionQuestion(question: FormQuestion): boolean {
    const qType = question.type;
    if (typeof qType !== 'object' || (qType.type !== 'buttongroup' && qType.type !== 'radio')) {
      return false;
    }
    const choiceType = qType as ChoiceQuestionType;
    if (!Array.isArray(choiceType.options) || choiceType.options.length !== 2) {
      return false;
    }
    const labels = choiceType.options.map((o) => o.label.toLowerCase());
    const hasPositive = labels.some((l) => POSITIVE_OPTION_KEYWORDS.some((kw) => l.includes(kw)));
    const hasNegative = labels.some((l) => NEGATIVE_OPTION_KEYWORDS.some((kw) => l.includes(kw)));
    return hasPositive && hasNegative;
  }

  private resolveDecisionOptionValue(decision: 'approve' | 'reject'): unknown {
    if (!this.decisionQuestion || typeof this.decisionQuestion.type !== 'object' || !('options' in this.decisionQuestion.type)) {
      return decision;
    }
    const keywords = decision === 'approve' ? POSITIVE_OPTION_KEYWORDS : NEGATIVE_OPTION_KEYWORDS;
    const match = this.decisionQuestion.type.options.find((opt) =>
      keywords.some((kw) => opt.label.toLowerCase().includes(kw))
    );
    return match ? match.value : decision;
  }

  private buildSubmittedFormData(decision: 'approve' | 'reject'): Record<string, unknown> {
    const rawValues = { ...this.FormGroup.getRawValue() } as Record<string, unknown>;
    const decisionKey = this.decisionQuestion?.id || 'decision';
    rawValues[decisionKey] = this.resolveDecisionOptionValue(decision);

    const trimmedNote = this.OptionalNote.trim();
    if (trimmedNote && !this.HasCommentQuestion && rawValues['comment'] === undefined) {
      rawValues['comment'] = trimmedNote;
    }
    return rawValues;
  }

  private resolveResponseText(formData: Record<string, unknown>, decision: 'approve' | 'reject'): string | null {
    for (const [key, value] of Object.entries(formData)) {
      if (COMMENT_QUESTION_IDS.has(key.trim().toLowerCase()) && typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
    const trimmedNote = this.OptionalNote.trim();
    if (trimmedNote) {
      return trimmedNote;
    }
    return decision === 'approve' ? 'Approved' : 'Rejected';
  }
}
