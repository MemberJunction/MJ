import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnChanges,
    Output,
    SimpleChanges,
} from '@angular/core';
import {
    MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY,
    type AgentSetupDraftProposal,
    type MyAgentsScopedSetupTurnInput,
    type MyAgentsScopedSetupTurnOutput,
} from '@memberjunction/ai-core-plus';
import {
    Metadata,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type RemoteOpResult,
} from '@memberjunction/core';
import type { MJConversationEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

interface SetupHelperMessage {
    readonly ID: string;
    readonly Role: 'user' | 'assistant';
    readonly Text: string;
}

const WELCOME_MESSAGE: SetupHelperMessage = {
    ID: 'welcome',
    Role: 'assistant',
    Text: 'Ask me to explain your current channel rules in plain English, simulate an inbound email, or draft a new address or starter rule. I can only inspect your own personal agents and every change stays draft-only until you click Apply & Save.',
};

function isRemoteOperationProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRemoteOperationProvider {
    return typeof (provider as unknown as Partial<IRemoteOperationProvider>).RouteOperation === 'function';
}

@Component({
    standalone: false,
    selector: 'mj-cos-setup-helper-panel',
    templateUrl: './chief-of-staff-setup-helper-panel.component.html',
    styleUrls: ['./chief-of-staff-setup-helper-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffSetupHelperPanelComponent implements OnChanges {
    @Input() public Visible = false;
    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public SelectedAgentID: string | null = null;
    @Input() public SelectedAgentName: string | null = null;
    @Input() public ActivePage = 'My Agents';

    @Output() public readonly Closed = new EventEmitter<void>();
    @Output() public readonly ApplyDraftRequested = new EventEmitter<AgentSetupDraftProposal>();

    public readonly StarterPrompts: ReadonlyArray<string> = [
        'Explain my current rules in plain English',
        'Draft "Only me — draft for review" rule',
        'Simulate an external email to this agent',
    ];

    public Messages: SetupHelperMessage[] = [WELCOME_MESSAGE];
    public DraftInput = '';
    public IsSending = false;
    public PendingDraft: AgentSetupDraftProposal | null = null;

    private conversationId: string | null = null;
    private msgCounter = 1;
    private scopeSequence = 0;

    constructor(private readonly cdr: ChangeDetectorRef) {}

    public ngOnChanges(changes: SimpleChanges): void {
        const agentChanged =
            changes['SelectedAgentID'] &&
            !UUIDsEqual(
                changes['SelectedAgentID'].previousValue as string | null | undefined,
                changes['SelectedAgentID'].currentValue as string | null | undefined,
            );
        const providerChanged =
            changes['Provider'] &&
            changes['Provider'].previousValue !== changes['Provider'].currentValue;

        if (agentChanged || providerChanged) {
            // Reset panel state & invalidate any in-flight responses when agent or provider scope changes
            this.scopeSequence++;
            this.conversationId = null;
        this.DraftInput = '';
            this.PendingDraft = null;
            this.Messages = [WELCOME_MESSAGE];
            this.IsSending = false;
            this.cdr.markForCheck();
        }
    }

    public OnClose(): void {
        this.Closed.emit();
    }

    public OnInputChange(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        this.DraftInput = target?.value ?? '';
        this.cdr.markForCheck();
    }

    public SendQuickPrompt(prompt: string): void {
        this.DraftInput = prompt;
        void this.sendMessage(prompt);
    }

    public OnSubmitMessage(event: Event): void {
        event.preventDefault();
        const text = this.DraftInput.trim();
        if (!text || this.IsSending) return;
        void this.sendMessage(text);
    }

    public ApplyPendingDraft(): void {
        if (!this.PendingDraft) return;
        const draft = this.PendingDraft;
        this.PendingDraft = null;
        this.ApplyDraftRequested.emit(draft);
        this.Messages = [
            ...this.Messages,
            {
                ID: `sys-${++this.msgCounter}`,
                Role: 'assistant',
                Text: `Submitted draft ("${draft.PlainEnglishSummary}") for review and save.`,
            },
        ];
        this.cdr.markForCheck();
    }

    public DiscardPendingDraft(): void {
        this.PendingDraft = null;
        this.cdr.markForCheck();
    }

    private async sendMessage(text: string): Promise<void> {
        const turnSeq = this.scopeSequence;
        this.Messages = [
            ...this.Messages,
            { ID: `usr-${++this.msgCounter}`, Role: 'user', Text: text },
        ];
        this.DraftInput = '';
        this.IsSending = true;
        this.cdr.markForCheck();

        try {
            const convId = await this.ensureSetupConversation(turnSeq);
            if (turnSeq !== this.scopeSequence) return;
            const provider = this.Provider ?? Metadata.Provider;
            if (!convId || !isRemoteOperationProvider(provider)) {
                this.Messages = [
                    ...this.Messages,
                    {
                        ID: `ast-${++this.msgCounter}`,
                        Role: 'assistant',
                        Text: 'Scoped setup helper requires a connected MJAPI provider supporting Remote Operations.',
                    },
                ];
                return;
            }

            const opInput: MyAgentsScopedSetupTurnInput = {
                ConversationID: convId,
                MessageText: text,
                SelectedAgentID: this.SelectedAgentID,
                ActivePage: this.ActivePage,
            };
            // Invoke the real MJ IRemoteOperationProvider.RouteOperation contract
            const transportRes: RemoteOpResult<MyAgentsScopedSetupTurnOutput> =
                await provider.RouteOperation<MyAgentsScopedSetupTurnInput, MyAgentsScopedSetupTurnOutput>(
                    MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY,
                    opInput,
                );
            if (turnSeq !== this.scopeSequence) return;

            const output = transportRes.Success ? transportRes.Output : null;
            if (transportRes.Success && output?.Success && output.DraftProposal) {
                // Only accept proposals from fully successful turns targeting the current selection
                const targetMatches =
                    !this.SelectedAgentID || UUIDsEqual(output.DraftProposal.TargetAgentID, this.SelectedAgentID);
                if (targetMatches && output.DraftProposal.Persisted === false) {
                    this.PendingDraft = output.DraftProposal;
                }
            }
            const replyText =
                (transportRes.Success && output?.AssistantMessage) ||
                output?.ErrorMessage ||
                transportRes.ErrorMessage ||
                'Scoped setup turn could not be completed.';
            this.Messages = [
                ...this.Messages,
                { ID: `ast-${++this.msgCounter}`, Role: 'assistant', Text: replyText },
            ];
        } catch (err) {
            if (turnSeq !== this.scopeSequence) return;
            const errMsg = err instanceof Error ? err.message : String(err);
            this.Messages = [
                ...this.Messages,
                {
                    ID: `err-${++this.msgCounter}`,
                    Role: 'assistant',
                    Text: `Unable to complete scoped setup turn: ${errMsg}`,
                },
            ];
        } finally {
            if (turnSeq === this.scopeSequence) {
                this.IsSending = false;
                this.cdr.markForCheck();
            }
        }
    }

    private async ensureSetupConversation(expectedSeq: number): Promise<string | null> {
        if (this.conversationId) return this.conversationId;
        const provider = this.Provider ?? Metadata.Provider;
        const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations');
        conv.Name = `My Agents Setup — ${this.SelectedAgentName || 'Personal Agent'}`;
        conv.UserID = provider.CurrentUser?.ID ?? '';
        const saved = await conv.Save();
        if (!saved || expectedSeq !== this.scopeSequence) return null;
        this.conversationId = conv.ID;
        return this.conversationId;
    }
}
