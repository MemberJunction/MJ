/**
 * @fileoverview Standalone L1/L2 `<mj-eval-architect-queue-widget>` drop-in dashboard widget
 * listing Eval Architect proposals with severity/origin/status filters, multi-select batch
 * approval trigger, safety badges, and selection outputs.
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
import type { IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import {
  IsApprovalExpired,
  type EvalProposal,
  type EvalProposalKind,
  type EvalProposalOrigin,
  type EvalProposalSeverity,
  type EvalProposalStatus,
} from '@memberjunction/testing-engine-base';

/** `MJ: User Settings` key for `<mj-eval-architect-queue-widget>` filter preferences. */
export const EVAL_ARCHITECT_QUEUE_PREFS_KEY = 'mj.testing.evalArchitectQueue.prefs.v1' as const;

/** Persisted filter preferences stored via `UserInfoEngine.Instance`. */
export interface EvalArchitectQueuePreferences {
  SeverityFilter?: EvalProposalSeverity | 'All';
  OriginFilter?: EvalProposalOrigin | 'All';
  StatusFilter?: EvalProposalStatus | 'All';
  KindFilter?: EvalProposalKind | 'All';
}

const SEVERITY_RANK: Record<EvalProposalSeverity, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
};

const DIGEST_PREVIEW_CHARS = 8; // Short SHA-256 display snippet in queue rows

@Component({
  standalone: true,
  selector: 'mj-eval-architect-queue-widget',
  imports: [CommonModule, FormsModule, MJButtonDirective, MJEmptyStateComponent],
  templateUrl: './eval-architect-queue-widget.component.html',
  styleUrls: ['./eval-architect-queue-widget.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EvalArchitectQueueWidgetComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private _proposals: readonly EvalProposal[] = [];
  private _selectedProposalId: string | null = null;
  private _nowMs: number | null = null;
  private _suiteId: string | null = null;
  private _categories: readonly string[] | null = null;
  private readonly checkedIds = new Set<string>();
  private initialized = false;

  /** Full list of proposals supplied by the host dashboard or service. */
  @Input()
  public get Proposals(): readonly EvalProposal[] {
    return this._proposals;
  }
  public set Proposals(value: readonly EvalProposal[]) {
    this._proposals = value ?? [];
    const validIds = new Set(this._proposals.map((p) => p.Id));
    for (const id of Array.from(this.checkedIds)) {
      if (!validIds.has(id)) {
        this.checkedIds.delete(id);
      }
    }
    this.applyFilters();
  }

  /** Optional suite scope filter matching `TargetScope.SuiteId` (case-insensitive UUID match). */
  @Input()
  public get SuiteId(): string | null {
    return this._suiteId;
  }
  public set SuiteId(value: string | null) {
    this._suiteId = value;
    this.applyFilters();
  }

  /** Optional category filter matching proposal `Kind`, tags, or evidence `FindingCategory`. */
  @Input()
  public get Categories(): readonly string[] | null {
    return this._categories;
  }
  public set Categories(value: readonly string[] | null) {
    this._categories = value;
    this.applyFilters();
  }

  /** Optional multi-provider metadata context (matches sibling `@memberjunction/ng-testing` widgets). */
  @Input() Provider: IMetadataProvider | null = null;

  /** Currently focused/active proposal ID. */
  @Input()
  public get SelectedProposalId(): string | null {
    return this._selectedProposalId;
  }
  public set SelectedProposalId(value: string | null) {
    this._selectedProposalId = value;
    this.cdr.markForCheck();
  }

  /** Header title displayed above the queue. */
  @Input() Title = 'Eval Architect Proposal Queue';

  /** Optional deterministic clock override for expiry indicators. */
  @Input()
  public get NowMs(): number | null {
    return this._nowMs;
  }
  public set NowMs(value: number | null) {
    this._nowMs = value;
    this.applyFilters();
  }

  /** Emitted when a reviewer activates a row to open/inspect a proposal (emits proposal ID). */
  @Output() OpenProposal = new EventEmitter<string>();
  /** Emitted when the active focused proposal changes (carries the full proposal object). */
  @Output() ProposalSelected = new EventEmitter<EvalProposal | null>();
  /** Emitted whenever the multi-select checkbox selection changes. */
  @Output() SelectionChanged = new EventEmitter<EvalProposal[]>();
  /** Emitted when the user requests batch review approval for safe pending proposals. */
  @Output() ApproveBatch = new EventEmitter<string[]>();

  public readonly SeverityOptions: ReadonlyArray<EvalProposalSeverity | 'All'> = [
    'All',
    'Critical',
    'High',
    'Medium',
    'Low',
  ];
  public readonly OriginOptions: ReadonlyArray<EvalProposalOrigin | 'All'> = [
    'All',
    'EvalArchitect',
    'CanaryLoss',
    'HarborImport',
    'Manual',
  ];
  public readonly StatusOptions: ReadonlyArray<EvalProposalStatus | 'All'> = [
    'Pending',
    'All',
    'Approved',
    'ChangesRequested',
    'Rejected',
    'Claimed',
    'Expired',
  ];
  public readonly KindOptions: ReadonlyArray<EvalProposalKind | 'All'> = [
    'All',
    'NewTestCase',
    'RubricAdjustment',
    'CalibrationCase',
    'SuiteCohortRecommendation',
  ];

  public SeverityFilter: EvalProposalSeverity | 'All' = 'All';
  public OriginFilter: EvalProposalOrigin | 'All' = 'All';
  public StatusFilter: EvalProposalStatus | 'All' = 'Pending';
  public KindFilter: EvalProposalKind | 'All' = 'All';
  public SearchQuery = '';
  public FilteredProposals: EvalProposal[] = [];

  public ngOnInit(): void {
    this.initialized = true;
    this.restorePreferences();
    this.applyFilters();
  }

  /** Count of pending, unexpired proposals matching the current suite/category scope. */
  public get PendingCount(): number {
    return this._proposals.filter(
      (p) => this.matchesScopeInputs(p) && p.Status === 'Pending' && !this.IsProposalExpired(p)
    ).length;
  }

  /** Checked proposal IDs currently visible after filters that are eligible for safe approval. */
  public get SelectedEligibleIds(): string[] {
    return this.FilteredProposals
      .filter((p) => this.checkedIds.has(p.Id) && this.IsBatchEligible(p))
      .map((p) => p.Id);
  }

  /** True when the given proposal is checked in the multi-select set. */
  public IsChecked(proposalId: string): boolean {
    return this.checkedIds.has(proposalId);
  }

  /** True when the proposal's bound approval has expired. */
  public IsProposalExpired(proposal: EvalProposal): boolean {
    const expiresAt = proposal.ApprovalRequest?.ExpiresAt;
    if (!expiresAt) {
      return proposal.Status === 'Expired';
    }
    return IsApprovalExpired(expiresAt, this._nowMs ?? Date.now());
  }

  /** True when a proposal is clean, held-out safe, pending, and unexpired. */
  public IsBatchEligible(proposal: EvalProposal): boolean {
    return (
      proposal.Status === 'Pending' &&
      !this.IsProposalExpired(proposal) &&
      proposal.RedactionProof.VerifiedClean &&
      !proposal.HeldOutSafety.OverfitRiskDetected
    );
  }

  /** Sets severity chip filter and persists via `UserInfoEngine.Instance`. */
  public SetSeverityFilter(severity: EvalProposalSeverity | 'All'): void {
    this.SeverityFilter = severity;
    this.persistPreferences();
    this.applyFilters();
  }

  /** Sets origin filter and persists via `UserInfoEngine.Instance`. */
  public SetOriginFilter(origin: EvalProposalOrigin | 'All'): void {
    this.OriginFilter = origin;
    this.persistPreferences();
    this.applyFilters();
  }

  /** Sets status filter and persists via `UserInfoEngine.Instance`. */
  public SetStatusFilter(status: EvalProposalStatus | 'All'): void {
    this.StatusFilter = status;
    this.persistPreferences();
    this.applyFilters();
  }

  /** Sets kind filter and persists via `UserInfoEngine.Instance`. */
  public SetKindFilter(kind: EvalProposalKind | 'All'): void {
    this.KindFilter = kind;
    this.persistPreferences();
    this.applyFilters();
  }

  /** Updates live text search filter. */
  public SetSearchQuery(query: string): void {
    this.SearchQuery = query;
    this.applyFilters();
  }

  /** Selects and opens a proposal row, emitting its ID via `OpenProposal` and object via `ProposalSelected`. */
  public SelectRow(proposal: EvalProposal): void {
    this._selectedProposalId = proposal.Id;
    this.ProposalSelected.emit(proposal);
    this.OpenProposal.emit(proposal.Id);
    this.cdr.markForCheck();
  }

  /** Toggles checkbox selection for one proposal. */
  public ToggleChecked(proposal: EvalProposal, event?: Event): void {
    event?.stopPropagation();
    if (this.checkedIds.has(proposal.Id)) {
      this.checkedIds.delete(proposal.Id);
    } else {
      this.checkedIds.add(proposal.Id);
    }
    this.emitSelectionChanged();
    this.cdr.markForCheck();
  }

  /** Emits the eligible selected proposal IDs for host-confirmed batch approval. */
  public TriggerApproveBatch(): void {
    const eligible = this.SelectedEligibleIds;
    if (eligible.length === 0) {
      return;
    }
    this.ApproveBatch.emit(eligible);
  }

  /** Clears all filters back to defaults and persists via `UserInfoEngine.Instance`. */
  public ResetFilters(): void {
    this.SeverityFilter = 'All';
    this.OriginFilter = 'All';
    this.StatusFilter = 'All';
    this.KindFilter = 'All';
    this.SearchQuery = '';
    this.persistPreferences();
    this.applyFilters();
  }

  /** Short digest snippet for compact row metadata. */
  public DigestSnippet(digest: string): string {
    return digest.length > DIGEST_PREVIEW_CHARS ? `${digest.slice(0, DIGEST_PREVIEW_CHARS)}…` : digest;
  }

  /** Resolves primary origin tag shown on a queue row. */
  public PrimaryOrigin(proposal: EvalProposal): EvalProposalOrigin {
    const canaryEvidence = proposal.Evidence.some((e) => e.Origin === 'CanaryLoss');
    if (canaryEvidence) {
      return 'CanaryLoss';
    }
    return proposal.SourceAttribution.Origin;
  }

  /** Css class for severity badge. */
  public SeverityClass(severity: EvalProposalSeverity): string {
    switch (severity) {
      case 'Critical':
        return 'eaq-badge eaq-badge-error';
      case 'High':
        return 'eaq-badge eaq-badge-warning';
      case 'Medium':
        return 'eaq-badge eaq-badge-info';
      default:
        return 'eaq-badge eaq-badge-muted';
    }
  }

  private emitSelectionChanged(): void {
    const selected = this._proposals.filter((p) => this.checkedIds.has(p.Id));
    this.SelectionChanged.emit(selected);
  }

  private matchesScopeInputs(proposal: EvalProposal): boolean {
    if (this._suiteId && this._suiteId.trim().length > 0) {
      if (!proposal.TargetScope.SuiteId || !UUIDsEqual(proposal.TargetScope.SuiteId, this._suiteId)) {
        return false;
      }
    }
    if (this._categories && this._categories.length > 0) {
      const wanted = new Set(this._categories.map((c) => c.trim().toLowerCase()).filter((c) => c.length > 0));
      if (wanted.size > 0) {
        const candidates = [
          proposal.Kind.toLowerCase(),
          ...proposal.Payload.Tags.map((t) => t.toLowerCase()),
          ...proposal.Evidence
            .map((e) => e.FindingCategory?.toLowerCase() ?? '')
            .filter((c) => c.length > 0),
        ];
        if (!candidates.some((c) => wanted.has(c))) {
          return false;
        }
      }
    }
    return true;
  }

  private matchesOrigin(proposal: EvalProposal): boolean {
    if (this.OriginFilter === 'All') {
      return true;
    }
    if (proposal.SourceAttribution.Origin === this.OriginFilter) {
      return true;
    }
    return proposal.Evidence.some((e) => e.Origin === this.OriginFilter);
  }

  private applyFilters(): void {
    const query = this.SearchQuery.trim().toLowerCase();
    this.FilteredProposals = this._proposals
      .filter((p) => {
        if (!this.matchesScopeInputs(p)) {
          return false;
        }
        if (this.SeverityFilter !== 'All' && p.Severity !== this.SeverityFilter) {
          return false;
        }
        if (!this.matchesOrigin(p)) {
          return false;
        }
        if (this.StatusFilter !== 'All') {
          const effectiveStatus = this.IsProposalExpired(p) && p.Status === 'Pending' ? 'Expired' : p.Status;
          if (effectiveStatus !== this.StatusFilter) {
            return false;
          }
        }
        if (this.KindFilter !== 'All' && p.Kind !== this.KindFilter) {
          return false;
        }
        if (query.length > 0) {
          const haystack = `${p.Title} ${p.Summary} ${p.PayloadDigestSha256} ${p.Payload.Tags.join(' ')}`.toLowerCase();
          if (!haystack.includes(query)) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        const severityDiff = SEVERITY_RANK[a.Severity] - SEVERITY_RANK[b.Severity];
        if (severityDiff !== 0) {
          return severityDiff;
        }
        return b.CreatedAt.localeCompare(a.CreatedAt);
      });

    // Prune checked selections hidden by active filters so batch approval never touches off-screen rows
    const visibleIds = new Set(this.FilteredProposals.map((p) => p.Id));
    let pruned = false;
    for (const id of Array.from(this.checkedIds)) {
      if (!visibleIds.has(id)) {
        this.checkedIds.delete(id);
        pruned = true;
      }
    }
    if (pruned && this.initialized) {
      this.emitSelectionChanged();
    }
    this.cdr.markForCheck();
  }

  private restorePreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(EVAL_ARCHITECT_QUEUE_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as EvalArchitectQueuePreferences;
      if (parsed.SeverityFilter && this.SeverityOptions.includes(parsed.SeverityFilter)) {
        this.SeverityFilter = parsed.SeverityFilter;
      }
      if (parsed.OriginFilter && this.OriginOptions.includes(parsed.OriginFilter)) {
        this.OriginFilter = parsed.OriginFilter;
      }
      if (parsed.StatusFilter && this.StatusOptions.includes(parsed.StatusFilter)) {
        this.StatusFilter = parsed.StatusFilter;
      }
      if (parsed.KindFilter && this.KindOptions.includes(parsed.KindFilter)) {
        this.KindFilter = parsed.KindFilter;
      }
    } catch {
      // Ignore corrupt preference payloads and retain defaults
    }
  }

  private persistPreferences(): void {
    try {
      const prefs: EvalArchitectQueuePreferences = {
        SeverityFilter: this.SeverityFilter,
        OriginFilter: this.OriginFilter,
        StatusFilter: this.StatusFilter,
        KindFilter: this.KindFilter,
      };
      UserInfoEngine.Instance.SetSettingDebounced(
        EVAL_ARCHITECT_QUEUE_PREFS_KEY,
        JSON.stringify(prefs)
      );
    } catch {
      // Ignore unavailable UserInfoEngine in isolated environments
    }
  }
}
