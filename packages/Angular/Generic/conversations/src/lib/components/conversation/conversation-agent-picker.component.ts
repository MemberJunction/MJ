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
import type { UserInfo } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { UserInfoEngine, type MJConversationEntity } from '@memberjunction/core-entities';
import { DefaultAgentResolver } from '@memberjunction/conversations-runtime';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { UUIDsEqual } from '@memberjunction/global';
import { IsAgentAllowed } from '@memberjunction/ai-core-plus';
import { ConversationAgentService } from '../../services/conversation-agent.service';

/**
 * Header widget that lets a user pin a default AI agent on the active
 * conversation. The pinned agent (saved to
 * `MJConversationEntity.DefaultAgentID`) takes precedence over the
 * embedder-supplied default in `MessageInputComponent.routeMessage()` —
 * non-mention messages route to it instead of Sage.
 *
 * Eligible agents are top-level, Active, non-Sub-Agent rows from
 * `AIEngineBase.Instance.ReadableAgents`. The widget renders as a compact button
 * showing the current pin (or "Auto" when nothing is pinned). Clicking
 * opens an inline list with a "Clear" option to remove the pin.
 *
 * The host controls visibility via `<mj-conversation-chat-area>`'s
 * `[showAgentPicker]` input (default true). Surfaces that don't want this
 * UX (e.g. agent-less embed) set it to false.
 */
@Component({
    standalone: false,
    selector: 'mj-conversation-agent-picker',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div
            class="mj-cv-agent-picker"
            [class.mj-cv-agent-picker--open]="IsOpen"
            [class.mj-cv-agent-picker--ghost]="Appearance === 'ghost'"
            cdkOverlayOrigin
            #triggerOrigin="cdkOverlayOrigin">
            <button
                #triggerButton
                type="button"
                class="mj-cv-agent-picker__trigger"
                [title]="ButtonTitle"
                [disabled]="Disabled || !Conversation"
                aria-haspopup="listbox"
                [attr.aria-expanded]="IsOpen"
                (click)="Toggle($event)">
                @if (CurrentAgentLogoUrl) {
                    <img [src]="CurrentAgentLogoUrl" [alt]="CurrentAgentLabel" class="mj-cv-agent-picker__avatar" />
                } @else {
                    <i [class]="CurrentAgentIconClass" aria-hidden="true"></i>
                }
                <span class="mj-cv-agent-picker__label">{{ CurrentAgentLabel }}</span>
                <i class="fa-solid fa-chevron-down mj-cv-agent-picker__caret" aria-hidden="true"></i>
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
                    class="mj-cv-agent-picker__menu"
                    role="listbox"
                    aria-label="Default agent for this conversation"
                    (click)="$event.stopPropagation()">
                    <div class="mj-cv-agent-picker__menu-header">Default agent for this conversation</div>
                    <button
                        type="button"
                        role="option"
                        class="mj-cv-agent-picker__item"
                        [class.mj-cv-agent-picker__item--selected]="!Conversation?.DefaultAgentID"
                        [attr.aria-selected]="!Conversation?.DefaultAgentID"
                        (click)="PickAgent(null)">
                        <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                        <span>Auto (use default)</span>
                    </button>
                    @if (MyEligibleAgents.length > 0) {
                        <div class="mj-cv-agent-picker__section-label">My Agents</div>
                        @for (agent of MyEligibleAgents; track agent.ID) {
                            <button
                                type="button"
                                role="option"
                                class="mj-cv-agent-picker__item"
                                [class.mj-cv-agent-picker__item--selected]="IsSelected(agent)"
                                [attr.aria-selected]="IsSelected(agent)"
                                [title]="agent.Description || agent.Name"
                                (click)="PickAgent(agent)">
                                @if (agent.LogoURL) {
                                    <img [src]="agent.LogoURL" [alt]="agent.Name" class="mj-cv-agent-picker__avatar" />
                                } @else {
                                    <i [class]="IconClassFor(agent)" aria-hidden="true"></i>
                                }
                                <span class="mj-cv-agent-picker__item-name">{{ agent.Name }}</span>
                                @if (IsUserDefaultAgent(agent)) {
                                    <span class="mj-cv-agent-picker__default-tag">Default</span>
                                }
                                @if (BaseAgentNameFor(agent)) {
                                    <span class="mj-cv-agent-picker__base-tag">{{ BaseAgentNameFor(agent) }}</span>
                                }
                            </button>
                        }
                    }
                    @if (CatalogEligibleAgents.length > 0) {
                        @if (MyEligibleAgents.length > 0) {
                            <div class="mj-cv-agent-picker__section-label">Catalog Agents</div>
                        }
                        @for (agent of CatalogEligibleAgents; track agent.ID) {
                            <button
                                type="button"
                                role="option"
                                class="mj-cv-agent-picker__item"
                                [class.mj-cv-agent-picker__item--selected]="IsSelected(agent)"
                                [attr.aria-selected]="IsSelected(agent)"
                                [title]="agent.Description || agent.Name"
                                (click)="PickAgent(agent)">
                                @if (agent.LogoURL) {
                                    <img [src]="agent.LogoURL" [alt]="agent.Name" class="mj-cv-agent-picker__avatar" />
                                } @else {
                                    <i [class]="IconClassFor(agent)" aria-hidden="true"></i>
                                }
                                <span class="mj-cv-agent-picker__item-name">{{ agent.Name }}</span>
                                @if (IsUserDefaultAgent(agent)) {
                                    <span class="mj-cv-agent-picker__default-tag">Default</span>
                                }
                            </button>
                        }
                    }
                    @if (EligibleAgents.length === 0) {
                        <div class="mj-cv-agent-picker__empty">No agents available</div>
                    }
                    @if (CanShowUserDefaultFooter) {
                        <div class="mj-cv-agent-picker__footer">
                            @if (CanSetPinnedAsUserDefault) {
                                <button
                                    type="button"
                                    class="mj-cv-agent-picker__footer-btn"
                                    [disabled]="IsSavingUserDefault"
                                    (click)="SetUserDefaultAgent(CurrentPinnedAgent?.ID ?? null)">
                                    <i class="fa-solid fa-star" aria-hidden="true"></i>
                                    <span>Default {{ CurrentPinnedAgent?.Name }} for new chats</span>
                                </button>
                            } @else if (UserDefaultAgentId) {
                                <button
                                    type="button"
                                    class="mj-cv-agent-picker__footer-btn"
                                    [disabled]="IsSavingUserDefault"
                                    (click)="SetUserDefaultAgent(null)">
                                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                                    <span>Reset new-chat default to org default</span>
                                </button>
                            }
                        </div>
                    }
                </div>
            </ng-template>
        </div>
    `,
    styles: [`
        /* Match mjButton size="sm" in default appearance, and compact borderless
           ghost pill when docked inside the composer bottom-left toolbar. */
        .mj-cv-agent-picker { position: relative; display: inline-flex; align-items: center; }
        .mj-cv-agent-picker__trigger {
            display: inline-flex; align-items: center; gap: 6px;
            padding: 6px 12px; min-height: 32px; box-sizing: border-box;
            background: var(--mj-bg-surface-card); border: 1px solid var(--mj-border-default);
            border-radius: 4px; cursor: pointer;
            color: var(--mj-text-primary); font-family: inherit; font-size: 0.8125rem; line-height: 1.5;
            transition: background 120ms, border-color 120ms, color 120ms;
        }
        .mj-cv-agent-picker__trigger:hover:not(:disabled) {
            background: var(--mj-bg-surface-hover); border-color: var(--mj-border-strong);
        }
        .mj-cv-agent-picker__trigger:focus-visible {
            outline: 2px solid var(--mj-border-focus);
            outline-offset: 1px;
        }
        .mj-cv-agent-picker__trigger:disabled { opacity: 0.5; cursor: not-allowed; }
        .mj-cv-agent-picker--open .mj-cv-agent-picker__trigger { border-color: var(--mj-border-focus); }
        .mj-cv-agent-picker--ghost .mj-cv-agent-picker__trigger {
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
        .mj-cv-agent-picker--ghost .mj-cv-agent-picker__trigger:hover:not(:disabled) {
            background: color-mix(in srgb, var(--mj-text-primary) 6%, transparent);
            border-color: transparent;
            color: var(--mj-text-primary);
        }
        .mj-cv-agent-picker--ghost.mj-cv-agent-picker--open .mj-cv-agent-picker__trigger {
            background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
            border-color: transparent;
            color: var(--mj-brand-primary);
        }
        .mj-cv-agent-picker__label { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .mj-cv-agent-picker--ghost .mj-cv-agent-picker__label { max-width: 120px; }
        .mj-cv-agent-picker__caret { font-size: 9px; opacity: 0.65; transition: transform 120ms ease; }
        .mj-cv-agent-picker--open .mj-cv-agent-picker__caret { transform: rotate(180deg); }
        .mj-cv-agent-picker__avatar {
            width: 16px; height: 16px; border-radius: var(--mj-radius-full, 999px);
            object-fit: cover; flex-shrink: 0;
        }
        .mj-cv-agent-picker__menu {
            min-width: 240px; max-width: calc(100vw - 16px); max-height: 340px; overflow-y: auto;
            background: var(--mj-bg-surface-elevated); border: 1px solid var(--mj-border-default);
            border-radius: var(--mj-radius-md, 8px);
            box-shadow: var(--mj-shadow-lg);
            padding: 4px 0;
        }
        .mj-cv-agent-picker__menu-header {
            padding: 6px 12px 4px; font-size: 11px; text-transform: uppercase;
            letter-spacing: 0.04em; color: var(--mj-text-muted);
        }
        .mj-cv-agent-picker__section-label {
            padding: 6px 12px 3px; font-size: 10px; font-weight: 700; text-transform: uppercase;
            letter-spacing: 0.05em; color: var(--mj-text-muted);
            border-top: 1px solid var(--mj-border-default); margin-top: 4px;
        }
        .mj-cv-agent-picker__item {
            display: flex; align-items: center; gap: 8px; width: 100%;
            padding: 6px 12px; background: transparent; border: none; cursor: pointer;
            color: var(--mj-text-primary); font-family: inherit; font-size: 13px; text-align: left;
        }
        .mj-cv-agent-picker__item i { width: 14px; text-align: center; color: var(--mj-text-secondary); flex-shrink: 0; }
        .mj-cv-agent-picker__item-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .mj-cv-agent-picker__base-tag {
            font-size: 10px; padding: 1px 6px; border-radius: var(--mj-radius-full, 999px);
            background: var(--mj-bg-surface-sunken); color: var(--mj-text-muted); flex-shrink: 0;
        }
        .mj-cv-agent-picker__default-tag {
            font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: var(--mj-radius-full, 999px);
            background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
            color: var(--mj-brand-primary); flex-shrink: 0;
        }
        .mj-cv-agent-picker__footer {
            border-top: 1px solid var(--mj-border-default); margin-top: 4px; padding-top: 4px;
        }
        .mj-cv-agent-picker__footer-btn {
            display: flex; align-items: center; gap: 8px; width: 100%;
            padding: 6px 12px; background: transparent; border: none; cursor: pointer;
            color: var(--mj-brand-primary); font-family: inherit; font-size: 12px; font-weight: 500; text-align: left;
        }
        .mj-cv-agent-picker__footer-btn:hover:not(:disabled) { background: var(--mj-bg-surface-hover); }
        .mj-cv-agent-picker__footer-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .mj-cv-agent-picker__item:hover { background: var(--mj-bg-surface-hover); }
        .mj-cv-agent-picker__item--selected { background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent); }
        .mj-cv-agent-picker__item--selected i { color: var(--mj-brand-primary); }
        .mj-cv-agent-picker__empty { padding: 8px 12px; font-size: 12px; color: var(--mj-text-muted); }
    `]
})
export class ConversationAgentPickerComponent implements OnInit {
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

    /** The conversation whose `DefaultAgentID` this widget edits. */
    @Input() Conversation: MJConversationEntity | null = null;

    /** Required for the Save() audit context. */
    @Input() CurrentUser: UserInfo | null = null;

    /** Disable the picker (e.g. read-only conversation). */
    @Input() Disabled: boolean = false;

    /** Visual presentation: `'default'` (bordered chrome button) or `'ghost'` (compact borderless composer pill). */
    @Input() Appearance: 'default' | 'ghost' = 'default';

    /** Preferred popover placement relative to the trigger (`'above'` for bottom-docked composer, `'below'` for top header). */
    @Input() Placement: 'above' | 'below' = 'below';

    /**
     * Active replying/routed agent ID for the next composer turn (e.g. from `@Agent` tag or
     * mid-thread continuity). When set, the pill syncs its displayed label, icon, and selection
     * indicator to this active agent instead of staying stuck on `Conversation.DefaultAgentID`.
     */
    @Input()
    set ActiveAgentID(value: string | null) {
        if (this._activeAgentId === value) {
            return;
        }
        this._activeAgentId = value ?? null;
        this.cdr.markForCheck();
    }
    get ActiveAgentID(): string | null {
        return this._activeAgentId;
    }

    /** Optional display name fallback for `ActiveAgentID` when the agent is not yet in the local catalog. */
    @Input()
    set ActiveAgentName(value: string | null) {
        if (this._activeAgentName === value) {
            return;
        }
        this._activeAgentName = value ?? null;
        this.cdr.markForCheck();
    }
    get ActiveAgentName(): string | null {
        return this._activeAgentName;
    }

    /**
     * The agents the chat allows (the chat area's `AllowedAgentIDs`). Only these can be pinned.
     * Null (the default) offers every eligible agent.
     */
    @Input()
    set AllowedAgentIDs(value: readonly string[] | null) {
        this._allowedAgentIDs = value ?? null;
        this.applyAllowedAgents();
    }
    get AllowedAgentIDs(): readonly string[] | null {
        return this._allowedAgentIDs;
    }

    /** Emitted after a successful save with the new (or null) agent ID. */
    @Output() AgentChanged = new EventEmitter<string | null>();

    /** Emitted after the user updates their per-user default agent for new chats (`Conversations.DefaultAgentID`). */
    @Output() UserDefaultAgentChanged = new EventEmitter<string | null>();

    @ViewChild('triggerButton') private triggerButton?: ElementRef<HTMLButtonElement>;

    public IsOpen = false;
    public EligibleAgents: MJAIAgentEntityExtended[] = [];
    public UserDefaultAgentId: string | null = null;
    public IsSavingUserDefault = false;

    public get OverlayPositions(): ConnectedPosition[] {
        return this.Placement === 'above'
            ? ConversationAgentPickerComponent.abovePositions
            : ConversationAgentPickerComponent.belowPositions;
    }

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly notifications = inject(MJNotificationService);
    private readonly agentService = inject(ConversationAgentService, { optional: true });
    private _allowedAgentIDs: readonly string[] | null = null;
    private _activeAgentId: string | null = null;
    private _activeAgentName: string | null = null;
    /** Every top-level, active agent, before the allowed list narrows it. */
    private catalogAgents: MJAIAgentEntityExtended[] = [];

    public async ngOnInit(): Promise<void> {
        try {
            // AIEngineBase is the live, cached agent catalog. Ensure it's
            // loaded — most app shells warm it up at boot, but the picker
            // could mount before that completes.
            await AIEngineBase.Instance.Config(false);
            if (UserInfoEngine?.Instance) {
                await UserInfoEngine.Instance.Config(false, this.CurrentUser ?? undefined);
            }
            this.refreshUserDefaultAgentId();
            this.rebuildCatalog();
        } catch (err) {
            LogError(`ConversationAgentPicker.ngOnInit: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    public get CurrentPinnedAgent(): MJAIAgentEntityExtended | undefined {
        return this.currentPinnedAgent;
    }

    public get CanSetPinnedAsUserDefault(): boolean {
        const pinned = this.currentPinnedAgent;
        if (!pinned || pinned.InstantiationMode === 'Required') return false;
        return !this.IsUserDefaultAgent(pinned);
    }

    public get CanShowUserDefaultFooter(): boolean {
        return Boolean(this.CurrentUser && (this.CanSetPinnedAsUserDefault || this.UserDefaultAgentId));
    }

    public IsUserDefaultAgent(agent: MJAIAgentEntityExtended): boolean {
        return Boolean(this.UserDefaultAgentId && UUIDsEqual(agent.ID, this.UserDefaultAgentId));
    }

    private refreshUserDefaultAgentId(): void {
        if (!UserInfoEngine?.Instance || typeof UserInfoEngine.Instance.GetSetting !== 'function') {
            this.UserDefaultAgentId = null;
            return;
        }
        const raw =
            UserInfoEngine.Instance.GetSetting(DefaultAgentResolver.SETTING_NAME)?.trim() ||
            UserInfoEngine.Instance.GetSetting(DefaultAgentResolver.LEGACY_USER_SETTING_NAME)?.trim() ||
            '';
        this.UserDefaultAgentId = raw || null;
    }

    public async SetUserDefaultAgent(agentId: string | null): Promise<void> {
        if (this.IsSavingUserDefault || !this.CurrentUser) return;
        this.IsSavingUserDefault = true;
        this.cdr.markForCheck();
        try {
            const saved = await UserInfoEngine.Instance.SetSetting(
                DefaultAgentResolver.SETTING_NAME,
                agentId ?? '',
                this.CurrentUser
            );
            if (!saved) {
                this.notifications.CreateSimpleNotification(
                    'Failed to update your default agent for new chats.',
                    'error',
                    4500
                );
                return;
            }
            const legacy = UserInfoEngine.Instance.GetSetting(DefaultAgentResolver.LEGACY_USER_SETTING_NAME);
            if (legacy) {
                await UserInfoEngine.Instance.SetSetting(
                    DefaultAgentResolver.LEGACY_USER_SETTING_NAME,
                    '',
                    this.CurrentUser
                );
            }
            this.UserDefaultAgentId = agentId;
            this.agentService?.ClearConversationManagerCache();
            this.UserDefaultAgentChanged.emit(agentId);
            const label = agentId
                ? (this.EligibleAgents.find(a => UUIDsEqual(a.ID, agentId))?.Name ?? 'Selected agent')
                : 'Organization Default';
            this.notifications.CreateSimpleNotification(
                `Default agent for new chats set to ${label}.`,
                'success',
                3500
            );
            this.IsOpen = false;
        } catch (err) {
            LogError(`ConversationAgentPicker.SetUserDefaultAgent: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            this.IsSavingUserDefault = false;
            this.cdr.markForCheck();
        }
    }

    private rebuildCatalog(): void {
        this.catalogAgents = (AIEngineBase.Instance.ReadableAgents ?? [])
            .filter(a =>
                !a.ParentID &&
                a.Status === 'Active' &&
                a.InvocationMode !== 'Sub-Agent' &&
                a.InstantiationMode !== 'Required'
            )
            .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
        this.applyAllowedAgents();
    }

    /** Narrows the catalog to the allowed agents. */
    private applyAllowedAgents(): void {
        this.EligibleAgents = this.catalogAgents.filter(a => IsAgentAllowed(a.ID, this._allowedAgentIDs));
        this.cdr.markForCheck();
    }

    private isPersonalOwnedInstance(agent: MJAIAgentEntityExtended): boolean {
        const currentUserId = this.CurrentUser?.ID;
        return (
            Boolean(agent.BaseAgentID) &&
            (agent.InstantiationMode ?? 'None') === 'None' &&
            Boolean(currentUserId && agent.OwnerUserID && UUIDsEqual(agent.OwnerUserID, currentUserId))
        );
    }

    public get MyEligibleAgents(): MJAIAgentEntityExtended[] {
        return this.EligibleAgents.filter(a => this.isPersonalOwnedInstance(a));
    }

    public get CatalogEligibleAgents(): MJAIAgentEntityExtended[] {
        return this.EligibleAgents.filter(a => !this.isPersonalOwnedInstance(a));
    }

    private get currentPinnedAgent(): MJAIAgentEntityExtended | undefined {
        const id = this.Conversation?.DefaultAgentID;
        if (!id) return undefined;
        return this.findAgentById(id);
    }

    private get effectiveDisplayedAgent(): MJAIAgentEntityExtended | undefined {
        if (this._activeAgentId) {
            return this.findAgentById(this._activeAgentId);
        }
        return this.currentPinnedAgent;
    }

    private findAgentById(id: string): MJAIAgentEntityExtended | undefined {
        return this.EligibleAgents.find(a => UUIDsEqual(a.ID, id))
            ?? (AIEngineBase.Instance.ReadableAgents ?? []).find(a => UUIDsEqual(a.ID, id));
    }

    public get CurrentAgentLabel(): string {
        if (this._activeAgentId) {
            return this.effectiveDisplayedAgent?.Name ?? this._activeAgentName?.trim() ?? 'Agent';
        }
        if (!this.Conversation?.DefaultAgentID) return 'Auto';
        return this.currentPinnedAgent?.Name ?? 'Pinned agent';
    }

    public get CurrentAgentLogoUrl(): string | null {
        const url = this.effectiveDisplayedAgent?.LogoURL?.trim();
        return url ? url : null;
    }

    public get CurrentAgentIconClass(): string {
        const agent = this.effectiveDisplayedAgent;
        return agent ? this.IconClassFor(agent) : 'fa-solid fa-robot';
    }

    public BaseAgentNameFor(agent: MJAIAgentEntityExtended): string | null {
        if (!agent.BaseAgentID) return null;
        return AIEngineBase.Instance.GetAgentByID(agent.BaseAgentID)?.Name ?? null;
    }

    public get ButtonTitle(): string {
        if (this._activeAgentId) {
            return `Replying to ${this.CurrentAgentLabel}. Click to change.`;
        }
        return this.Conversation?.DefaultAgentID
            ? `This conversation routes to ${this.CurrentAgentLabel}. Click to change.`
            : 'No agent pinned — messages route via the standard rules. Click to pin an agent.';
    }

    public IconClassFor(agent: MJAIAgentEntityExtended): string {
        const raw = agent.IconClass?.trim();
        if (!raw) return 'fa-solid fa-robot';
        if (/\bfa-(solid|regular|brands|light|thin|duotone)\b|\bfa[srbltd]\b/.test(raw)) {
            return raw;
        }
        return `fa-solid ${raw}`;
    }

    public IsSelected(agent: MJAIAgentEntityExtended): boolean {
        if (this._activeAgentId) {
            return UUIDsEqual(agent.ID, this._activeAgentId);
        }
        return !!this.Conversation?.DefaultAgentID
            && UUIDsEqual(agent.ID, this.Conversation.DefaultAgentID);
    }

    public Toggle(event: MouseEvent): void {
        event.stopPropagation();
        if (this.Disabled || !this.Conversation) return;
        this.IsOpen = !this.IsOpen;
        if (this.IsOpen) {
            this.refreshUserDefaultAgentId();
            this.rebuildCatalog();
        }
        this.cdr.markForCheck();
    }

    public async PickAgent(agent: MJAIAgentEntityExtended | null): Promise<void> {
        this.IsOpen = false;
        const conv = this.Conversation;
        if (!conv) return;
        const newId = agent?.ID ?? null;
        const defaultUnchanged =
            (conv.DefaultAgentID == null && newId == null) ||
            (conv.DefaultAgentID != null && newId != null && UUIDsEqual(conv.DefaultAgentID, newId));
        if (defaultUnchanged) {
            if (this._activeAgentId && (!newId || !UUIDsEqual(this._activeAgentId, newId))) {
                this.AgentChanged.emit(newId);
            }
            this.cdr.markForCheck();
            return;
        }
        const prev = conv.DefaultAgentID;
        conv.DefaultAgentID = newId;
        try {
            const saved = await conv.Save();
            if (!saved) {
                conv.DefaultAgentID = prev;
                this.notifications.CreateSimpleNotification(
                    conv.LatestResult?.CompleteMessage ?? 'Failed to update conversation default agent.',
                    'error', 4500);
                return;
            }
            this.AgentChanged.emit(newId);
        } catch (err) {
            conv.DefaultAgentID = prev;
            LogError(`ConversationAgentPicker.PickAgent: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            this.cdr.markForCheck();
        }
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
}
