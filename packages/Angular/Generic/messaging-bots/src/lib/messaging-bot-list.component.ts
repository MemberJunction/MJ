import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    ApplicationSettingEngine,
    MESSAGING_BOTS_ENTITY,
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    MessagingBotsDeleteOperation,
    MessagingBotsGetSetupInfoOperation,
    MissingPublisherFields,
    ParseTeamsPublisherDetails,
    TEAMS_PUBLISHER_DETAILS_SETTING,
    type ITeamsPublisherDetails,
    type MJMessagingBotEntityExtended,
    type MessagingBotsGetSetupInfoOutput,
} from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { Subscription } from 'rxjs';
import { DownloadBase64File } from './download-base64-file';
import { MessagingBotDialogComponent } from './messaging-bot-dialog.component';

interface AgentOption {
    ID: string;
    Name: string;
}

/** Lists the Teams bots, opens the dialog to add or edit one, and edits the Teams publisher details. */
@Component({
    selector: 'mj-messaging-bot-list',
    standalone: true,
    imports: [FormsModule, MJButtonDirective, MessagingBotDialogComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @if (Message) {
      <div class="mb-error">{{ Message }}</div>
    }
    @if (SetupInfo && !SetupInfo.TeamsEnabled) {
      <div class="mb-warning">Teams is not set up in this MJAPI server. Add the TeamsMessagingExtension entry to mj.config.cjs.</div>
    }

    <section class="mb-section">
      <div class="mb-row mb-header">
        <h3>Teams bots</h3>
        @if (!MainBot) {
          <button mjButton variant="primary" size="sm" (click)="OpenDialog(null, null)">Add main bot</button>
        }
        <select [(ngModel)]="NewAgentID" name="NewAgentID">
          <option [ngValue]="null">Select an agent…</option>
          @for (agent of AgentsWithoutBot; track agent.ID) {
            <option [ngValue]="agent.ID">{{ agent.Name }}</option>
          }
        </select>
        <button mjButton variant="secondary" size="sm" [disabled]="!NewAgentID" (click)="OpenDialog(null, NewAgentID)">Add agent bot</button>
      </div>
      <table class="mb-table">
        <thead><tr><th>Name</th><th>Agent</th><th>Status</th><th>Endpoint URL</th><th>App version</th><th></th></tr></thead>
        <tbody>
          @for (bot of Bots; track bot.ID) {
            <tr>
              <td>{{ bot.Name }}</td>
              <td>{{ AgentNameFor(bot) }}</td>
              <td>{{ bot.Status }}</td>
              <td><code>{{ EndpointFor(bot) }}</code></td>
              <td>{{ bot.AppVersion }}</td>
              <td class="mb-actions">
                <button mjButton variant="secondary" size="sm" (click)="OpenDialog(bot.ID, bot.AgentID)">Edit</button>
                <button mjButton variant="secondary" size="sm" [disabled]="Busy" (click)="ToggleStatus(bot)">{{ bot.Status === 'Active' ? 'Disable' : 'Enable' }}</button>
                <button mjButton variant="secondary" size="sm" [disabled]="Busy || !PublisherComplete" (click)="DownloadPackage(bot)">Download app package</button>
                @if (IsDeleting(bot)) {
                  <button mjButton variant="danger" size="sm" [disabled]="Busy" (click)="Delete(bot)">Delete</button>
                  <button mjButton variant="secondary" size="sm" (click)="DeletingID = null">Keep</button>
                } @else {
                  <button mjButton variant="secondary" size="sm" (click)="DeletingID = bot.ID">Delete…</button>
                }
              </td>
            </tr>
          } @empty {
            <tr><td colspan="6" class="mb-muted">No Teams bots yet. Add the main bot first.</td></tr>
          }
        </tbody>
      </table>
    </section>

    <section class="mb-section">
      <h3>Publisher details</h3>
      <p class="mb-muted">Every Teams app package of this MJ instance uses these values.</p>
      <label class="mb-field">Publisher name (at most 32 characters)<input type="text" name="PublisherName" maxlength="32" [(ngModel)]="Publisher.PublisherName" /></label>
      <label class="mb-field">Website URL<input type="url" name="WebsiteURL" [(ngModel)]="Publisher.WebsiteURL" /></label>
      <label class="mb-field">Privacy URL<input type="url" name="PrivacyURL" [(ngModel)]="Publisher.PrivacyURL" /></label>
      <label class="mb-field">Terms of use URL<input type="url" name="TermsURL" [(ngModel)]="Publisher.TermsURL" /></label>
      <label class="mb-field">Default tenant ID for new bots<input type="text" name="DefaultTenantID" [(ngModel)]="Publisher.DefaultTenantID" /></label>
      <label class="mb-field">Icon background color (#RRGGBB)<input type="text" name="AccentColor" [(ngModel)]="Publisher.AccentColor" /></label>
      <div class="mb-row">
        <button mjButton variant="primary" size="sm" [disabled]="Busy" (click)="SavePublisher()">Save publisher details</button>
        @if (PublisherMessage) { <span class="mb-muted">{{ PublisherMessage }}</span> }
      </div>
    </section>

    <mj-messaging-bot-dialog [Provider]="Provider" [BotID]="DialogBotID" [AgentID]="DialogAgentID" [Visible]="DialogVisible"
      (Saved)="OnSaved()" (Closed)="DialogVisible = false"></mj-messaging-bot-dialog>
    `,
    styles: [`
      .mb-section { margin-bottom: var(--mj-space-6); }
      .mb-row { display: flex; align-items: center; gap: var(--mj-space-2); flex-wrap: wrap; }
      .mb-header h3 { margin: 0 auto 0 0; }
      .mb-table { width: 100%; border-collapse: collapse; margin-top: var(--mj-space-3); }
      .mb-table th, .mb-table td { text-align: left; padding: var(--mj-space-2); border-bottom: 1px solid var(--mj-border-subtle); vertical-align: top; }
      .mb-actions { display: flex; gap: var(--mj-space-1); flex-wrap: wrap; }
      .mb-field { display: flex; flex-direction: column; gap: var(--mj-space-1); margin-bottom: var(--mj-space-3); max-width: 520px; }
      .mb-field input { padding: var(--mj-space-2); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-sm); background: var(--mj-bg-surface); }
      .mb-muted { color: var(--mj-text-muted); }
      .mb-warning, .mb-error { padding: var(--mj-space-2) var(--mj-space-3); border-radius: var(--mj-radius-sm); margin-bottom: var(--mj-space-3); }
      .mb-warning { border: 1px solid var(--mj-status-warning); }
      .mb-error { border: 1px solid var(--mj-status-error); }
    `],
})
export class MessagingBotListComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    public Bots: MJMessagingBotEntityExtended[] = [];
    public SetupInfo: MessagingBotsGetSetupInfoOutput | null = null;
    public Publisher: ITeamsPublisherDetails = { PublisherName: '', WebsiteURL: '', PrivacyURL: '', TermsURL: '', DefaultTenantID: '', AccentColor: '' };
    public PublisherMessage: string | null = null;
    public Message: string | null = null;
    public NewAgentID: string | null = null;
    public DeletingID: string | null = null;
    public DialogVisible = false;
    public DialogBotID: string | null = null;
    public DialogAgentID: string | null = null;
    public Busy = false;

    private readonly cdr = inject(ChangeDetectorRef);
    private subscription: Subscription | null = null;

    public async ngOnInit(): Promise<void> {
        await this.run(async () => {
            const provider = this.ProviderToUse;
            await this.settingEngine.Config(false, undefined, provider);
            await this.botEngine.Config(false, undefined, provider);
            await this.agentEngine.Config(false, undefined, provider);
            this.subscription = this.botEngine.Bots$.subscribe((bots) => {
                this.Bots = bots.filter((bot) => bot.Platform === 'Teams');
                this.cdr.markForCheck();
            });
            await this.loadSetupInfo();
            const details = ParseTeamsPublisherDetails(this.settingEngine.GetSetting(TEAMS_PUBLISHER_DETAILS_SETTING));
            this.Publisher = { ...this.Publisher, ...details };
        });
    }

    public ngOnDestroy(): void {
        this.subscription?.unsubscribe();
    }

    public get MainBot(): MJMessagingBotEntityExtended | undefined {
        return this.Bots.find((bot) => !bot.AgentID);
    }

    public get PublisherComplete(): boolean {
        return MissingPublisherFields(this.Publisher).length === 0;
    }

    /** Active, directly runnable agents that have no Teams bot yet. */
    public get AgentsWithoutBot(): AgentOption[] {
        const agentsWithBot = new UUIDSet(this.Bots.flatMap((bot) => (bot.AgentID ? [bot.AgentID] : [])));
        return this.agentEngine.Agents
            .filter((agent) => agent.Status === 'Active' && !!agent.Name && AIAgentPermissionHelper.IsDirectlyDiscoverable(agent))
            .filter((agent) => !agentsWithBot.Has(agent.ID))
            .map((agent) => ({ ID: agent.ID, Name: agent.Name ?? '' }))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    /** True when the delete of this bot waits for a confirm. */
    public IsDeleting(bot: MJMessagingBotEntityExtended): boolean {
        return !!this.DeletingID && UUIDsEqual(this.DeletingID, bot.ID);
    }

    public AgentNameFor(bot: MJMessagingBotEntityExtended): string {
        if (!bot.AgentID) {
            return 'All agents (main bot)';
        }
        return this.agentEngine.Agents.find((agent) => UUIDsEqual(agent.ID, bot.AgentID))?.Name ?? bot.AgentID;
    }

    public EndpointFor(bot: MJMessagingBotEntityExtended): string {
        const base = this.SetupInfo?.EndpointBaseURL;
        if (!base) {
            return 'Teams is not set up in this server';
        }
        return bot.Path ? `${base.replace(/\/+$/, '')}/${bot.Path}` : base;
    }

    public OpenDialog(botID: string | null, agentID: string | null): void {
        this.DialogBotID = botID;
        this.DialogAgentID = agentID;
        this.DialogVisible = true;
        this.cdr.markForCheck();
    }

    public async OnSaved(): Promise<void> {
        this.NewAgentID = null;
        await this.run(() => this.botEngine.Config(true, undefined, this.ProviderToUse));
    }

    /** Disables or enables a bot with a normal entity save. */
    public async ToggleStatus(bot: MJMessagingBotEntityExtended): Promise<void> {
        await this.run(async () => {
            const provider = this.ProviderToUse;
            const record = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, provider.CurrentUser);
            if (!(await record.Load(bot.ID))) {
                this.Message = 'The bot was not found.';
                return;
            }
            record.Status = record.Status === 'Active' ? 'Disabled' : 'Active';
            if (!(await record.Save())) {
                this.Message = record.LatestResult?.CompleteMessage ?? 'The save failed.';
                return;
            }
            await this.botEngine.Config(true, undefined, provider);
        });
    }

    public async DownloadPackage(bot: MJMessagingBotEntityExtended): Promise<void> {
        await this.run(async () => {
            const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: bot.ID }, { provider: this.ProviderToUse });
            if (!result.Success || !result.Output) {
                this.Message = result.ErrorMessage ?? 'The app package could not be built.';
                return;
            }
            DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
            await this.botEngine.Config(true, undefined, this.ProviderToUse);
        });
    }

    public async Delete(bot: MJMessagingBotEntityExtended): Promise<void> {
        await this.run(async () => {
            this.DeletingID = null;
            const result = await new MessagingBotsDeleteOperation().Execute({ BotID: bot.ID }, { provider: this.ProviderToUse });
            if (!result.Success) {
                this.Message = result.ErrorMessage ?? 'The delete failed.';
            }
            await this.botEngine.Config(true, undefined, this.ProviderToUse);
        });
    }

    /** Saves the publisher details as the global Application Setting. */
    public async SavePublisher(): Promise<void> {
        await this.run(async () => {
            const details: ITeamsPublisherDetails = {
                ...this.Publisher,
                DefaultTenantID: this.Publisher.DefaultTenantID?.trim() || null,
                AccentColor: this.Publisher.AccentColor?.trim() || null,
            };
            const saved = await this.settingEngine.SetSetting(TEAMS_PUBLISHER_DETAILS_SETTING, JSON.stringify(details), undefined, this.ProviderToUse.CurrentUser);
            this.PublisherMessage = saved ? 'Saved.' : 'The save failed.';
            await this.loadSetupInfo();
        });
    }

    /** The bot cache of this component's provider. */
    private get botEngine(): MessagingBotEngine {
        return MessagingBotEngine.GetProviderInstance(this.ProviderToUse, MessagingBotEngine) as MessagingBotEngine;
    }

    /** The agent cache of this component's provider. */
    private get agentEngine(): AIEngineBase {
        return AIEngineBase.GetProviderInstance(this.ProviderToUse, AIEngineBase) as AIEngineBase;
    }

    /** The Application Setting cache of this component's provider. */
    private get settingEngine(): ApplicationSettingEngine {
        return ApplicationSettingEngine.GetProviderInstance(this.ProviderToUse, ApplicationSettingEngine) as ApplicationSettingEngine;
    }

    private async loadSetupInfo(): Promise<void> {
        const setup = await new MessagingBotsGetSetupInfoOperation().Execute({}, { provider: this.ProviderToUse });
        this.SetupInfo = setup.Success && setup.Output ? setup.Output : null;
        if (!this.SetupInfo) {
            this.Message = setup.ErrorMessage ?? 'Could not read the Teams setup.';
        }
    }

    /** Runs one action with the busy flag on, and shows a thrown error. */
    private async run(action: () => Promise<void>): Promise<void> {
        this.Busy = true;
        this.Message = null;
        this.cdr.markForCheck();
        try {
            await action();
        } catch (error) {
            this.Message = error instanceof Error ? error.message : String(error);
        } finally {
            this.Busy = false;
            this.cdr.markForCheck();
        }
    }
}
