import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnChanges,
    Output,
    SimpleChanges,
    inject,
} from '@angular/core';
import {
    BaseRemotableOperation,
    RunView,
    type IMetadataProvider,
} from '@memberjunction/core';
import {
    MJAIAgentChannelPolicyRuleEntity,
    MJAIAgentEntity,
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
    MJAIBridgeAgentIdentityEntity,
    MJInboxAccountEntity,
    MJInboxMessageEntity,
    MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    AGENT_CHANNEL_RULE_PRESETS,
    BuildAgentEmailSuggestions,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    FormatChannelPolicyRulesToPlainEnglish,
    ValidateAgentEmailLocalPart,
    type AgentChannelPresetKey,
    type AgentChannelRulePresetDefinition,
    type PlainEnglishChannelRulesSummary,
} from '@memberjunction/ai-core-plus';
import type { AgentDetailSubTab } from './chief-of-staff-governance.component';

interface InboxCheckAgentEmailAvailabilityInput {
    LocalPart: string;
    Domain: string;
    ExcludeAgentID?: string | null;
}

interface InboxCheckAgentEmailAvailabilityOutput {
    Available: boolean;
    NormalizedAddress: string | null;
    Reason?: 'invalid' | 'reserved' | 'taken';
    Message: string;
    Suggestions: string[];
}

/** Client proxy for `Inbox.CheckAgentEmailAvailability` non-enumerating email check. */
class InboxCheckAgentEmailAvailabilityClientOperation extends BaseRemotableOperation<
    InboxCheckAgentEmailAvailabilityInput,
    InboxCheckAgentEmailAvailabilityOutput
> {
    public readonly OperationKey = 'Inbox.CheckAgentEmailAvailability';
}

export interface SimpleAgentRecentActivityItem {
    readonly ThreadID: string;
    readonly Subject: string;
    readonly SenderName: string;
    readonly LastActivityAt: string;
    readonly StatusLabel: string;
    readonly StatusTone: 'ok' | 'warn' | 'danger' | 'info';
}

export interface SimpleAgentInboxSummary {
    readonly AccountID: string;
    readonly DisplayLabel: string;
    readonly AddressOrHandle: string;
}

/**
 * Simple 1-Page, 4-Question overview for an owned or shared AI Agent in My Agents.
 *
 * Answers the four owner questions in plain English:
 * 1. How do people reach it? (Email with live non-enumerating availability picker + phone/SMS)
 * 2. Who can ask it to do things? (Ready-made owner presets with preview before enabling)
 * 3. What can it do for them? (Plain-English rule sentences, zero raw JSON/SQL)
 * 4. What has it done lately? (Recent handled messages, pending approvals, held items, Open Inbox)
 */
@Component({
    standalone: false,
    selector: 'mj-chief-of-staff-simple-agent-view',
    templateUrl: './chief-of-staff-simple-agent-view.component.html',
    styleUrls: ['./chief-of-staff-simple-agent-view.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffSimpleAgentViewComponent implements OnChanges {
    private readonly cdr = inject(ChangeDetectorRef);

    @Input() public Provider!: IMetadataProvider;
    @Input() public AgentID: string | null = null;
    @Input() public AgentName = '';
    @Input() public AgentEmail: string | null = null;
    @Input() public IsOwnedDerived = false;
    @Input() public PolicyEntity: MJAIAgentUserPolicyEntity | null = null;
    @Input() public PolicyChannelRows: ReadonlyArray<MJAIAgentUserPolicyCommunicationChannelEntity> = [];
    @Input() public PendingApprovalCount = 0;
    @Input() public IsPaused = false;
    @Input() public IsTogglingPause = false;
    @Input() public RequireApprovalForExternalComms = true;

    @Output() public OpenInboxRequested = new EventEmitter<string>();
    @Output() public OpenAdvancedTabRequested = new EventEmitter<AgentDetailSubTab>();
    @Output() public TogglePauseRequested = new EventEmitter<void>();
    @Output() public AgentInboxAccountResolved = new EventEmitter<SimpleAgentInboxSummary | null>();
    @Output() public EmailSaved = new EventEmitter<string>();
    @Output() public RulesUpdated = new EventEmitter<void>();
    @Output() public BannerMessage = new EventEmitter<{ Style: 'success' | 'error' | 'info'; Text: string }>();

    public readonly Presets: ReadonlyArray<AgentChannelRulePresetDefinition> = AGENT_CHANNEL_RULE_PRESETS;

    public IsLoadingSummary = false;
    public AgentInboxAccount: SimpleAgentInboxSummary | null = null;
    public AgentPhoneNumbers: string[] = [];
    public ChannelPolicyRules: MJAIAgentChannelPolicyRuleEntity[] = [];
    public PlainEnglishSummary: PlainEnglishChannelRulesSummary = FormatChannelPolicyRulesToPlainEnglish([], '');
    public RecentActivity: SimpleAgentRecentActivityItem[] = [];
    public HandledMessageCount = 0;
    public HeldMessageCount = 0;

    // ── Card 1: Email address availability picker state ──────────────────────────────────
    public EmailEditorOpen = false;
    public EmailLocalPartDraft = '';
    public EmailDomainDraft = 'agents.example.org';
    public IsCheckingEmail = false;
    public IsSavingEmail = false;
    public EmailCheckResult: InboxCheckAgentEmailAvailabilityOutput | null = null;

    // ── Card 2: Ready-made owner preset picker state ─────────────────────────────────────
    public PresetEditorOpen = false;
    public SelectedPresetKey: AgentChannelPresetKey = 'owner-private-tasks';
    public IsApplyingPreset = false;

    private loadGeneration = 0;
    private emailCheckGeneration = 0;

    public get EffectiveEmailAddress(): string | null {
        const direct = (this.AgentEmail ?? '').trim();
        if (direct) return direct;
        const inboxAddr = (this.AgentInboxAccount?.AddressOrHandle ?? '').trim();
        if (inboxAddr && inboxAddr.includes('@')) return inboxAddr;
        return null;
    }

    public get SelectedPreset(): AgentChannelRulePresetDefinition {
        return this.Presets.find((p) => p.PresetKey === this.SelectedPresetKey) ?? this.Presets[0]!;
    }

    public get CanSaveEmailDraft(): boolean {
        if (!this.IsOwnedDerived || this.IsSavingEmail || this.IsCheckingEmail) return false;
        const localCheck = ValidateAgentEmailLocalPart(this.EmailLocalPartDraft);
        if (!localCheck.Valid || !localCheck.NormalizedLocalPart) return false;
        const cleanDomain = this.EmailDomainDraft.trim().toLowerCase();
        if (!cleanDomain) return false;
        const expectedAddress = `${localCheck.NormalizedLocalPart}@${cleanDomain}`;
        return Boolean(
            this.EmailCheckResult?.Available === true &&
                this.EmailCheckResult.NormalizedAddress?.toLowerCase() === expectedAddress,
        );
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['AgentID']) {
            this.AgentInboxAccount = null;
            this.AgentPhoneNumbers = [];
            this.ChannelPolicyRules = [];
            this.RecentActivity = [];
            this.HandledMessageCount = 0;
            this.HeldMessageCount = 0;
            this.AgentInboxAccountResolved.emit(null);
        }
        if (changes['AgentID'] || changes['PolicyChannelRows'] || changes['AgentName']) {
            this.EmailEditorOpen = false;
            this.PresetEditorOpen = false;
            this.EmailCheckResult = null;
            void this.loadSimpleViewData();
        }
    }

    public OpenEmailEditor(): void {
        const existing = this.EffectiveEmailAddress;
        if (existing && existing.includes('@')) {
            const [local, domain] = existing.split('@');
            this.EmailLocalPartDraft = local ?? '';
            this.EmailDomainDraft = domain ?? this.inferDefaultAgentDomain();
        } else {
            const suggested = BuildAgentEmailSuggestions(
                this.AgentName || 'assistant',
                this.Provider?.CurrentUser?.Name ?? 'owner',
                this.inferDefaultAgentDomain(),
            );
            const first = suggested[0] ?? 'assistant@agents.example.org';
            const [local, domain] = first.split('@');
            this.EmailLocalPartDraft = local ?? 'assistant';
            this.EmailDomainDraft = domain ?? this.inferDefaultAgentDomain();
        }
        this.EmailCheckResult = null;
        this.EmailEditorOpen = true;
        this.cdr.markForCheck();
        void this.CheckEmailAvailability();
    }

    public CloseEmailEditor(): void {
        this.EmailEditorOpen = false;
        this.EmailCheckResult = null;
        this.cdr.markForCheck();
    }

    public OnEmailLocalPartInput(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.EmailLocalPartDraft = event.target.value;
            this.EmailCheckResult = null;
            const localValidation = ValidateAgentEmailLocalPart(this.EmailLocalPartDraft);
            if (!localValidation.Valid) {
                this.EmailCheckResult = {
                    Available: false,
                    NormalizedAddress: null,
                    Reason: localValidation.Reason,
                    Message: localValidation.Message ?? 'Enter a valid address name.',
                    Suggestions: BuildAgentEmailSuggestions(
                        this.AgentName || 'assistant',
                        this.Provider?.CurrentUser?.Name ?? 'owner',
                        this.EmailDomainDraft,
                    ),
                };
            }
            this.cdr.markForCheck();
        }
    }

    public ApplyEmailSuggestion(suggestion: string): void {
        const parts = suggestion.split('@');
        if (parts.length === 2) {
            this.EmailLocalPartDraft = parts[0]!;
            this.EmailDomainDraft = parts[1]!;
            void this.CheckEmailAvailability();
        }
    }

    public async CheckEmailAvailability(): Promise<void> {
        const localValidation = ValidateAgentEmailLocalPart(this.EmailLocalPartDraft);
        if (!localValidation.Valid) {
            this.EmailCheckResult = {
                Available: false,
                NormalizedAddress: null,
                Reason: localValidation.Reason,
                Message: localValidation.Message ?? 'That address name is not valid.',
                Suggestions: BuildAgentEmailSuggestions(
                    this.AgentName || 'assistant',
                    this.Provider?.CurrentUser?.Name ?? 'owner',
                    this.EmailDomainDraft,
                ),
            };
            this.cdr.markForCheck();
            return;
        }

        const targetAgentId = this.AgentID;
        const loadGenAtStart = this.loadGeneration;
        const gen = ++this.emailCheckGeneration;
        this.IsCheckingEmail = true;
        this.cdr.markForCheck();

        try {
            const op = new InboxCheckAgentEmailAvailabilityClientOperation();
            const res = await op.Execute(
                {
                    LocalPart: localValidation.NormalizedLocalPart ?? this.EmailLocalPartDraft.trim(),
                    Domain: this.EmailDomainDraft.trim(),
                    ExcludeAgentID: targetAgentId,
                },
                { provider: this.Provider },
            );
            if (gen !== this.emailCheckGeneration || loadGenAtStart !== this.loadGeneration) return;
            if (res.Success && res.Output) {
                this.EmailCheckResult = res.Output;
            } else {
                // Fail closed: never allow saving when org-wide uniqueness could not be confirmed.
                this.EmailCheckResult = {
                    Available: false,
                    NormalizedAddress: null,
                    Reason: 'invalid',
                    Message: res.ErrorMessage ?? 'Could not verify email availability right now — please try again.',
                    Suggestions: [],
                };
            }
        } catch {
            if (gen !== this.emailCheckGeneration || loadGenAtStart !== this.loadGeneration) return;
            this.EmailCheckResult = {
                Available: false,
                NormalizedAddress: null,
                Reason: 'invalid',
                Message: 'Could not verify email availability — check your connection and try again.',
                Suggestions: [],
            };
        } finally {
            if (gen === this.emailCheckGeneration) {
                this.IsCheckingEmail = false;
                this.cdr.markForCheck();
            }
        }
    }

    public async SaveAgentEmailAddress(): Promise<void> {
        const targetAgentId = this.AgentID;
        const targetAgentName = this.AgentName;
        const targetAccount = this.AgentInboxAccount;
        const loadGenAtStart = this.loadGeneration;
        const draftLocal = this.EmailLocalPartDraft;
        const draftDomain = this.EmailDomainDraft.trim().toLowerCase();
        if (!targetAgentId || !this.IsOwnedDerived || this.IsSavingEmail) return;

        await this.CheckEmailAvailability();
        // Abort if user switched agents or edited the draft while CheckEmailAvailability was in flight.
        if (
            loadGenAtStart !== this.loadGeneration ||
            !UUIDsEqual(this.AgentID, targetAgentId) ||
            this.EmailLocalPartDraft !== draftLocal ||
            this.EmailDomainDraft.trim().toLowerCase() !== draftDomain
        ) {
            return;
        }
        const localCheck = ValidateAgentEmailLocalPart(draftLocal);
        const expectedAddress = localCheck.NormalizedLocalPart ? `${localCheck.NormalizedLocalPart}@${draftDomain}` : null;
        if (
            !this.EmailCheckResult?.Available ||
            !this.EmailCheckResult.NormalizedAddress ||
            !expectedAddress ||
            this.EmailCheckResult.NormalizedAddress.toLowerCase() !== expectedAddress
        ) {
            return;
        }

        const nextEmail = this.EmailCheckResult.NormalizedAddress;
        this.IsSavingEmail = true;
        this.cdr.markForCheck();

        try {
            const agentEntity = await this.Provider.GetEntityObject<MJAIAgentEntity>(
                'MJ: AI Agents',
                this.Provider.CurrentUser,
            );
            const loaded = await agentEntity.Load(targetAgentId);
            if (!loaded) {
                throw new Error('Could not load agent record to update email address.');
            }
            const previousEmail = agentEntity.EmailAddress;
            agentEntity.EmailAddress = nextEmail;
            const saved = await agentEntity.Save();
            if (!saved) {
                throw new Error(agentEntity.LatestResult?.CompleteMessage ?? 'Failed to save agent email address.');
            }

            let resolvedAccountId: string | null = targetAccount?.AccountID ?? null;
            if (!resolvedAccountId) {
                const acctRv = RunView.FromMetadataProvider(this.Provider);
                const acctLookup = acctRv && typeof acctRv.RunView === 'function'
                    ? await acctRv.RunView<{ ID: string; AddressOrHandle: string | null; DisplayLabel: string | null }>({
                        EntityName: 'MJ: Inbox Accounts',
                        ExtraFilter: `AgentID = '${EscapeSQLString(targetAgentId)}' AND IsActive = 1`,
                    Fields: ['ID', 'AddressOrHandle', 'DisplayLabel'],
                    ResultType: 'simple',
                    }, this.Provider.CurrentUser)
                    : { Success: true, Results: [], ErrorMessage: '' };
                if (!acctLookup.Success) {
                    agentEntity.EmailAddress = previousEmail;
                    await agentEntity.Save();
                    throw new Error(acctLookup.ErrorMessage || 'Could not verify the agent inbox account.');
                }
                const emailAcct = (acctLookup.Results ?? []).find((r) => (r.AddressOrHandle ?? '').includes('@')) ?? (acctLookup.Results ?? [])[0];
                resolvedAccountId = emailAcct?.ID ?? null;
            }
            if (resolvedAccountId) {
                try {
                    const acctEntity = await this.Provider.GetEntityObject<MJInboxAccountEntity>(
                        'MJ: Inbox Accounts',
                        this.Provider.CurrentUser,
                    );
                    const acctLoaded = await acctEntity.Load(resolvedAccountId);
                    if (!acctLoaded) {
                        throw new Error('Could not load the agent inbox account to update its email address.');
                    }
                    acctEntity.AddressOrHandle = nextEmail;
                    const acctSaved = await acctEntity.Save();
                    if (!acctSaved) {
                        throw new Error(
                            acctEntity.LatestResult?.CompleteMessage ??
                                'Failed to update the agent inbox account address.',
                        );
                    }
                    if (loadGenAtStart === this.loadGeneration && UUIDsEqual(this.AgentID, targetAgentId)) {
                        this.AgentInboxAccount = targetAccount ? { ...targetAccount, AddressOrHandle: nextEmail } : { AccountID: resolvedAccountId, DisplayLabel: targetAgentName || 'Agent Inbox', AddressOrHandle: nextEmail };
                    }
                } catch (acctErr) {
                    // Roll back agent email on ANY Load failure, Save(false), or thrown error so records never drift.
                    agentEntity.EmailAddress = previousEmail;
                    await agentEntity.Save().catch(() => false);
                    throw acctErr;
                }
            }

            if (loadGenAtStart === this.loadGeneration && UUIDsEqual(this.AgentID, targetAgentId)) {
                this.EmailEditorOpen = false;
                this.EmailSaved.emit(nextEmail);
                this.BannerMessage.emit({
                    Style: 'success',
                    Text: `Updated ${targetAgentName || 'agent'} email address to ${nextEmail}.`,
                });
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.BannerMessage.emit({ Style: 'error', Text: msg });
        } finally {
            this.IsSavingEmail = false;
            this.cdr.markForCheck();
        }
    }

    public OpenPresetEditor(): void {
        this.PresetEditorOpen = true;
        this.cdr.markForCheck();
    }

    public ClosePresetEditor(): void {
        this.PresetEditorOpen = false;
        this.cdr.markForCheck();
    }

    public SelectPreset(key: AgentChannelPresetKey): void {
        this.SelectedPresetKey = key;
        this.cdr.markForCheck();
    }

    public async ApplySelectedPreset(): Promise<void> {
        const targetAgentId = this.AgentID;
        const targetAgentName = this.AgentName;
        const targetPolicy = this.PolicyEntity;
        const loadGenAtStart = this.loadGeneration;
        if (!targetAgentId || !targetPolicy?.ID || this.IsApplyingPreset) {
            if (!targetPolicy?.ID) {
                this.BannerMessage.emit({
                    Style: 'info',
                    Text: 'Save your governance policy once in Advanced view before adding channel rules.',
                });
            }
            return;
        }
        if (!UUIDsEqual(targetPolicy.AgentID, targetAgentId)) {
            this.BannerMessage.emit({
                Style: 'error',
                Text: 'Governance policy is still syncing for this agent — please try again.',
            });
            return;
        }

        const preset = this.SelectedPreset;
        const scopedChannelRows = this.PolicyChannelRows.filter((r) =>
            UUIDsEqual(r.AgentUserPolicyID, targetPolicy.ID),
        );
        const scopedRules = [...this.ChannelPolicyRules];
        this.IsApplyingPreset = true;
        this.cdr.markForCheck();

        try {
            let emailChannelRow = scopedChannelRows.find((r) =>
                UUIDsEqual(r.CommunicationBaseMessageTypeID, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL),
            );
            if (!emailChannelRow) {
                const newChannel = await this.Provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                    'MJ: AI Agent User Policy Communication Channels',
                    this.Provider.CurrentUser,
                );
                newChannel.NewRecord();
                newChannel.AgentUserPolicyID = targetPolicy.ID;
                newChannel.CommunicationBaseMessageTypeID = COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL;
                newChannel.Mode = 'Reply With Approval';
                if (!(await newChannel.Save())) {
                    throw new Error(
                        newChannel.LatestResult?.CompleteMessage ??
                            'Could not create email channel policy.',
                    );
                }
                emailChannelRow = newChannel;
            }

            const existingSameName = scopedRules.find(
                (r) =>
                    UUIDsEqual(r.AgentUserPolicyCommunicationChannelID, emailChannelRow!.ID) &&
                    r.Name.trim().toLowerCase() === preset.Title.trim().toLowerCase(),
            );
            const ruleEntity =
                existingSameName ??
                (await this.Provider.GetEntityObject<MJAIAgentChannelPolicyRuleEntity>(
                    'MJ: AI Agent Channel Policy Rules',
                    this.Provider.CurrentUser,
                ));
            if (!existingSameName) {
                ruleEntity.NewRecord();
                ruleEntity.AgentUserPolicyCommunicationChannelID = emailChannelRow.ID;
                ruleEntity.RuleOrder = scopedRules.length + 1;
            }
            ruleEntity.Name = preset.Title;
            ruleEntity.Description = preset.Subtitle;
            ruleEntity.IsActive = true;
            ruleEntity.FilterJSON = preset.FilterJSON;
            ruleEntity.AllowedActionIDsJSON = preset.AllowedActionIDsJSON;
            ruleEntity.BoundActionParamsJSON = preset.BoundActionParamsJSON ?? null;
            ruleEntity.PresetKey = preset.PresetKey;
            if (preset.AllowedActionIDsJSON === '[]') {
                ruleEntity.AllowedSkillIDsJSON = '[]';
                ruleEntity.AllowedSubAgentIDsJSON = '[]';
            }
            ruleEntity.RequiresApproval = preset.RequiresApproval;
            ruleEntity.AllowExternalSend = preset.AllowExternalSend;
            ruleEntity.IsolationMode = preset.IsolationMode;
            ruleEntity.MaxAgentTurnsPerThread = preset.MaxAgentTurnsPerThread;
            ruleEntity.MaxRepliesPerThreadPerHour = preset.MaxRepliesPerThreadPerHour;
            ruleEntity.DailySpendCapUSD = preset.DefaultDailySpendCapUSD;

            if (!(await ruleEntity.Save())) {
                throw new Error(
                    ruleEntity.LatestResult?.CompleteMessage ?? 'Failed to save rule preset.',
                );
            }

            if (loadGenAtStart === this.loadGeneration && UUIDsEqual(this.AgentID, targetAgentId)) {
                this.PresetEditorOpen = false;
                this.RulesUpdated.emit();
                await this.loadSimpleViewData();
                this.BannerMessage.emit({
                    Style: 'success',
                    Text: `Applied "${preset.Title}" rule to ${targetAgentName || 'agent'}.`,
                });
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.BannerMessage.emit({ Style: 'error', Text: msg });
        } finally {
            this.IsApplyingPreset = false;
            this.cdr.markForCheck();
        }
    }

    public OnOpenInboxClick(): void {
        if (this.AgentInboxAccount?.AccountID) {
            this.OpenInboxRequested.emit(this.AgentInboxAccount.AccountID);
        }
    }

    public OnOpenAdvancedClick(tab: AgentDetailSubTab): void {
        this.OpenAdvancedTabRequested.emit(tab);
    }

    private inferDefaultAgentDomain(): string {
        const inboxAddr = this.AgentInboxAccount?.AddressOrHandle ?? '';
        if (inboxAddr.includes('@')) {
            return inboxAddr.split('@')[1]!.trim().toLowerCase();
        }
        const userEmail = this.Provider?.CurrentUser?.Email ?? '';
        if (userEmail.includes('@')) {
            const host = userEmail.split('@')[1]!.trim().toLowerCase();
            return host.startsWith('agents.') ? host : `agents.${host}`;
        }
        return 'agents.example.org';
    }

    private async loadSimpleViewData(): Promise<void> {
        const agentId = this.AgentID;
        if (!agentId || !this.Provider) {
            this.AgentInboxAccount = null;
            this.AgentPhoneNumbers = [];
            this.ChannelPolicyRules = [];
            this.RecentActivity = [];
            this.HandledMessageCount = 0;
            this.HeldMessageCount = 0;
            this.PlainEnglishSummary = FormatChannelPolicyRulesToPlainEnglish([], this.AgentName);
            this.AgentInboxAccountResolved.emit(null);
            this.cdr.markForCheck();
            return;
        }

        const gen = ++this.loadGeneration;
        this.IsLoadingSummary = true;
        this.cdr.markForCheck();

        try {
            const rv = RunView.FromMetadataProvider(this.Provider);
            if (!rv || typeof rv.RunView !== 'function') {
                return;
            }
            const escapedAgentId = EscapeSQLString(agentId);
            const channelIds = this.PolicyChannelRows.map((r) => r.ID).filter(Boolean);

            const [accountsRes, identitiesRes, rulesRes] = await Promise.all([
                this.Provider.EntityByName('MJ: Inbox Accounts')
                    ? rv.RunView<Pick<MJInboxAccountEntity, 'ID' | 'DisplayLabel' | 'AddressOrHandle' | 'IsActive'>>(
                          {
                              EntityName: 'MJ: Inbox Accounts',
                              ExtraFilter: `AgentID = '${escapedAgentId}' AND IsActive = 1`,
                              OrderBy: '__mj_CreatedAt ASC',
                              MaxRows: 5,
                              Fields: ['ID', 'DisplayLabel', 'AddressOrHandle', 'IsActive'],
                              ResultType: 'simple',
                          },
                          this.Provider.CurrentUser,
                      )
                    : Promise.resolve({ Success: false, Results: [] }),
                this.Provider.EntityByName('MJ: AI Bridge Agent Identities')
                    ? rv.RunView<Pick<MJAIBridgeAgentIdentityEntity, 'ID' | 'IdentityType' | 'IdentityValue'>>(
                          {
                              EntityName: 'MJ: AI Bridge Agent Identities',
                              ExtraFilter: `AgentID = '${escapedAgentId}' AND IsActive = 1`,
                              MaxRows: 10,
                              Fields: ['ID', 'IdentityType', 'IdentityValue'],
                              ResultType: 'simple',
                          },
                          this.Provider.CurrentUser,
                      )
                    : Promise.resolve({ Success: false, Results: [] }),
                channelIds.length > 0 && this.Provider.EntityByName('MJ: AI Agent Channel Policy Rules')
                    ? rv.RunView<MJAIAgentChannelPolicyRuleEntity>(
                          {
                              EntityName: 'MJ: AI Agent Channel Policy Rules',
                              ExtraFilter: `AgentUserPolicyCommunicationChannelID IN (${channelIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
                              OrderBy: 'RuleOrder ASC',
                              MaxRows: 50,
                              ResultType: 'entity_object',
                          },
                          this.Provider.CurrentUser,
                      )
                    : Promise.resolve({ Success: false, Results: [] }),
            ]);

            if (gen !== this.loadGeneration) return;

            const emailAcct = accountsRes.Success
                ? (accountsRes.Results.find((a) => (a.AddressOrHandle ?? '').includes('@')) ?? null)
                : null;
            const firstAcct = emailAcct;
            this.AgentInboxAccount = firstAcct
                ? {
                      AccountID: firstAcct.ID,
                      DisplayLabel: firstAcct.DisplayLabel || `${this.AgentName} Inbox`,
                      AddressOrHandle: firstAcct.AddressOrHandle || '',
                  }
                : null;
            this.AgentInboxAccountResolved.emit(this.AgentInboxAccount);

            this.AgentPhoneNumbers = identitiesRes.Success
                ? identitiesRes.Results
                      .filter((i) => i.IdentityType === 'PhoneNumber' && Boolean(i.IdentityValue))
                      .map((i) => i.IdentityValue)
                : [];

            this.ChannelPolicyRules = rulesRes.Success ? [...rulesRes.Results] : [];
            this.PlainEnglishSummary = FormatChannelPolicyRulesToPlainEnglish(
                this.ChannelPolicyRules.map((r) => ({
                    Name: r.Name,
                    IsActive: r.IsActive,
                    FilterJSON: r.FilterJSON,
                    AllowedActionIDsJSON: r.AllowedActionIDsJSON,
                    RequiresApproval: r.RequiresApproval,
                    AllowExternalSend: r.AllowExternalSend,
                    IsolationMode: r.IsolationMode,
                })),
                this.AgentName,
            );

            await this.loadRecentAgentInboxActivity(rv, gen);
        } catch {
            // Best-effort summary loading in minimal harnesses
        } finally {
            if (gen === this.loadGeneration) {
                this.IsLoadingSummary = false;
                this.cdr.markForCheck();
            }
        }
    }

    private async loadRecentAgentInboxActivity(rv: RunView, gen: number): Promise<void> {
        if (!this.AgentInboxAccount?.AccountID || !this.Provider.EntityByName('MJ: Inbox Threads')) {
            this.RecentActivity = [];
            this.HandledMessageCount = 0;
            this.HeldMessageCount = 0;
            return;
        }
        const escapedAccountId = EscapeSQLString(this.AgentInboxAccount.AccountID);
        const threadsRes = await rv.RunView<
            Pick<MJInboxThreadEntity, 'ID' | 'Subject' | 'Snippet' | 'LastMessageAt' | 'Status' | 'IsRead'>
        >(
            {
                EntityName: 'MJ: Inbox Threads',
                ExtraFilter: `AccountID = '${escapedAccountId}'`,
                OrderBy: 'LastMessageAt DESC',
                MaxRows: 10,
                Fields: ['ID', 'Subject', 'Snippet', 'LastMessageAt', 'Status', 'IsRead'],
                ResultType: 'simple',
            },
            this.Provider.CurrentUser,
        );
        if (gen !== this.loadGeneration) return;
        if (!threadsRes.Success || threadsRes.Results.length === 0) {
            this.RecentActivity = [];
            this.HandledMessageCount = 0;
            this.HeldMessageCount = 0;
            return;
        }

        const threadIds = threadsRes.Results.map((t) => t.ID);
        const msgsRes = this.Provider.EntityByName('MJ: Inbox Messages')
            ? await rv.RunView<
                  Pick<
                      MJInboxMessageEntity,
                      'ID' | 'ThreadID' | 'SenderName' | 'SenderAddress' | 'TrustState' | 'SanitizerStatus' | 'AgentHandledAt'
                  >
              >(
                  {
                      EntityName: 'MJ: Inbox Messages',
                      ExtraFilter: `ThreadID IN (${threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
                      OrderBy: '__mj_CreatedAt DESC',
                      MaxRows: 40,
                      Fields: [
                          'ID',
                          'ThreadID',
                          'SenderName',
                          'SenderAddress',
                          'TrustState',
                          'SanitizerStatus',
                          'AgentHandledAt',
                      ],
                      ResultType: 'simple',
                  },
                  this.Provider.CurrentUser,
              )
            : { Success: false, Results: [] };

        if (gen !== this.loadGeneration) return;

        const msgs = msgsRes.Success ? msgsRes.Results : [];
        let handled = 0;
        let held = 0;
        const latestByThread = new Map<string, (typeof msgs)[number]>();
        for (const m of msgs) {
            if (m.AgentHandledAt) handled++;
            if (m.TrustState === 'Quarantined' || m.SanitizerStatus === 'Held') held++;
            const key = m.ThreadID.toLowerCase();
            if (!latestByThread.has(key)) {
                latestByThread.set(key, m);
            }
        }
        this.HandledMessageCount = handled;
        this.HeldMessageCount = held;

        this.RecentActivity = threadsRes.Results.slice(0, 5).map((t) => {
            const latest = latestByThread.get(t.ID.toLowerCase());
            const isHeld = latest?.TrustState === 'Quarantined' || latest?.SanitizerStatus === 'Held';
            const isHandled = Boolean(latest?.AgentHandledAt);
            const statusLabel = isHeld
                ? 'Held for review'
                : isHandled
                  ? 'Handled'
                  : t.IsRead
                    ? 'Reviewed'
                    : 'Waiting';
            const statusTone: SimpleAgentRecentActivityItem['StatusTone'] = isHeld
                ? 'danger'
                : isHandled
                  ? 'ok'
                  : 'info';
            return {
                ThreadID: t.ID,
                Subject: t.Subject || '(No subject)',
                SenderName: latest?.SenderName || latest?.SenderAddress || 'External sender',
                LastActivityAt: t.LastMessageAt ? new Date(t.LastMessageAt).toLocaleString() : '',
                StatusLabel: statusLabel,
                StatusTone: statusTone,
            };
        });
    }
}
