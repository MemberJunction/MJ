import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import type { ColDef, GridOptions, RowClickedEvent } from 'ag-grid-community';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type {
  CommsInspectJurisdictionInput,
  CommsInspectJurisdictionOutput,
  CommsJurisdictionEffectiveRegime,
  MJCommunicationBaseMessageTypeEntity,
  MJCommunicationComplianceRegimeEntity,
  MJCommunicationComplianceRegimeJurisdictionEntity,
  MJCommunicationComplianceRegimeRuleEntity,
  MJCommunicationComplianceRuleTypeEntity,
  MJJurisdictionEntity,
  MJJurisdictionMemberEntity,
} from '@memberjunction/core-entities';
import { GroupByUUID, IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  CommsGridTheme,
  ExecuteCommsRemoteOp,
  OpenCommsEntityRecord,
  OpenNewCommsEntityRecord,
  type CommsAdminLoadedMetadata,
  type JurisdictionTreeNode,
} from './communications-admin.types';

type RegimeRuleMessageClassOption = '' | NonNullable<MJCommunicationComplianceRegimeRuleEntity['MessageClass']>;

@Component({
  selector: 'mj-comms-regimes-jurisdictions-tab',
  standalone: true,
  imports: [FormsModule, MJButtonDirective, AgGridAngular],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./communications-admin.css'],
  templateUrl: './comms-regimes-jurisdictions-tab.component.html',
})
export class CommsRegimesJurisdictionsTabComponent extends BaseAngularComponent {
  /** Maximum depth traversed when expanding the jurisdiction membership graph to avoid cycles. */
  private static readonly MAX_TREE_DEPTH = 8;

  private readonly cdr = inject(ChangeDetectorRef);
  private _metadata: CommsAdminLoadedMetadata | null = null;
  private ruleTypesById = new UUIDMap<MJCommunicationComplianceRuleTypeEntity>();
  private baseMessageTypesById = new UUIDMap<MJCommunicationBaseMessageTypeEntity>();
  private jurisdictionsById = new UUIDMap<MJJurisdictionEntity>();
  private directRegimeCountsByJurisdiction = new UUIDMap<number>();

  @Input()
  public set Metadata(value: CommsAdminLoadedMetadata | null) {
    this._metadata = value;
    this.ruleTypesById = IndexByUUID(value?.RuleTypes ?? [], (rt) => rt.ID);
    this.baseMessageTypesById = IndexByUUID(value?.BaseMessageTypes ?? [], (bmt) => bmt.ID);
    this.jurisdictionsById = IndexByUUID(value?.Jurisdictions ?? [], (j) => j.ID);
    this.rebuildDirectRegimeCounts();
    this.syncSelectedRegime();
    this.syncSelectedJurisdiction();
    this.buildJurisdictionTree();
  }
  public get Metadata(): CommsAdminLoadedMetadata | null {
    return this._metadata;
  }

  @Output() public RefreshRequested = new EventEmitter<void>();
  @Output() public TestInSimulatorRequested = new EventEmitter<string>();

  public SelectedRegime: MJCommunicationComplianceRegimeEntity | null = null;
  public readonly GridTheme = CommsGridTheme();
  public readonly GridOptions: GridOptions = {
    domLayout: 'autoHeight',
    suppressCellFocus: true,
    rowSelection: { mode: 'singleRow' },
  };
  public readonly RegimeCols: ColDef[] = [
    { field: 'Name', headerName: 'Regime', flex: 2 },
    { field: 'AppliesBy', headerName: 'Applies By', flex: 2 },
    { field: 'Status', headerName: 'Status', flex: 1 },
  ];

  public BusyRegimeId: string | null = null;
  public IsSavingRule = false;
  public IsSavingJurisdiction = false;
  public IsSavingMembership = false;
  public IsInspectingJurisdiction = false;
  public ErrorMessage = '';
  public StatusMessage = '';
  public JurisdictionTree: JurisdictionTreeNode[] = [];
  public JurisdictionSearchText = '';
  public SelectedJurisdiction: MJJurisdictionEntity | null = null;
  public SelectedParentToAttachId = '';
  public SelectedChildToAddId = '';
  public ServerInspection: CommsInspectJurisdictionOutput | null = null;

  public NewRuleTypeId = '';
  public NewRuleMessageClass: RegimeRuleMessageClassOption = '';
  public NewRuleBaseMessageTypeId = '';
  public NewRuleNotes = '';
  public NewJurisdictionId = '';

  public get SelectedRegimeRules(): MJCommunicationComplianceRegimeRuleEntity[] {
    if (!this.SelectedRegime || !this._metadata) return [];
    const regimeId = this.SelectedRegime.ID;
    return this._metadata.RegimeRules.filter((r) => UUIDsEqual(r.CommunicationComplianceRegimeID, regimeId));
  }

  public get SelectedRegimeJurisdictions(): MJCommunicationComplianceRegimeJurisdictionEntity[] {
    if (!this.SelectedRegime || !this._metadata) return [];
    const regimeId = this.SelectedRegime.ID;
    return this._metadata.RegimeJurisdictions.filter((j) =>
      UUIDsEqual(j.CommunicationComplianceRegimeID, regimeId),
    );
  }

  public get AvailableJurisdictions(): MJJurisdictionEntity[] {
    const all = this._metadata?.Jurisdictions ?? [];
    const mappedIds = new UUIDSet(this.SelectedRegimeJurisdictions.map((m) => m.JurisdictionID));
    return all.filter((j) => !mappedIds.Has(j.ID));
  }

  public get FilteredJurisdictionTree(): JurisdictionTreeNode[] {
    const q = this.JurisdictionSearchText.trim().toLowerCase();
    if (!q) return this.JurisdictionTree;
    return this.JurisdictionTree.filter(
      (n) =>
        n.Jurisdiction.Name.toLowerCase().includes(q) ||
        (n.Jurisdiction.Code ?? '').toLowerCase().includes(q),
    );
  }

  public get SelectedParentMemberships(): MJJurisdictionMemberEntity[] {
    if (!this.SelectedJurisdiction || !this._metadata) return [];
    const id = this.SelectedJurisdiction.ID;
    return this._metadata.JurisdictionMembers.filter((m) => UUIDsEqual(m.MemberJurisdictionID, id));
  }

  public get SelectedChildMemberships(): MJJurisdictionMemberEntity[] {
    if (!this.SelectedJurisdiction || !this._metadata) return [];
    const id = this.SelectedJurisdiction.ID;
    return this._metadata.JurisdictionMembers.filter((m) => UUIDsEqual(m.GroupJurisdictionID, id));
  }

  public get AvailableParentJurisdictions(): MJJurisdictionEntity[] {
    if (!this.SelectedJurisdiction || !this._metadata) return [];
    const selfId = this.SelectedJurisdiction.ID;
    const directParents = new UUIDSet(this.SelectedParentMemberships.map((m) => m.GroupJurisdictionID));
    const descendants = this.collectDescendants(selfId);
    return this._metadata.Jurisdictions.filter(
      (j) => !UUIDsEqual(j.ID, selfId) && !directParents.Has(j.ID) && !descendants.Has(j.ID),
    );
  }

  public get AvailableChildJurisdictions(): MJJurisdictionEntity[] {
    if (!this.SelectedJurisdiction || !this._metadata) return [];
    const selfId = this.SelectedJurisdiction.ID;
    const directChildren = new UUIDSet(this.SelectedChildMemberships.map((m) => m.MemberJurisdictionID));
    const ancestors = this.collectAncestors(selfId);
    return this._metadata.Jurisdictions.filter(
      (j) => !UUIDsEqual(j.ID, selfId) && !directChildren.Has(j.ID) && !ancestors.Has(j.ID),
    );
  }

  public get EffectiveRegimes(): CommsJurisdictionEffectiveRegime[] {
    if (
      this.ServerInspection?.Success &&
      this.SelectedJurisdiction &&
      UUIDsEqual(this.ServerInspection.JurisdictionID, this.SelectedJurisdiction.ID) &&
      this.ServerInspection.EffectiveRegimes
    ) {
      return this.ServerInspection.EffectiveRegimes;
    }
    return this.computeLocalEffectiveRegimes();
  }

  public get ResolvedTimezones(): string[] {
    if (
      this.ServerInspection?.Success &&
      this.SelectedJurisdiction &&
      UUIDsEqual(this.ServerInspection.JurisdictionID, this.SelectedJurisdiction.ID)
    ) {
      return this.ServerInspection.Timezones ?? [];
    }
    return [];
  }

  public GetDirectRegimeCount(jurisdictionId: string): number {
    return this.directRegimeCountsByJurisdiction.Get(jurisdictionId) ?? 0;
  }

  public IsJurisdictionSelected(jurisdiction: MJJurisdictionEntity): boolean {
    return Boolean(this.SelectedJurisdiction && UUIDsEqual(this.SelectedJurisdiction.ID, jurisdiction.ID));
  }

  public CreateNewJurisdiction(): void {
    OpenNewCommsEntityRecord('MJ: Jurisdictions');
  }

  public OpenJurisdictionForm(jurisdiction: MJJurisdictionEntity): void {
    OpenCommsEntityRecord('MJ: Jurisdictions', jurisdiction.ID);
  }

  public OpenRegimeForm(regime: MJCommunicationComplianceRegimeEntity): void {
    OpenCommsEntityRecord('MJ: Communication Compliance Regimes', regime.ID);
  }

  public SelectJurisdiction(jurisdiction: MJJurisdictionEntity): void {
    this.SelectedJurisdiction = jurisdiction;
    this.SelectedParentToAttachId = '';
    this.SelectedChildToAddId = '';
    this.ServerInspection = null;
    this.cdr.markForCheck();
    void this.inspectSelectedJurisdiction(jurisdiction.ID);
  }

  public TestSelectedInGateSimulator(): void {
    if (!this.SelectedJurisdiction) return;
    this.TestInSimulatorRequested.emit(this.SelectedJurisdiction.ID);
  }

  public FormatJurisdictionLabel(jurisdictionId: string): string {
    const j = this.jurisdictionsById.Get(jurisdictionId);
    if (!j) return jurisdictionId;
    return j.Code ? `${j.Name} (${j.Code})` : j.Name;
  }

  public async AttachParentJurisdiction(): Promise<void> {
    if (!this.SelectedJurisdiction || !this.SelectedParentToAttachId) return;
    await this.createJurisdictionMembership(this.SelectedParentToAttachId, this.SelectedJurisdiction.ID);
    this.SelectedParentToAttachId = '';
  }

  public async AddChildJurisdiction(): Promise<void> {
    if (!this.SelectedJurisdiction || !this.SelectedChildToAddId) return;
    await this.createJurisdictionMembership(this.SelectedJurisdiction.ID, this.SelectedChildToAddId);
    this.SelectedChildToAddId = '';
  }

  public async RemoveJurisdictionMembership(edge: MJJurisdictionMemberEntity): Promise<void> {
    this.BusyRegimeId = edge.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      if (!(await edge.Delete())) {
        throw new Error(edge.LatestResult?.CompleteMessage || 'Failed to remove jurisdiction membership.');
      }
      if (this._metadata) {
        this._metadata = {
          ...this._metadata,
          JurisdictionMembers: this._metadata.JurisdictionMembers.filter((m) => !UUIDsEqual(m.ID, edge.ID)),
        };
        this.buildJurisdictionTree();
      }
      this.StatusMessage = 'Removed jurisdiction membership.';
      if (this.SelectedJurisdiction) {
        void this.inspectSelectedJurisdiction(this.SelectedJurisdiction.ID);
      }
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to remove jurisdiction membership.';
    } finally {
      this.BusyRegimeId = null;
      this.cdr.markForCheck();
    }
  }

  public OnRegimeRowClicked(event: RowClickedEvent): void {
    this.SelectedRegime = (event.data as MJCommunicationComplianceRegimeEntity | undefined) ?? null;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.NewJurisdictionId = '';
    this.cdr.markForCheck();
  }

  public ResolveRuleTypeName(rule: MJCommunicationComplianceRegimeRuleEntity): string {
    return rule.CommunicationComplianceRuleType || this.ruleTypesById.Get(rule.CommunicationComplianceRuleTypeID)?.Name || rule.CommunicationComplianceRuleTypeID;
  }

  public ResolveChannelName(rule: MJCommunicationComplianceRegimeRuleEntity): string {
    if (!rule.BaseMessageTypeID) return 'All Channels';
    return rule.BaseMessageType || this.baseMessageTypesById.Get(rule.BaseMessageTypeID)?.Type || rule.BaseMessageTypeID;
  }

  public ResolveJurisdictionName(mapping: MJCommunicationComplianceRegimeJurisdictionEntity): string {
    return mapping.Jurisdiction || this.jurisdictionsById.Get(mapping.JurisdictionID)?.Name || mapping.JurisdictionID;
  }

  public ResolveJurisdictionCode(mapping: MJCommunicationComplianceRegimeJurisdictionEntity): string {
    return this.jurisdictionsById.Get(mapping.JurisdictionID)?.Code || 'Region';
  }

  public async ToggleRegimeStatus(regime: MJCommunicationComplianceRegimeEntity): Promise<void> {
    this.BusyRegimeId = regime.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    const previousStatus = regime.Status;
    try {
      regime.Status = previousStatus === 'Active' ? 'Disabled' : 'Active';
      if (!(await regime.Save())) {
        throw new Error(regime.LatestResult?.CompleteMessage || 'Failed to update regime.');
      }
      this.StatusMessage = `Updated regime ${regime.Name} to ${regime.Status}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      regime.Status = previousStatus;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to update regime.';
    } finally {
      this.BusyRegimeId = null;
      this.cdr.markForCheck();
    }
  }

  public async ToggleRuleStatus(rule: MJCommunicationComplianceRegimeRuleEntity): Promise<void> {
    this.BusyRegimeId = rule.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    const previousStatus = rule.Status;
    try {
      rule.Status = previousStatus === 'Active' ? 'Disabled' : 'Active';
      if (!(await rule.Save())) {
        throw new Error(rule.LatestResult?.CompleteMessage || 'Failed to update regime rule.');
      }
      this.StatusMessage = `Rule ${this.ResolveRuleTypeName(rule)} set to ${rule.Status}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      rule.Status = previousStatus;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to update regime rule.';
    } finally {
      this.BusyRegimeId = null;
      this.cdr.markForCheck();
    }
  }

  public async AddRegimeRule(): Promise<void> {
    if (!this.SelectedRegime || !this.NewRuleTypeId) return;
    this.IsSavingRule = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const provider = this.ProviderToUse;
      const rule = await provider.GetEntityObject<MJCommunicationComplianceRegimeRuleEntity>(
        'MJ: Communication Compliance Regime Rules',
        provider.CurrentUser,
      );
      rule.CommunicationComplianceRegimeID = this.SelectedRegime.ID;
      rule.CommunicationComplianceRuleTypeID = this.NewRuleTypeId;
      rule.MessageClass = this.NewRuleMessageClass || null;
      rule.BaseMessageTypeID = this.NewRuleBaseMessageTypeId || null;
      rule.Notes = this.NewRuleNotes.trim() || null;
      rule.Status = 'Active';

      if (!(await rule.Save())) {
        throw new Error(rule.LatestResult?.CompleteMessage || 'Failed to add regime rule.');
      }
      this.resetRuleForm();
      this.StatusMessage = `Added rule to ${this.SelectedRegime.Name}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to add regime rule.';
    } finally {
      this.IsSavingRule = false;
      this.cdr.markForCheck();
    }
  }

  public async AddRegimeJurisdiction(): Promise<void> {
    if (!this.SelectedRegime || !this.NewJurisdictionId) return;
    this.IsSavingJurisdiction = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const provider = this.ProviderToUse;
      const mapping = await provider.GetEntityObject<MJCommunicationComplianceRegimeJurisdictionEntity>(
        'MJ: Communication Compliance Regime Jurisdictions',
        provider.CurrentUser,
      );
      mapping.CommunicationComplianceRegimeID = this.SelectedRegime.ID;
      mapping.JurisdictionID = this.NewJurisdictionId;

      if (!(await mapping.Save())) {
        throw new Error(mapping.LatestResult?.CompleteMessage || 'Failed to add regime jurisdiction.');
      }
      this.NewJurisdictionId = '';
      this.StatusMessage = `Added jurisdiction to ${this.SelectedRegime.Name}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to add regime jurisdiction.';
    } finally {
      this.IsSavingJurisdiction = false;
      this.cdr.markForCheck();
    }
  }

  public async RemoveRegimeJurisdiction(mapping: MJCommunicationComplianceRegimeJurisdictionEntity): Promise<void> {
    this.BusyRegimeId = mapping.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      if (!(await mapping.Delete())) {
        throw new Error(mapping.LatestResult?.CompleteMessage || 'Failed to remove regime jurisdiction.');
      }
      this.StatusMessage = `Removed jurisdiction ${this.ResolveJurisdictionName(mapping)}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to remove regime jurisdiction.';
    } finally {
      this.BusyRegimeId = null;
      this.cdr.markForCheck();
    }
  }

  public IsBusy(id: string): boolean {
    return UUIDsEqual(this.BusyRegimeId, id);
  }

  private async createJurisdictionMembership(groupId: string, memberId: string): Promise<void> {
    this.IsSavingMembership = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const provider = this.ProviderToUse;
      const edge = await provider.GetEntityObject<MJJurisdictionMemberEntity>(
        'MJ: Jurisdiction Members',
        provider.CurrentUser,
      );
      edge.GroupJurisdictionID = groupId;
      edge.MemberJurisdictionID = memberId;
      if (!(await edge.Save())) {
        throw new Error(edge.LatestResult?.CompleteMessage || 'Failed to save jurisdiction membership.');
      }
      if (this._metadata) {
        this._metadata = {
          ...this._metadata,
          JurisdictionMembers: [...this._metadata.JurisdictionMembers, edge],
        };
        this.buildJurisdictionTree();
      }
      this.StatusMessage = `Added ${this.FormatJurisdictionLabel(memberId)} under ${this.FormatJurisdictionLabel(groupId)}.`;
      if (this.SelectedJurisdiction) {
        void this.inspectSelectedJurisdiction(this.SelectedJurisdiction.ID);
      }
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to save jurisdiction membership.';
    } finally {
      this.IsSavingMembership = false;
      this.cdr.markForCheck();
    }
  }

  private async inspectSelectedJurisdiction(jurisdictionId: string): Promise<void> {
    this.IsInspectingJurisdiction = true;
    this.cdr.markForCheck();
    try {
      const output = await ExecuteCommsRemoteOp<CommsInspectJurisdictionInput, CommsInspectJurisdictionOutput>(
        this.ProviderToUse,
        'Communications.InspectJurisdiction',
        { JurisdictionID: jurisdictionId },
      );
      if (this.SelectedJurisdiction && UUIDsEqual(this.SelectedJurisdiction.ID, jurisdictionId)) {
        this.ServerInspection = output;
      }
    } catch {
      // Fall back gracefully to locally computed rollup if remote op provider is unavailable
    } finally {
      this.IsInspectingJurisdiction = false;
      this.cdr.markForCheck();
    }
  }

  private computeLocalEffectiveRegimes(): CommsJurisdictionEffectiveRegime[] {
    if (!this.SelectedJurisdiction || !this._metadata) return [];
    const targetId = this.SelectedJurisdiction.ID;
    const expanded = this.expandJurisdictionAncestors(targetId);
    const expandedRank = new Map<string, number>();
    expanded.forEach((id, idx) => expandedRank.set(id.toLowerCase(), idx));

    const mappingsByRegime = GroupByUUID(
      this._metadata.RegimeJurisdictions,
      (rj) => rj.CommunicationComplianceRegimeID,
    );
    const rulesByRegime = GroupByUUID(
      this._metadata.RegimeRules,
      (rr) => rr.CommunicationComplianceRegimeID,
    );

    const out: CommsJurisdictionEffectiveRegime[] = [];
    for (const regime of this._metadata.Regimes) {
      const mappings = mappingsByRegime.Get(regime.ID) ?? [];
      let bestMatchId: string | null = null;
      let bestRank = Number.POSITIVE_INFINITY;
      for (const m of mappings) {
        const rank = expandedRank.get(m.JurisdictionID.toLowerCase());
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestMatchId = m.JurisdictionID;
        }
      }
      if (!bestMatchId) continue;
      const matched = this.jurisdictionsById.Get(bestMatchId);
      const activeRuleCount = (rulesByRegime.Get(regime.ID) ?? []).filter((r) => r.Status === 'Active').length;
      out.push({
        RegimeID: regime.ID,
        RegimeName: regime.Name,
        Status: regime.Status,
        AppliesBy: regime.AppliesBy,
        IsDirect: UUIDsEqual(bestMatchId, targetId),
        MatchedJurisdictionID: bestMatchId,
        MatchedJurisdictionCode: matched?.Code ?? '',
        MatchedJurisdictionName: matched?.Name ?? bestMatchId,
        ActiveRuleCount: activeRuleCount,
      });
    }
    return out.sort((a, b) => (a.IsDirect !== b.IsDirect ? (a.IsDirect ? -1 : 1) : a.RegimeName.localeCompare(b.RegimeName)));
  }

  private expandJurisdictionAncestors(startId: string): string[] {
    const parentsByMember = GroupByUUID(
      this._metadata?.JurisdictionMembers ?? [],
      (m) => m.MemberJurisdictionID,
    );
    const visited = new UUIDSet();
    const ordered: string[] = [];
    const queue: string[] = [startId];
    visited.Add(startId);
    while (queue.length > 0) {
      const current = queue.shift()!;
      ordered.push(current);
      for (const edge of parentsByMember.Get(current) ?? []) {
        if (!visited.Has(edge.GroupJurisdictionID)) {
          visited.Add(edge.GroupJurisdictionID);
          queue.push(edge.GroupJurisdictionID);
        }
      }
    }
    return ordered;
  }

  private collectAncestors(startId: string): UUIDSet {
    const all = this.expandJurisdictionAncestors(startId);
    const set = new UUIDSet();
    for (const id of all) {
      if (!UUIDsEqual(id, startId)) set.Add(id);
    }
    return set;
  }

  private collectDescendants(startId: string): UUIDSet {
    const childrenByGroup = GroupByUUID(
      this._metadata?.JurisdictionMembers ?? [],
      (m) => m.GroupJurisdictionID,
    );
    const visited = new UUIDSet();
    const queue: string[] = [startId];
    visited.Add(startId);
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of childrenByGroup.Get(current) ?? []) {
        if (!visited.Has(edge.MemberJurisdictionID)) {
          visited.Add(edge.MemberJurisdictionID);
          queue.push(edge.MemberJurisdictionID);
        }
      }
    }
    visited.Delete(startId);
    return visited;
  }

  private rebuildDirectRegimeCounts(): void {
    const counts = new UUIDMap<number>();
    for (const m of this._metadata?.RegimeJurisdictions ?? []) {
      counts.Set(m.JurisdictionID, (counts.Get(m.JurisdictionID) ?? 0) + 1);
    }
    this.directRegimeCountsByJurisdiction = counts;
  }

  private resetRuleForm(): void {
    this.NewRuleTypeId = '';
    this.NewRuleMessageClass = '';
    this.NewRuleBaseMessageTypeId = '';
    this.NewRuleNotes = '';
  }

  private syncSelectedRegime(): void {
    if (!this.SelectedRegime) return;
    const selectedId = this.SelectedRegime.ID;
    this.SelectedRegime = (this._metadata?.Regimes ?? []).find((r) => UUIDsEqual(r.ID, selectedId)) ?? null;
  }

  private syncSelectedJurisdiction(): void {
    if (!this.SelectedJurisdiction) return;
    const selectedId = this.SelectedJurisdiction.ID;
    this.SelectedJurisdiction = (this._metadata?.Jurisdictions ?? []).find((j) => UUIDsEqual(j.ID, selectedId)) ?? null;
  }

  private buildJurisdictionTree(): void {
    const jurisdictions = this._metadata?.Jurisdictions ?? [];
    const members = this._metadata?.JurisdictionMembers ?? [];
    const membersByGroup = GroupByUUID(members, (m) => m.GroupJurisdictionID);

    const childIds = new UUIDSet(members.map((m) => m.MemberJurisdictionID));
    const roots = jurisdictions.filter((j) => !childIds.Has(j.ID));
    const out: JurisdictionTreeNode[] = [];
    const visited = new Set<string>();

    const visit = (j: MJJurisdictionEntity, depth: number) => {
      const key = `${j.ID.toLowerCase()}:${depth}`;
      if (visited.has(key) || depth > CommsRegimesJurisdictionsTabComponent.MAX_TREE_DEPTH) return;
      visited.add(key);
      out.push({ Jurisdiction: j, Depth: depth, Children: [] });
      for (const m of membersByGroup.Get(j.ID) ?? []) {
        const child = this.jurisdictionsById.Get(m.MemberJurisdictionID);
        if (child) visit(child, depth + 1);
      }
    };

    for (const r of roots) visit(r, 0);
    this.JurisdictionTree = out;
  }
}
