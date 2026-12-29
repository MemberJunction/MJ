/**
 * @fileoverview Standalone L1/L2 `<mj-eval-proposal-review>` widget rendering a side-by-side
 * proposal diff, held-out safety indicator, PII-scrub verification badge, expiry/digest status,
 * and human-confirmed Approve / Request Changes / Reject actions.
 *
 * Zero `@angular/router` imports, strictly semantic `--mj-*` tokens (zero hex colors),
 * `mjButton`, and UI preferences persisted exclusively via `UserInfoEngine.Instance`.
 *
 * @module @memberjunction/ng-testing
 */

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import {
  IsApprovalExpired,
  type EvalProposal,
  type EvalProposalReviewActionEvent,
  type EvalProposalReviewDecision,
} from '@memberjunction/testing-engine-base';

/** `MJ: User Settings` key for `<mj-eval-proposal-review>` preferences. */
export const EVAL_PROPOSAL_REVIEW_PREFS_KEY = 'mj.testing.evalProposalReview.prefs.v1' as const;

/** Persisted layout preferences stored via `UserInfoEngine.Instance`. */
export interface EvalProposalReviewPreferences {
  DiffLayout?: 'side-by-side' | 'stacked';
  WrapLines?: boolean;
  ShowEvidence?: boolean;
}

const DIGEST_PREVIEW_CHARS = 12; // Compact SHA-256 display prefix (full hex available in tooltip/copy)

@Component({
  standalone: true,
  selector: 'mj-eval-proposal-review',
  imports: [CommonModule, FormsModule, MJButtonDirective, MJEmptyStateComponent],
  templateUrl: './eval-proposal-review.component.html',
  styleUrls: ['./eval-proposal-review.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EvalProposalReviewComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private _proposal: EvalProposal | null = null;
  private _readOnly = false;
  private _nowMs: number | null = null;

  /** Proposal draft currently under human review. */
  @Input()
  public get Proposal(): EvalProposal | null {
    return this._proposal;
  }
  public set Proposal(value: EvalProposal | null) {
    this._proposal = value;
    this.PendingDecision = null;
    this.ReviewNotes = '';
    this.cdr.markForCheck();
  }

  /** Disable decision actions when viewing in read-only audit mode. */
  @Input()
  public get ReadOnly(): boolean {
    return this._readOnly;
  }
  public set ReadOnly(value: boolean) {
    this._readOnly = value;
    if (value) {
      this.PendingDecision = null;
      this.ReviewNotes = '';
    }
    this.cdr.markForCheck();
  }

  /** Optional deterministic clock override for expiry evaluation (tests & snapshots). */
  @Input()
  public get NowMs(): number | null {
    return this._nowMs;
  }
  public set NowMs(value: number | null) {
    this._nowMs = value;
    this.cdr.markForCheck();
  }

  /** Emitted after explicit human confirmation of Approve / RequestChanges / Reject. */
  @Output() ReviewAction = new EventEmitter<EvalProposalReviewActionEvent>();
  /** Emitted when the reviewer requests copying the full SHA-256 digest. */
  @Output() DigestCopyRequested = new EventEmitter<string>();

  public DiffLayout: 'side-by-side' | 'stacked' = 'side-by-side';
  public WrapLines = true;
  public ShowEvidence = true;
  public PendingDecision: EvalProposalReviewDecision | null = null;
  public ReviewNotes = '';

  public ngOnInit(): void {
    this.restorePreferences();
  }

  /** Effective timestamp used for expiry status checks. */
  private get effectiveNowMs(): number {
    return this._nowMs ?? Date.now();
  }

  /** True when the bound approval request has passed its expiry timestamp. */
  public get IsExpired(): boolean {
    const expiresAt = this._proposal?.ApprovalRequest?.ExpiresAt;
    if (!expiresAt) {
      return this._proposal?.Status === 'Expired';
    }
    return IsApprovalExpired(expiresAt, this.effectiveNowMs);
  }

  /** True when the bound approval has already been atomically claimed. */
  public get IsClaimed(): boolean {
    return this._proposal?.Status === 'Claimed' || this._proposal?.ApprovalRequest?.Status === 'Claimed';
  }

  /** True when the proposal passed PII scrubbing cleanly. */
  public get IsPiiVerifiedClean(): boolean {
    return Boolean(this._proposal?.RedactionProof?.VerifiedClean);
  }

  /** True when held-out cohort guard detected zero leakage/overfitting risk. */
  public get IsHeldOutSafe(): boolean {
    if (!this._proposal) {
      return false;
    }
    return (
      this._proposal.HeldOutSafety.CohortAccessChecked &&
      this._proposal.HeldOutSafety.HeldOutReadBlocked &&
      !this._proposal.HeldOutSafety.OverfitRiskDetected
    );
  }

  /** True when the reviewer is allowed to trigger a human-confirmed Approve decision. */
  public get CanApprove(): boolean {
    if (!this._proposal || this._readOnly || this.IsExpired || this.IsClaimed) {
      return false;
    }
    if (this._proposal.Status !== 'Pending' && this._proposal.Status !== 'ChangesRequested') {
      return false;
    }
    return this.IsPiiVerifiedClean && this.IsHeldOutSafe;
  }

  /** True when Request Changes or Reject actions remain available. */
  public get CanRequestOrReject(): boolean {
    if (!this._proposal || this._readOnly || this.IsExpired || this.IsClaimed) {
      return false;
    }
    return this._proposal.Status === 'Pending' || this._proposal.Status === 'ChangesRequested';
  }

  /** Truncated SHA-256 hex digest for compact badge display. */
  public get DigestPreview(): string {
    const digest = this._proposal?.PayloadDigestSha256 ?? '';
    return digest.length > DIGEST_PREVIEW_CHARS ? `${digest.slice(0, DIGEST_PREVIEW_CHARS)}…` : digest;
  }

  /** Opens the inline human confirmation step for the chosen decision. */
  public BeginDecision(decision: EvalProposalReviewDecision): void {
    if (decision === 'Approve' && !this.CanApprove) {
      return;
    }
    if ((decision === 'RequestChanges' || decision === 'Reject') && !this.CanRequestOrReject) {
      return;
    }
    this.PendingDecision = decision;
    this.cdr.markForCheck();
  }

  /** Cancels the inline confirmation step without mutating anything. */
  public CancelDecision(): void {
    this.PendingDecision = null;
    this.cdr.markForCheck();
  }

  /** Emits the explicitly confirmed human review decision. */
  public ConfirmDecision(): void {
    if (!this._proposal || !this.PendingDecision) {
      return;
    }
    if (this.PendingDecision === 'Approve' && !this.CanApprove) {
      return;
    }
    if (
      (this.PendingDecision === 'RequestChanges' || this.PendingDecision === 'Reject') &&
      !this.CanRequestOrReject
    ) {
      return;
    }
    const decision = this.PendingDecision;
    const notes = this.ReviewNotes.trim();
    this.ReviewAction.emit({
      Proposal: this._proposal,
      Decision: decision,
      Notes: notes.length > 0 ? notes : undefined,
      ConfirmedAt: new Date(this.effectiveNowMs).toISOString(),
    });
    this.PendingDecision = null;
    this.ReviewNotes = '';
    this.cdr.markForCheck();
  }

  /** Emits the full SHA-256 digest for copy handling by the host. */
  public RequestCopyDigest(): void {
    if (!this._proposal?.PayloadDigestSha256) {
      return;
    }
    this.DigestCopyRequested.emit(this._proposal.PayloadDigestSha256);
  }

  /** Toggles side-by-side vs stacked diff layout and persists via `UserInfoEngine.Instance`. */
  public SetDiffLayout(layout: 'side-by-side' | 'stacked'): void {
    this.DiffLayout = layout;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Toggles line wrapping in diff panes and persists via `UserInfoEngine.Instance`. */
  public ToggleWrapLines(): void {
    this.WrapLines = !this.WrapLines;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Toggles provenance evidence visibility and persists via `UserInfoEngine.Instance`. */
  public ToggleShowEvidence(): void {
    this.ShowEvidence = !this.ShowEvidence;
    this.persistPreferences();
    this.cdr.markForCheck();
  }

  /** Human-readable heading for the active confirmation step. */
  public get ConfirmationLabel(): string {
    switch (this.PendingDecision) {
      case 'Approve':
        return 'Confirm Approval (digest-bound single-use request)';
      case 'RequestChanges':
        return 'Confirm Request Changes';
      case 'Reject':
        return 'Confirm Rejection';
      default:
        return '';
    }
  }

  /** Css badge class derived from proposal severity. */
  public get SeverityBadgeClass(): string {
    switch (this._proposal?.Severity) {
      case 'Critical':
        return 'epr-badge epr-badge-error';
      case 'High':
        return 'epr-badge epr-badge-warning';
      case 'Medium':
        return 'epr-badge epr-badge-info';
      default:
        return 'epr-badge epr-badge-muted';
    }
  }

  private restorePreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(EVAL_PROPOSAL_REVIEW_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as EvalProposalReviewPreferences;
      if (parsed.DiffLayout === 'side-by-side' || parsed.DiffLayout === 'stacked') {
        this.DiffLayout = parsed.DiffLayout;
      }
      if (typeof parsed.WrapLines === 'boolean') {
        this.WrapLines = parsed.WrapLines;
      }
      if (typeof parsed.ShowEvidence === 'boolean') {
        this.ShowEvidence = parsed.ShowEvidence;
      }
      this.cdr.markForCheck();
    } catch {
      // Ignore corrupt preference payloads and retain defaults
    }
  }

  private persistPreferences(): void {
    try {
      const prefs: EvalProposalReviewPreferences = {
        DiffLayout: this.DiffLayout,
        WrapLines: this.WrapLines,
        ShowEvidence: this.ShowEvidence,
      };
      UserInfoEngine.Instance.SetSettingDebounced(
        EVAL_PROPOSAL_REVIEW_PREFS_KEY,
        JSON.stringify(prefs)
      );
    } catch {
      // Ignore unavailable UserInfoEngine in isolated environments
    }
  }
}
