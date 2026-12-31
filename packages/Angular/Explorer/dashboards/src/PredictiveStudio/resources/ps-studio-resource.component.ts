import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ViewChild, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { CompositeKey, LogError } from '@memberjunction/core';
import { MJConversationEntity, MJMLAlgorithmEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { PSResourceBase } from './ps-resource-base';
import { PSPanelKey } from '../predictive-studio.types';
import { PSPipelinesComponent } from '../components/ps-pipelines.component';
import {
  STUDIO_SECTIONS,
  PSSection,
  SectionGroups,
  SectionsInGroup,
  SectionLabel,
  HasSection,
  RouteHomeNavigate,
} from '../predictive-studio.nav';
import type { VersionedEntityName } from '../components/versioned-list/lineage-reads';
import { PS_RECORD_PANELS } from '../record-panels/ps-protocol-panels';
import {
  BuildStudioAgentContext,
  ResolvePSRecord,
  BuildPSNotFoundError,
} from '../predictive-studio-agent-context';
import { validateStringParam } from '../../shared/agent-tool-validation';
import type { NavigationRequest } from '@memberjunction/ng-artifacts';

/** Predictive Studio application ID (from `metadata/applications/.predictive-studio-application.json`). */
const PREDICTIVE_STUDIO_APP_ID = '299C9272-8D38-40CA-85D4-0980F2C9FAD1';
const MODEL_DEV_AGENT_NAME = 'Model Development Agent';

/**
 * **Studio** — the analyst workbench door (one of Predictive Studio's three consolidated nav items,
 * alongside `Predictions` and `Models`). Hosts the section panels (`ps-home`, the Prediction Unit and Evaluation
 * Protocol lists, `ps-pipelines`, `ps-catalog`, `ps-experiments`, `ps-compare`) behind an internal left-nav grouped
 * by lifecycle (Overview · Define · Build · Run), so the outer app nav stays quiet while analysts get all the depth one click
 * in. The active section round-trips through the `section` query param (deep links + back/forward). A
 * single docked **Model Development Agent** copilot is shared by every section's "Ask the agent" CTA —
 * wired with the full conversation lifecycle (`isNewConversation` → `conversationCreated`) so the first
 * message actually creates + sends. Cross-door navigation (to a Models section) routes via the nav
 * service; see {@link RouteHomeNavigate}. A unit or protocol opens on its record form, where the Predictive Studio
 * record panels ({@link PSStudioResourceComponent.RecordPanels}) show its versions.
 */
@RegisterClass(BaseResourceComponent, 'PredictiveStudioStudioResource')
@Component({
  standalone: false,
  selector: 'mj-ps-studio-resource',
  template: `
    <mj-page-header-interior [Title]="ActiveLabel" [Subtitle]="ActiveSubtitle">
    </mj-page-header-interior>
    <mj-page-body-interior [Flex]="true" [Padding]="false">
      @if (isLoading) {
        <mj-loading text="Loading Studio…" size="medium"></mj-loading>
      } @else if (loadError) {
        <div class="ps-load-error" data-testid="ps-load-error" role="alert">
          <i class="fa-solid fa-triangle-exclamation"></i>
          <div class="ps-load-error-text">
            <strong>Couldn't load {{ sectionTitle }}</strong>
            <span class="ps-load-error-detail">{{ loadError }}</span>
          </div>
          <button mjButton variant="secondary" size="sm" (click)="retryLoad()"><i class="fa-solid fa-rotate-right"></i> Try again</button>
        </div>
      } @else {
        <div class="ps-studio-host" [class.nav-collapsed]="IsNavCollapsed" [class.chat-open]="ChatOpen" data-testid="ps-studio-shell">
          @if (IsNavCollapsed) {
            <div class="ps-nav-collapsed-strip" role="region" aria-label="Studio navigation (collapsed)">
              <button class="ps-nav-rail-collapse" type="button" (click)="ToggleNav()" aria-label="Expand studio navigation" title="Expand navigation">
                <i class="fa-solid fa-chevron-right"></i>
              </button>
              <div class="ps-nav-collapsed-strip-label"><i class="fa-solid fa-flask-vial"></i> Studio</div>
            </div>
          }

          <as-split direction="horizontal" class="studio-outer-splitter" unit="percent" [gutterSize]="IsNavCollapsed ? 0 : 6" (dragEnd)="OnNavSplitDragEnd($event.sizes)">
            @if (!IsNavCollapsed) {
              <as-split-area [size]="NavSizePct" [minSize]="10" [maxSize]="30">
                <aside class="ps-leftnav">
                  <div class="ps-leftnav-header">
                    <span class="ps-leftnav-title">Studio</span>
                    <button class="ps-leftnav-collapse-btn" type="button" (click)="ToggleNav()" title="Collapse navigation" aria-label="Collapse navigation">
                      <i class="fa-solid fa-chevron-left"></i>
                    </button>
                  </div>
                  @for (group of Groups; track group) {
                    @if (group) { <div class="ps-nav-group">{{ group }}</div> }
                    @for (item of ItemsForGroup(group); track item.key) {
                      <button class="ps-nav-item" [class.active]="ActiveSection === item.key"
                        [attr.data-testid]="'ps-nav-' + item.key" (click)="SelectSection(item.key)">
                        <i [class]="item.icon"></i> <span>{{ item.label }}</span>
                      </button>
                    }
                  }
                </aside>
              </as-split-area>
            }

            <as-split-area [size]="IsNavCollapsed ? 100 : (100 - NavSizePct)" [minSize]="60">
              <div class="ps-studio-workspace">
                <as-split direction="horizontal" class="studio-copilot-splitter" unit="percent" [gutterSize]="ChatOpen ? 6 : 0" (dragEnd)="OnCopilotSplitDragEnd($event.sizes)">
                  <as-split-area [size]="ChatOpen ? (CopilotExpanded ? 40 : MainSizePct) : 100" [minSize]="30">
                    <section class="ps-content" [class.fill]="ActiveSection === 'pipelines'" [attr.data-testid]="'ps-panel-' + ActiveSection">
                      @switch (ActiveSection) {
                        @case ('home') { <ps-home [engine]="engine" [provider]="ProviderToUse" [currentUser]="ProviderToUse.CurrentUser" (navigate)="MapNavigate($event)" (askAgent)="OnAskAgent($event)"></ps-home> }
                        @case ('units') { <mj-ps-versioned-list [Provider]="ProviderToUse" EntityName="MJ: ML Prediction Units" (OpenRecord)="OpenVersionedRecord('MJ: ML Prediction Units', $event)"></mj-ps-versioned-list> }
                        @case ('protocols') { <mj-ps-versioned-list [Provider]="ProviderToUse" EntityName="MJ: ML Evaluation Protocols" (OpenRecord)="OpenVersionedRecord('MJ: ML Evaluation Protocols', $event)"></mj-ps-versioned-list> }
                        @case ('pipelines') { <ps-pipelines #pipelinesComp [engine]="engine" [provider]="ProviderToUse" [CurrentUser]="ProviderToUse.CurrentUser" (AskAgent)="OnAskAgent($event)" (Navigate)="MapNavigate($event)"></ps-pipelines> }
                        @case ('catalog') { <ps-catalog [engine]="engine" (askAgent)="OnAskAgent($event)" (createPipeline)="OnCreatePipelineFromCatalog($event)"></ps-catalog> }
                        @case ('experiments') { <ps-experiments [engine]="engine" [provider]="ProviderToUse" [currentUser]="ProviderToUse.CurrentUser"></ps-experiments> }
                        @case ('compare') { <ps-compare [engine]="engine"></ps-compare> }
                      }
                    </section>
                  </as-split-area>

                  @if (ChatOpen) {
                    <as-split-area [size]="CopilotExpanded ? 60 : CopilotSizePct" [minSize]="20" [maxSize]="70">
                      <aside class="ps-copilot" [class.expanded]="CopilotExpanded" data-testid="ps-studio-copilot">
                        <div class="ps-copilot-head">
                          <div class="ps-copilot-title"><i class="fa-solid fa-robot"></i> Model Dev Agent</div>
                          <div class="ps-copilot-actions">
                            <button class="ps-copilot-btn" (click)="ToggleCopilotExpanded()" [title]="CopilotExpanded ? 'Collapse panel' : 'Expand panel'"><i class="fa-solid" [class.fa-up-right-and-down-left-from-center]="!CopilotExpanded" [class.fa-down-left-and-up-right-to-center]="CopilotExpanded"></i></button>
                            <button class="ps-copilot-close" (click)="CloseChat()" aria-label="Close agent chat"><i class="fa-solid fa-xmark"></i></button>
                          </div>
                        </div>
                        <div class="ps-copilot-body">
                          @if (CurrentUser) {
                            <mj-conversation-chat-area
                              [Provider]="Provider" [environmentId]="ChatEnvironmentId" [currentUser]="CurrentUser"
                              [conversation]="ChatConversation" [conversationId]="ChatConversationId" [isNewConversation]="ChatIsNewConversation"
                              [suppressNewConversationEmptyState]="true" [allowMentions]="false" [overlayMode]="false"
                              [showExportButton]="false" [showShareButton]="false" [showArtifactIndicator]="true"
                              [showAgentPicker]="false" [showAgentModePicker]="false"
                              [defaultAgentId]="ModelDevAgentId" [pendingMessage]="PendingPrompt"
                              [applicationScope]="'Application'" [applicationId]="ApplicationID" [appContext]="ChatAppContext"
                              (conversationCreated)="OnChatConversationCreated($event)"
                              (pendingMessageConsumed)="OnChatPendingMessageConsumed()"
                              (OpenEntityRecord)="OnChatOpenEntityRecord($event)"
                              (OpenApp)="OnChatOpenApp($event)"
                              (navigationRequest)="OnNavigationRequest($event)">
                            </mj-conversation-chat-area>
                          } @else { <div class="ps-copilot-empty"><mj-loading text="Connecting…" size="small"></mj-loading></div> }
                        </div>
                      </aside>
                    </as-split-area>
                  }
                </as-split>
              </div>
            </as-split-area>
          </as-split>
        </div>
      }
    </mj-page-body-interior>
  `,
  styles: [
    `
      :host { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .ps-studio-host { display: flex; flex: 1; min-height: 0; overflow: hidden; width: 100%; height: 100%; }
      .studio-outer-splitter { flex: 1; width: 100%; height: 100%; min-height: 0; min-width: 0; background: transparent; }
      .studio-outer-splitter .as-split-gutter { background: transparent; transition: background-color 0.15s ease; position: relative; }
      .studio-outer-splitter .as-split-gutter:hover { background-color: var(--mj-brand-primary, #6366f1); }
      .studio-outer-splitter .as-split-gutter::after { content: ''; position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 2px; height: 24px; border-radius: 1px; background: var(--mj-border-strong, #cbd5e1); }
      .studio-outer-splitter .as-split-gutter:hover::after { background: var(--mj-text-inverse); }

      .ps-nav-collapsed-strip { width: 44px; min-width: 44px; max-width: 44px; flex: none; background: var(--mj-bg-surface); border-right: 1px solid var(--mj-border-default); display: flex; flex-direction: column; align-items: center; padding: 10px 0; gap: 14px; z-index: 2; }
      .ps-nav-rail-collapse { background: var(--mj-bg-surface-card); border: 1px solid var(--mj-border-default); border-radius: 6px; color: var(--mj-text-secondary); cursor: pointer; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; font-size: 11px; transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease; }
      .ps-nav-rail-collapse:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-primary); border-color: var(--mj-border-strong); }
      .ps-nav-collapsed-strip-label { writing-mode: vertical-rl; transform: rotate(180deg); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; color: var(--mj-text-muted); display: flex; align-items: center; gap: 8px; text-transform: uppercase; }

      .ps-leftnav { width: 100%; height: 100%; border-right: 1px solid var(--mj-border-default); background: var(--mj-bg-surface-card); overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 2px; box-sizing: border-box; }
      .ps-leftnav-header { display: flex; align-items: center; justify-content: space-between; padding: 4px 6px 8px; border-bottom: 1px solid var(--mj-border-subtle); margin-bottom: 4px; }
      .ps-leftnav-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--mj-text-muted); }
      .ps-leftnav-collapse-btn { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 6px; border: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); color: var(--mj-text-muted); cursor: pointer; transition: all 0.15s ease; padding: 0; }
      .ps-leftnav-collapse-btn:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-primary); border-color: var(--mj-border-strong); }

      .ps-nav-group { font-size: var(--mj-text-xs); font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--mj-text-muted); padding: 10px 8px 4px; }
      .ps-nav-item { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; padding: 8px 10px; border: none; background: transparent; border-radius: var(--mj-radius-md); cursor: pointer; color: var(--mj-text-secondary); font-size: var(--mj-text-sm); font-weight: 500; transition: background .12s, color .12s; }
      .ps-nav-item i { width: 18px; text-align: center; color: var(--mj-text-muted); }
      .ps-nav-item:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-primary); }
      .ps-nav-item.active { background: color-mix(in srgb, var(--mj-brand-primary) 12%, transparent); color: var(--mj-brand-primary); font-weight: 600; }
      .ps-nav-item.active i { color: var(--mj-brand-primary); }

      .ps-studio-workspace { display: flex; flex: 1; width: 100%; height: 100%; min-height: 0; min-width: 0; overflow: hidden; }
      .studio-copilot-splitter { flex: 1; width: 100%; height: 100%; min-height: 0; min-width: 0; }
      .studio-copilot-splitter .as-split-gutter { background: transparent; transition: background-color 0.15s ease; position: relative; }
      .studio-copilot-splitter .as-split-gutter:hover { background-color: var(--mj-brand-primary, #6366f1); }
      .studio-copilot-splitter .as-split-gutter::after { content: ''; position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 2px; height: 24px; border-radius: 1px; background: var(--mj-border-strong, #cbd5e1); }
      .ps-content { width: 100%; height: 100%; flex: 1; min-width: 0; overflow-y: auto; padding: 8px 14px 24px; }
      /* Fill mode (pipelines): the section stops page-scrolling so the panel's inner
         columns (canvas / inspector) can each own their scrollbar. */
      .ps-content.fill { overflow: hidden; display: flex; flex-direction: column; padding-bottom: 14px; }
      .ps-content.fill > * { flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .ps-copilot { width: 100%; height: 100%; max-width: none; flex: 1; border-left: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); display: flex; flex-direction: column; min-height: 0; }
      .ps-copilot-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid var(--mj-border-default); }
      .ps-copilot-title { display: flex; align-items: center; gap: 8px; font-weight: 600; color: var(--mj-text-primary); }
      .ps-copilot-title i { color: var(--mj-brand-primary); }
      .ps-copilot-actions { display: flex; align-items: center; gap: 4px; }
      .ps-copilot-btn { background: transparent; border: none; cursor: pointer; padding: 6px 8px; border-radius: 6px; color: var(--mj-text-muted); }
      .ps-copilot-btn:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-secondary); }
      .ps-copilot-close { background: transparent; border: none; cursor: pointer; padding: 6px 8px; border-radius: 6px; color: var(--mj-text-muted); }
      .ps-copilot-close:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-secondary); }
      .ps-copilot-body { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
      .ps-copilot-body mj-conversation-chat-area { flex: 1; min-height: 0; display: block; }
      .ps-copilot-empty { display: flex; align-items: center; justify-content: center; flex: 1; }
      .ps-load-error { display: flex; align-items: center; gap: 14px; max-width: 620px; margin: 32px auto; padding: 18px 20px; border: 1px solid var(--mj-status-error-border); background: var(--mj-status-error-bg); border-radius: var(--mj-radius-lg); }
      .ps-load-error > i { font-size: 24px; color: var(--mj-status-error); }
      .ps-load-error-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
      .ps-load-error-text strong { color: var(--mj-text-primary); }
      .ps-load-error-detail { color: var(--mj-text-secondary); font-size: var(--mj-text-sm); word-break: break-word; }
      @media (max-width: 1100px) { .ps-studio-host.chat-open .ps-content, .ps-studio-host.chat-open .ps-leftnav { display: none; } .ps-copilot { width: 100%; max-width: none; border-left: none; } }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PSStudioResourceComponent extends PSResourceBase {
  protected readonly SectionKey = 'studio';
  protected readonly SectionLabel = 'Studio';
  protected readonly SectionIcon = 'fa-solid fa-flask-vial';

  /** The record-form panels this chunk registers; referencing them keeps their @RegisterClassEx registrations in the bundle. */
  public static readonly RecordPanels = PS_RECORD_PANELS;

  private readonly cdrLocal = inject(ChangeDetectorRef);

  /** The active workbench section (which panel renders). Round-trips through the `section` query param. */
  public ActiveSection: PSPanelKey = 'home';

  public readonly sections: readonly PSSection[] = STUDIO_SECTIONS;

  @ViewChild('pipelinesComp') PipelinesComponent?: PSPipelinesComponent;

  public OnCreatePipelineFromCatalog(algo: MJMLAlgorithmEntity): void {
    this.SelectSection('pipelines');
    setTimeout(() => {
      this.PipelinesComponent?.OpenWizard(algo.ID);
    }, 50);
  }

  // ── docked Model Dev Agent copilot ───────────────────────────────
  public ChatOpen = false;

  public PendingPrompt: string | null = null;

  private _modelDevAgentId: string | null = null;
  /** Conversation lifecycle (see {@link OnChatConversationCreated}) — without it the first send no-ops. */
  public ChatConversation: MJConversationEntity | null = null;

  public ChatConversationId: string | null = null;

  public ChatIsNewConversation = true;

  public IsNavCollapsed = false;

  public NavSizePct = 14;

  public MainSizePct = 68;

  public CopilotSizePct = 32;

  override ngOnInit(): void {
    super.ngOnInit();
    const initial = this.GetQueryParams()['section'] as PSPanelKey | undefined;
    if (initial && HasSection(this.sections, initial)) this.ActiveSection = initial;
    this.loadLayoutPrefs();
  }

  public ToggleNav(): void {
    this.IsNavCollapsed = !this.IsNavCollapsed;
    this.saveLayoutPrefs();
    this.cdrLocal.detectChanges();
  }

  public OnNavSplitDragEnd(sizes: readonly (number | '*')[]): void {
    if (Array.isArray(sizes) && sizes.length === 2 && typeof sizes[0] === 'number') {
      this.NavSizePct = Math.round(sizes[0]);
      this.saveLayoutPrefs();
    }
  }

  public OnCopilotSplitDragEnd(sizes: readonly (number | '*')[]): void {
    if (Array.isArray(sizes) && sizes.length === 2 && typeof sizes[0] === 'number' && typeof sizes[1] === 'number') {
      this.MainSizePct = Math.round(sizes[0]);
      this.CopilotSizePct = Math.round(sizes[1]);
      this.saveLayoutPrefs();
    }
  }

  private loadLayoutPrefs(): void {
    const saved = UserInfoEngine.Instance.GetSetting('mj.predictiveStudio.studio.layout');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (typeof parsed.navSizePct === 'number' && parsed.navSizePct >= 10 && parsed.navSizePct <= 35) {
          this.NavSizePct = parsed.navSizePct;
        }
        if (typeof parsed.isNavCollapsed === 'boolean') {
          this.IsNavCollapsed = parsed.isNavCollapsed;
        }
        if (typeof parsed.copilotSizePct === 'number' && parsed.copilotSizePct >= 20 && parsed.copilotSizePct <= 60) {
          this.CopilotSizePct = parsed.copilotSizePct;
          this.MainSizePct = 100 - this.CopilotSizePct;
        }
      } catch {}
    }
  }

  private saveLayoutPrefs(): void {
    const prefs = {
      navSizePct: this.NavSizePct,
      isNavCollapsed: this.IsNavCollapsed,
      copilotSizePct: this.CopilotSizePct,
      mainSizePct: this.MainSizePct,
    };
    UserInfoEngine.Instance.SetSettingDebounced('mj.predictiveStudio.studio.layout', JSON.stringify(prefs));
  }

  /** React to deep-link / back-forward `section` changes after the initial mount. */
  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const next = params['section'] as PSPanelKey | undefined;
    if (next && next !== this.ActiveSection && HasSection(this.sections, next)) {
      this.ActiveSection = next;
      this.cdrLocal.detectChanges();
    }
  }

  /** Deep agent context for the Studio door (build/run workbench counts + active section). */
  protected override extraAgentContext(): Record<string, unknown> {
    return BuildStudioAgentContext({
      ActiveSection: this.ActiveSection,
      ActiveSectionLabel: this.ActiveLabel,
      SectionLabels: this.sections.map((s) => s.label),
      PublishedModelCount: this.engine.PublishedModels.length,
      RunningSessionCount: this.engine.RunningSessions.length,
      PipelineCount: this.engine.Pipelines.length,
      AlgorithmCount: this.engine.Algorithms.length,
      ExperimentCount: this.engine.Experiments.length,
      TrainingRunCount: this.engine.TrainingRuns.length,
      ChatOpen: this.ChatOpen,
    });
  }

  /**
   * 🔒 Read/navigate-only agent tools for the Studio door: switch the active section, or open the docked
   * Model Dev Agent co-pilot. NO build/train/publish tool is exposed — model creation runs through the
   * co-pilot conversation (the approve-gated builder), never a fire-and-forget agent tool.
   */
  protected override registerAgentTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchStudioSection',
        Description:
          'Switch the Studio workbench to a section. Pass the section key or label (see SectionLabels): Overview, Prediction Units, Evaluation Protocols, Training Pipelines, Algorithm Catalog, Experiments, or Compare Runs.',
        ParameterSchema: { type: 'object', properties: { section: { type: 'string', description: 'The section key or label to switch to' } } },
        Handler: async (params: Record<string, unknown>) => {
          const check = validateStringParam(params['section'], 'section');
          if (!check.ok) return check.result;
          const candidates = this.sections.map((s) => ({ ID: s.key, Name: s.label }));
          const match = ResolvePSRecord(check.value, candidates);
          if (!match) return { Success: false, ErrorMessage: BuildPSNotFoundError(check.value, candidates, 'section') };
          this.SelectSection(match.ID as PSPanelKey);
          return { Success: true, Data: { activeSection: match.Name } };
        },
      },
      {
        Name: 'OpenModelDevAgentCopilot',
        Description:
          'Open the docked Model Development Agent co-pilot in the Studio (does not send a message — the user drives the conversation). Use when the user wants to design/build a new prediction.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.OpenCopilot();
          return { Success: true, Data: { chatOpen: true } };
        },
      },
    ]);
  }

  // ── left-nav ─────────────────────────────────────────────────────
  public get Groups(): string[] { return SectionGroups(this.sections); }

  public ItemsForGroup(group: string): PSSection[] { return SectionsInGroup(this.sections, group); }

  public get ActiveLabel(): string { return SectionLabel(this.sections, this.ActiveSection); }

  /** Section-specific subtitle for the interior header (so every section doesn't repeat one generic line). */
  public get ActiveSubtitle(): string {
    const map: Record<string, string> = {
      home: 'Start a new prediction from your data, a template, or the agent.',
      units: 'What each prediction is about: the target, when it is decided, and what it is decided on.',
      protocols: 'How each prediction is measured: the holdout, the scores, and the promotion rule.',
      pipelines: 'Assemble features and train from the algorithm catalog.',
      catalog: 'Browse algorithms with a fit guide for your use case.',
      experiments: 'Review earlier model experiment sessions.',
      compare: 'Compare runs on the honest holdout score.',
    };
    return map[this.ActiveSection] || '';
  }

  public SelectSection(key: PSPanelKey): void {
    if (this.ActiveSection === key) return;
    this.ActiveSection = key;
    this.UpdateQueryParams({ section: key });
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /** Open the latest version row of a unit or protocol lineage on its record form. */
  public OpenVersionedRecord(entityName: VersionedEntityName, id: string): void {
    this.navigationService.OpenEntityRecord(entityName, CompositeKey.FromID(id)); // first-pk-ok: VersionedEntityName is two MJ core entities ('MJ: ML Prediction Units', 'MJ: ML Evaluation Protocols'), both keyed by ID
  }

  /** The Overview panel's in-app navigation: switch section in-place, or cross to the Models door. */
  public MapNavigate(key: PSPanelKey): void {
    const target = RouteHomeNavigate(key);
    if (target.Kind === 'section') {
      this.SelectSection(target.Key);
    } else if (target.Kind === 'app') {
      void this.navigationService.SwitchToApp(PREDICTIVE_STUDIO_APP_ID, target.NavLabel, { section: target.Section });
    }
  }

  // ── copilot ──────────────────────────────────────────────────────
  public get ModelDevAgentId(): string | null { return this._modelDevAgentId; }

  public get ChatAppContext(): Record<string, unknown> {
    return { app: 'Predictive Studio', section: this.ActiveSection, publishedModels: this.engine.Models.filter((m) => m.Status === 'Published').length };
  }

  public OnAskAgent(starterPrompt: string): void {
    this.PendingPrompt = starterPrompt;
    this.ChatOpen = true;
    void this.ensureModelDevAgentResolved();
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /** Open the docked co-pilot (clean chat) — used by the read-only `OpenModelDevAgentCopilot` agent tool. */
  public OpenCopilot(): void {
    this.PendingPrompt = null;
    this.ChatOpen = true;
    void this.ensureModelDevAgentResolved();
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  public CloseChat(): void {
    this.ChatOpen = false;
    this.PendingPrompt = null;
    this.CopilotExpanded = false;
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  public CopilotExpanded = false;

  public ToggleCopilotExpanded(): void {
    this.CopilotExpanded = !this.CopilotExpanded;
    this.cdrLocal.detectChanges();
  }

  public OnNavigationRequest(req: NavigationRequest): void {
    if (req.navItemName === 'Models' || req.queryParams?.['modelId']) {
      void this.navigationService.SwitchToApp(PREDICTIVE_STUDIO_APP_ID, 'Models', req.queryParams);
    } else if (req.appName) {
      void this.navigationService.SwitchToApp(req.appName, req.navItemName, req.queryParams);
    }
  }

  public OnChatOpenEntityRecord(event: { entityName: string; compositeKey: CompositeKey }): void {
    this.navigationService.OpenEntityRecord(event.entityName, event.compositeKey, { Provider: this.ProviderToUse });
  }

  public OnChatOpenApp(event: { AppNameOrID: string; NavItemName?: string; QueryParams?: Record<string, string> }): void {
    void this.navigationService.OpenAppFromChat(event);
  }

  /** Chat-area created its backing conversation on the first send — capture it + leave new-mode so the thread renders. */
  public OnChatConversationCreated(event: { conversation: MJConversationEntity; pendingMessage?: string }): void {
    this.PendingPrompt = event.pendingMessage || null;
    this.ChatConversation = event.conversation;
    this.ChatConversationId = event.conversation.ID;
    this.ChatIsNewConversation = false;
    this.cdrLocal.detectChanges();
  }

  /** Chat-area delivered the seeded prompt — clear the buffer so a re-render doesn't resend it. */
  public OnChatPendingMessageConsumed(): void {
    this.PendingPrompt = null;
    this.cdrLocal.detectChanges();
  }

  private async ensureModelDevAgentResolved(): Promise<void> {
    if (this._modelDevAgentId) return;
    try {
      await AIEngineBase.Instance.Config(false, this.ProviderToUse.CurrentUser || undefined, this.ProviderToUse);
      this._modelDevAgentId =
        AIEngineBase.Instance.Agents?.find((a) => a.Name?.trim().toLowerCase() === MODEL_DEV_AGENT_NAME.toLowerCase())?.ID || null;
      if (!this._modelDevAgentId) LogError(`PSStudioResource: '${MODEL_DEV_AGENT_NAME}' not found — chat uses default-agent routing.`);
      this.cdrLocal.detectChanges();
    } catch (err) {
      LogError(`PSStudioResource.ensureModelDevAgentResolved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Tree-shaking prevention — called from the subpath module so the @RegisterClass survives bundling. */
export function LoadPSStudioResource(): void {
  // intentionally empty
}
