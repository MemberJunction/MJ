import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnInit,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { type ConnectedPosition } from '@angular/cdk/overlay';
import { LogError } from '@memberjunction/core';
import { AIEngineBase, AgentModeSettingKey } from '@memberjunction/ai-engine-base';
import type { MJAIAgentConfigurationEntity } from '@memberjunction/core-entities';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Per-agent quality/speed mode picker. Docked in the composer bottom-left
 * footer (or standalone in a header). Lists the **active agent's** configured
 * presets (e.g. Draft / Standard / High) from
 * `AIEngineBase.Instance.GetAgentConfigurationPresets(agentId)` and lets
 * the user pick the one applied to all SUBSEQUENT requests in this
 * conversation. Past messages are not retroactively re-routed.
 *
 * Choice persists per-user, per-agent via `UserInfoEngine` (key
 * `mj.agentMode.<agentId>` = preset name). Cross-device, cross-browser
 * — same model the form-variant preference uses. No DB schema changes.
 *
 * Auto-hides when the active agent has fewer than 2 presets — a
 * single-mode agent doesn't need a switcher.
 */
@Component({
    standalone: false,
    selector: 'mj-conversation-mode-picker',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (Presets.length >= 2) {
            <div
                class="mj-cv-mode-picker"
                [class.mj-cv-mode-picker--open]="IsOpen"
                [class.mj-cv-mode-picker--ghost]="Appearance === 'ghost'"
                cdkOverlayOrigin
                #triggerOrigin="cdkOverlayOrigin">
                <button
                    #triggerButton
                    type="button"
                    class="mj-cv-mode-picker__trigger"
                    [title]="ButtonTitle"
                    [disabled]="Disabled"
                    aria-haspopup="listbox"
                    [attr.aria-expanded]="IsOpen"
                    (click)="Toggle($event)">
                    <span class="mj-cv-mode-picker__label">{{ CurrentLabel }}</span>
                    <i class="fa-solid fa-chevron-down mj-cv-mode-picker__caret" aria-hidden="true"></i>
                </button>
                <ng-template
                    cdkConnectedOverlay
                    [cdkConnectedOverlayOrigin]="triggerOrigin"
                    [cdkConnectedOverlayOpen]="IsOpen"
                    [cdkConnectedOverlayPositions]="OverlayPositions"
                    [cdkConnectedOverlayPush]="true"
                    [cdkConnectedOverlayHasBackdrop]="true"
                    cdkConnectedOverlayBackdropClass="cdk-overlay-transparent-backdrop"
                    (backdropClick)="Close()"
                    (detach)="Close()"
                    (overlayKeydown)="OnOverlayKeydown($event)">
                    <div
                        class="mj-cv-mode-picker__menu"
                        role="listbox"
                        aria-label="Mode for the next message"
                        (click)="$event.stopPropagation()">
                        <div class="mj-cv-mode-picker__menu-header">Mode for the next message</div>
                        @for (p of Presets; track p.ID) {
                            <button
                                type="button"
                                role="option"
                                class="mj-cv-mode-picker__item"
                                [class.mj-cv-mode-picker__item--selected]="IsSelected(p)"
                                [attr.aria-selected]="IsSelected(p)"
                                [title]="p.Description || p.Name"
                                (click)="PickPreset(p)">
                                <div class="mj-cv-mode-picker__item-text">
                                    <span class="mj-cv-mode-picker__item-name">{{ p.DisplayName || p.Name }}</span>
                                    @if (p.Description) {
                                        <span class="mj-cv-mode-picker__item-desc">{{ p.Description }}</span>
                                    }
                                </div>
                            </button>
                        }
                    </div>
                </ng-template>
            </div>
        }
    `,
    styles: [`
        .mj-cv-mode-picker { position: relative; display: inline-flex; align-items: center; }
        .mj-cv-mode-picker__trigger {
            display: inline-flex; align-items: center; gap: 6px;
            padding: 6px 12px; min-height: 32px; box-sizing: border-box;
            background: var(--mj-bg-surface-card); border: 1px solid var(--mj-border-default);
            border-radius: 4px; cursor: pointer;
            color: var(--mj-text-primary); font-family: inherit; font-size: 0.8125rem; line-height: 1.5;
            transition: background 120ms, border-color 120ms, color 120ms;
        }
        .mj-cv-mode-picker__trigger:hover:not(:disabled) {
            background: var(--mj-bg-surface-hover); border-color: var(--mj-border-strong);
        }
        .mj-cv-mode-picker__trigger:focus-visible {
            outline: 2px solid var(--mj-border-focus);
            outline-offset: 1px;
        }
        .mj-cv-mode-picker__trigger:disabled { opacity: 0.5; cursor: not-allowed; }
        .mj-cv-mode-picker--open .mj-cv-mode-picker__trigger { border-color: var(--mj-border-focus); }
        .mj-cv-mode-picker--ghost .mj-cv-mode-picker__trigger {
            padding: 4px 8px;
            min-height: 28px;
            gap: 5px;
            background: transparent;
            border-color: transparent;
            border-radius: var(--mj-radius-md, 8px);
            color: var(--mj-text-secondary);
            font-size: 0.78rem;
            font-weight: 500;
            line-height: 1.3;
        }
        .mj-cv-mode-picker--ghost .mj-cv-mode-picker__trigger:hover:not(:disabled) {
            background: color-mix(in srgb, var(--mj-text-primary) 6%, transparent);
            border-color: transparent;
            color: var(--mj-text-primary);
        }
        .mj-cv-mode-picker--ghost.mj-cv-mode-picker--open .mj-cv-mode-picker__trigger {
            background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
            border-color: transparent;
            color: var(--mj-brand-primary);
        }
        .mj-cv-mode-picker__label { max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .mj-cv-mode-picker__caret { font-size: 9px; opacity: 0.65; transition: transform 120ms ease; }
        .mj-cv-mode-picker--open .mj-cv-mode-picker__caret { transform: rotate(180deg); }
        .mj-cv-mode-picker__menu {
            min-width: 260px; max-width: calc(100vw - 16px); max-height: 360px; overflow-y: auto;
            background: var(--mj-bg-surface-elevated); border: 1px solid var(--mj-border-default);
            border-radius: var(--mj-radius-md, 8px);
            box-shadow: var(--mj-shadow-lg);
            padding: 4px 0;
        }
        .mj-cv-mode-picker__menu-header {
            padding: 6px 12px 4px; font-size: 11px; text-transform: uppercase;
            letter-spacing: 0.04em; color: var(--mj-text-muted);
        }
        .mj-cv-mode-picker__item {
            display: flex; align-items: flex-start; gap: 10px; width: 100%;
            padding: 8px 12px; background: transparent; border: none; cursor: pointer;
            color: var(--mj-text-primary); font-family: inherit; font-size: 13px; text-align: left;
        }
        .mj-cv-mode-picker__item:hover { background: var(--mj-bg-surface-hover); }
        .mj-cv-mode-picker__item--selected { background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent); }
        .mj-cv-mode-picker__item-text { flex: 1; display: flex; flex-direction: column; gap: 2px; }
        .mj-cv-mode-picker__item-name { font-weight: 600; }
        .mj-cv-mode-picker__item-desc { font-size: 11px; color: var(--mj-text-muted); }
    `]
})
export class ConversationModePickerComponent implements OnInit {
    private static readonly abovePositions: ConnectedPosition[] = [
        { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -6 },
        { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -6 },
        { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
        { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 6 },
    ];

    private static readonly belowPositions: ConnectedPosition[] = [
        { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 4 },
        { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
        { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -4 },
    ];

    /**
     * The agent the picker should show presets for. When this changes,
     * the picker re-resolves the available presets and the user's saved
     * choice for that agent. Null hides the picker entirely.
     */
    @Input()
    public set AgentID(value: string | null) {
        const isSame = value === this._agentID || (!!value && !!this._agentID && UUIDsEqual(value, this._agentID));
        if (isSame) return;
        this._agentID = value;
        this.IsOpen = false;
        this.refresh();
    }
    public get AgentID(): string | null { return this._agentID; }

    /** Disable interactions (e.g. during agent execution). */
    @Input() Disabled: boolean = false;

    /** Visual presentation: `'default'` (bordered chrome button) or `'ghost'` (compact borderless composer pill). */
    @Input() Appearance: 'default' | 'ghost' = 'default';

    /** Preferred popover placement relative to the trigger (`'above'` for bottom-docked composer, `'below'` for top header). */
    @Input() Placement: 'above' | 'below' = 'below';

    /**
     * Emitted whenever the user picks a preset. Payload is the
     * `MJ: AI Agent Configurations.ID` — exactly what
     * `MessageInputComponent` forwards as `agentConfigurationPresetId`
     * on the next message route. Null when the picker is cleared or
     * the active agent has no presets.
     */
    @Output() PresetChanged = new EventEmitter<string | null>();

    @ViewChild('triggerButton') private triggerButton?: ElementRef<HTMLButtonElement>;

    public Presets: MJAIAgentConfigurationEntity[] = [];
    public CurrentPreset: MJAIAgentConfigurationEntity | null = null;
    public IsOpen = false;

    private _agentID: string | null = null;
    private refreshSeq = 0;
    private readonly cdr = inject(ChangeDetectorRef);

    public get OverlayPositions(): ConnectedPosition[] {
        return this.Placement === 'above'
            ? ConversationModePickerComponent.abovePositions
            : ConversationModePickerComponent.belowPositions;
    }

    public async ngOnInit(): Promise<void> {
        await this.refresh();
    }

    public get CurrentLabel(): string {
        return this.CurrentPreset?.DisplayName ?? this.CurrentPreset?.Name ?? 'Mode';
    }

    public get ButtonTitle(): string {
        if (!this.CurrentPreset) return 'Pick a mode';
        const base = `Mode: ${this.CurrentLabel}`;
        const desc = this.CurrentPreset.Description ?? '';
        return desc ? `${base} — ${desc}\n\nClick to change. Applies to the NEXT message.` : `${base} — click to change`;
    }

    public IsSelected(p: MJAIAgentConfigurationEntity): boolean {
        return !!this.CurrentPreset && UUIDsEqual(p.ID, this.CurrentPreset.ID);
    }

    public Toggle(event: MouseEvent): void {
        event.stopPropagation();
        if (this.Disabled || this.Presets.length < 2) return;
        this.IsOpen = !this.IsOpen;
        this.cdr.markForCheck();
    }

    public Close(restoreFocus = false): void {
        if (!this.IsOpen) return;
        this.IsOpen = false;
        this.cdr.markForCheck();
        if (restoreFocus) {
            this.triggerButton?.nativeElement?.focus();
        }
    }

    public OnOverlayKeydown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.preventDefault();
            this.Close(true);
        }
    }

    public PickPreset(p: MJAIAgentConfigurationEntity): void {
        this.IsOpen = false;
        if (this.CurrentPreset && UUIDsEqual(p.ID, this.CurrentPreset.ID)) {
            this.cdr.markForCheck();
            return;
        }
        this.CurrentPreset = p;
        // Persist by NAME (not ID) so the preference survives a
        // metadata refresh that re-stamps preset IDs. Resolution back to
        // the actual config row on read happens via
        // GetAgentConfigurationPresetByName at refresh time.
        if (this._agentID) {
            UserInfoEngine.Instance.SetSettingDebounced(this.storageKey(this._agentID), p.Name);
        }
        this.PresetChanged.emit(p.ID);
        this.cdr.markForCheck();
    }

    /** Re-load presets for the active agent and apply the saved choice. */
    private async refresh(): Promise<void> {
        const seq = ++this.refreshSeq;
        const targetAgentId = this._agentID;
        if (!targetAgentId) {
            this.Presets = [];
            this.CurrentPreset = null;
            this.PresetChanged.emit(null);
            this.cdr.markForCheck();
            return;
        }
        try {
            await AIEngineBase.Instance.Config(false);
            if (seq !== this.refreshSeq) return;
            this.Presets = AIEngineBase.Instance.GetAgentConfigurationPresets(targetAgentId, true) ?? [];
            this.CurrentPreset = this.resolveSavedOrDefault();
            this.PresetChanged.emit(this.CurrentPreset?.ID ?? null);
            this.cdr.markForCheck();
        } catch (err) {
            if (seq === this.refreshSeq) {
                this.Presets = [];
                this.CurrentPreset = null;
                this.PresetChanged.emit(null);
                this.cdr.markForCheck();
            }
            LogError(`ConversationModePicker.refresh: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    /** User's saved pick (by Name) → preset, or the agent's IsDefault row. */
    private resolveSavedOrDefault(): MJAIAgentConfigurationEntity | null {
        if (!this._agentID || this.Presets.length === 0) return null;
        const savedName = UserInfoEngine.Instance.GetSetting(this.storageKey(this._agentID));
        if (savedName) {
            const match = AIEngineBase.Instance.GetAgentConfigurationPresetByName(this._agentID, savedName);
            if (match) return match;
        }
        return this.Presets.find(p => p.IsDefault) ?? this.Presets[0];
    }

    private storageKey(agentID: string): string {
        return AgentModeSettingKey(agentID);
    }
}
