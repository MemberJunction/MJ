/**
 * @fileoverview L3A MJ-connected Angular wrapper mounting L1 `MJAgentSetupHelperController`
 * and invoking `MyAgents.RunScopedSetupTurn` via `ProviderToUse`.
 * @module @memberjunction/ng-agents
 */

import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnChanges,
    OnDestroy,
    Output,
    SimpleChanges,
    ViewChild,
    inject,
} from '@angular/core';
import {
    MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY,
    type AgentSetupDraftProposal,
    type MyAgentsScopedSetupTurnInput,
    type MyAgentsScopedSetupTurnOutput,
} from '@memberjunction/ai-core-plus';
import type {
    AgentSetupHelperDraftProposal,
    AgentSetupHelperState,
} from '@memberjunction/agent-ux-core';
import { MJAgentSetupHelperController } from '@memberjunction/agent-ux-core/dom';
import type { IRemoteOperationProvider } from '@memberjunction/core';
import type { MJConversationEntity } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

function asRemote(p: unknown): IRemoteOperationProvider | null {
    return p && typeof (p as Partial<IRemoteOperationProvider>).RouteOperation === 'function'
        ? (p as IRemoteOperationProvider)
        : null;
}

@Component({
    standalone: false,
    selector: 'mj-agent-setup-helper',
    host: { 'data-mj-ui-layer': 'L3A', 'data-mj-ui-name': 'mj-agent-setup-helper' },
    template: `<div #l1Host></div>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJAgentSetupHelperComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnChanges, OnDestroy
{
    private readonly cdr = inject(ChangeDetectorRef);
    @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

    @Input() public Visible = false;
    @Input() public SelectedAgentID: string | null = null;
    @Input() public SelectedAgentName: string | null = null;
    @Input() public ActivePage = 'My Agents';

    @Output() public readonly Closed = new EventEmitter<void>();
    @Output() public readonly ApplyDraftRequested = new EventEmitter<AgentSetupDraftProposal>();

    private controller: MJAgentSetupHelperController | null = null;
    private rawDraftMap = new Map<string, AgentSetupDraftProposal>();
    private conversationId: string | null = null;
    private msgSeq = 0;
    private turnGeneration = 0;
    private state: AgentSetupHelperState = {
        Visible: false,
        SelectedAgentName: null,
        ActivePage: 'My Agents',
        Messages: [],
        InputDraft: '',
        IsSending: false,
        QuickPrompts: [
            'Help me set up a private starter rule for my personal agent',
            'Explain what happens when an untrusted external sender emails my agent',
            'Recommend a safe daily spend cap',
        ],
        ErrorMessage: null,
    };

    public ngAfterViewInit(): void {
        const host = this.l1Host?.nativeElement;
        if (!host) return;
        this.controller = new MJAgentSetupHelperController({
            Container: host,
            InitialState: this.state,
            Callbacks: {
                OnClose: () => this.Closed.emit(),
                OnInputChange: (v) => this.patch({ InputDraft: v }),
                OnSend: (text) => void this.sendTurn(text),
                OnApplyDraft: (proposal: AgentSetupHelperDraftProposal) => {
                    const raw = this.rawDraftMap.get(proposal.ProposalID || proposal.Summary);
                    if (raw) this.ApplyDraftRequested.emit(raw);
                },
            },
        });
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['SelectedAgentID']) {
            this.turnGeneration++;
            this.conversationId = null;
            this.rawDraftMap.clear();
            this.patch({
                Visible: this.Visible,
                SelectedAgentName: this.SelectedAgentName,
                ActivePage: this.ActivePage,
                Messages: [],
                InputDraft: '',
                IsSending: false,
                ErrorMessage: null,
            });
            return;
        }
        this.patch({
            Visible: this.Visible,
            SelectedAgentName: this.SelectedAgentName,
            ActivePage: this.ActivePage,
        });
    }

    public ngOnDestroy(): void {
        this.controller?.Destroy();
        this.controller = null;
    }

    private async ensureConversationId(turnGen: number): Promise<string | null> {
        if (this.conversationId) return this.conversationId;
        const conv = await this.ProviderToUse.GetEntityObject<MJConversationEntity>(
            'MJ: Conversations',
            this.ProviderToUse.CurrentUser,
        );
        conv.NewRecord();
        conv.UserID = this.ProviderToUse.CurrentUser.ID;
        conv.Name = `Setup Helper — ${this.SelectedAgentName || 'My Agents'}`;
        if (!(await conv.Save())) {
            throw new Error(conv.LatestResult?.CompleteMessage || 'Could not start setup helper conversation.');
        }
        if (turnGen !== this.turnGeneration) return null;
        this.conversationId = conv.ID;
        return conv.ID;
    }

    private async sendTurn(text: string): Promise<void> {
        const remote = asRemote(this.ProviderToUse);
        if (!remote) {
            this.patch({ ErrorMessage: 'Remote operation provider is unavailable.' });
            return;
        }
        const turnGen = this.turnGeneration;
        const userMsg = { ID: `u-${++this.msgSeq}`, Role: 'user' as const, Text: text };
        this.patch({
            Messages: [...this.state.Messages, userMsg],
            InputDraft: '',
            IsSending: true,
            ErrorMessage: null,
        });
        try {
            const convId = await this.ensureConversationId(turnGen);
            if (!convId || turnGen !== this.turnGeneration) return;
            const res = await remote.RouteOperation<
                MyAgentsScopedSetupTurnInput,
                MyAgentsScopedSetupTurnOutput
            >(MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY, {
                ConversationID: convId,
                MessageText: text,
                SelectedAgentID: this.SelectedAgentID ?? null,
                ActivePage: this.ActivePage,
            });
            if (turnGen !== this.turnGeneration) return;
            if (!res.Success || !res.Output || !res.Output.Success) {
                this.patch({
                    ErrorMessage: res.Output?.ErrorMessage || res.ErrorMessage || 'Setup helper request failed.',
                });
                return;
            }
            const rawDraft = res.Output.DraftProposal ?? null;
            let mappedDraft: AgentSetupHelperDraftProposal | null = null;
            if (rawDraft) {
                const summary = rawDraft.PlainEnglishSummary || 'Apply proposed configuration draft';
                const proposalId = `draft-${++this.msgSeq}`;
                this.rawDraftMap.set(proposalId, rawDraft);
                mappedDraft = {
                    ProposalID: proposalId,
                    Summary: summary,
                    SuggestedPresetKey: rawDraft.ProposedPresetKey ?? null,
                    SuggestedEmailLocalPart: rawDraft.ProposedEmailAddress ?? null,
                };
            }
            const assistantMsg = {
                ID: `a-${++this.msgSeq}`,
                Role: 'assistant' as const,
                Text: res.Output.AssistantMessage || 'Done.',
                DraftProposal: mappedDraft,
            };
            this.patch({ Messages: [...this.state.Messages, assistantMsg] });
        } catch (err) {
            if (turnGen === this.turnGeneration) {
                this.patch({ ErrorMessage: err instanceof Error ? err.message : 'Setup helper failed.' });
            }
        } finally {
            if (turnGen === this.turnGeneration) {
                this.patch({ IsSending: false });
            }
        }
    }

    private patch(next: Partial<AgentSetupHelperState>): void {
        this.state = { ...this.state, ...next };
        this.controller?.SetState(this.state);
        this.cdr.markForCheck();
    }
}
