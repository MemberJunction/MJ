import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { MessagingBotsPlatform } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { AgentIconView } from './agent-icon-view';
import { FilterAgentChoices } from './bot-panel-view';
import { BOT_PANEL_STYLES } from './bot-panel.styles';
import { MessagingBotIconComponent } from './messaging-bot-icon.component';
import { PLATFORM_TEXTS, type PlatformTexts } from './platform-texts';
import type { PublishChoice } from './publish-steps';

/** One choice in the agent list. `ID` is null for the All agents app. */
export interface AgentChoice {
    ID: string | null;
    Name: string;
    Description: string;
    View: AgentIconView;
    /** True when the agent already has an app on the platform. */
    Taken: boolean;
}

let nextPickerID = 0;

/** Step 1 of the add panel: a search field and a radio list of the agents that can go to the platform. */
@Component({
    selector: 'mj-messaging-bot-agent-picker',
    standalone: true,
    imports: [FormsModule, MessagingBotIconComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <div>
      <h3 class="bp-h2">{{ Texts.AgentQuestion }}</h3>
      <p class="bp-lede">{{ Texts.AgentLede }}</p>
    </div>
    <div class="ap-search">
      <label class="bp-sr" [for]="IdPrefix + '-search'">Search agents</label>
      <i class="fa-solid fa-magnifying-glass ap-search-icon" aria-hidden="true"></i>
      <input class="mj-input bp-input ap-search-input" type="search" placeholder="Search agents" [id]="IdPrefix + '-search'"
        [(ngModel)]="Search" (ngModelChange)="OnSearch()" />
    </div>
    <fieldset class="ap-choices">
      <legend class="bp-sr">Agent</legend>
      @for (choice of VisibleChoices; track choice.ID ?? 'main') {
        <label class="ap-choice" [class.ap-chosen]="IsChosen(choice)" [class.ap-taken]="choice.Taken">
          <input type="radio" [name]="IdPrefix + '-agent'" [checked]="IsChosen(choice)" [disabled]="choice.Taken" (change)="Choose(choice)" />
          <mj-messaging-bot-icon [View]="choice.View" [Size]="36" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
          <span class="bp-grow">
            <span class="ap-name">{{ choice.Name }}</span>
            @if (choice.Description) { <span class="ap-desc">{{ choice.Description }}</span> }
          </span>
          @if (choice.Taken) { <span class="bp-chip bp-chip-success bp-chip-plain">{{ Texts.InPlatform }}</span> }
        </label>
      } @empty {
        <p class="bp-muted">{{ Choices.length === 0 ? 'No agents can be added.' : 'No agents match the search.' }}</p>
      }
    </fieldset>
    <p class="bp-muted bp-small ap-note">Only active agents that you can run are listed. An agent can have one {{ Texts.AppNoun }}.</p>
    `,
    styles: [
        BOT_PANEL_STYLES,
        `
      :host { display: flex; flex-direction: column; gap: var(--mj-space-4); }
      .ap-search { position: relative; }
      .ap-search-icon { position: absolute; left: var(--mj-space-3-5); top: 50%; transform: translateY(-50%); color: var(--mj-text-muted); }
      .ap-search-input { padding-left: 42px; }
      .ap-choices { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--mj-space-2); }
      .ap-choice {
        display: flex; align-items: center; gap: var(--mj-space-3); padding: var(--mj-space-3) var(--mj-space-3-5);
        border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-lg); cursor: pointer;
      }
      .ap-choice:hover { border-color: var(--mj-border-strong); }
      .ap-choice:focus-within { outline: 2px solid var(--mj-border-focus); outline-offset: 2px; }
      .ap-choice input { width: 18px; height: 18px; margin: 0; flex-shrink: 0; accent-color: var(--mj-brand-primary); }
      .ap-chosen { border-color: var(--mj-brand-primary); background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface)); }
      .ap-taken { opacity: 0.6; cursor: not-allowed; }
      .ap-name { display: block; font-weight: var(--mj-font-semibold); }
      .ap-desc { display: block; font-size: var(--mj-text-sm); color: var(--mj-text-muted); }
      .ap-note { margin: 0; }
    `,
    ],
})
export class MessagingBotAgentPickerComponent {
    @Input() Platform: MessagingBotsPlatform = 'Teams';
    /** All choices: the All agents app first when there is none yet, then the agents. */
    @Input()
    set Choices(value: AgentChoice[]) {
        this._choices = value;
        this.OnSearch();
    }
    get Choices(): AgentChoice[] {
        return this._choices;
    }
    /** The chosen agent or the All agents app. */
    @Input() Choice: PublishChoice | null = null;
    /** Image of the MJ icon, for the All agents app. */
    @Input() MJIconSrc: string | null = null;
    @Output() ChoiceChange = new EventEmitter<PublishChoice>();

    public get Texts(): PlatformTexts {
        return PLATFORM_TEXTS[this.Platform];
    }

    public Search = '';
    public VisibleChoices: AgentChoice[] = [];
    public readonly IdPrefix = `mj-bot-agent-picker-${nextPickerID++}`;

    private _choices: AgentChoice[] = [];

    public OnSearch(): void {
        this.VisibleChoices = FilterAgentChoices(this._choices, this.Search);
    }

    public IsChosen(choice: AgentChoice): boolean {
        const current = this.Choice;
        if (!current) {
            return false;
        }
        if (choice.ID === null) {
            return current.Kind === 'Main';
        }
        return current.Kind === 'Agent' && UUIDsEqual(current.AgentID, choice.ID);
    }

    public Choose(choice: AgentChoice): void {
        if (!choice.Taken) {
            this.ChoiceChange.emit(choice.ID === null ? { Kind: 'Main' } : { Kind: 'Agent', AgentID: choice.ID });
        }
    }
}
