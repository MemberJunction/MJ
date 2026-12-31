import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject } from '@angular/core';
import { IndexByUUID, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, LogError, RunView } from '@memberjunction/core';
import { MJConversationEntity, MJMLModelEntity, MJListEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { PredictiveStudioEngine } from '../engine/predictive-studio.engine';
import { TrustVerdicts, AtRiskRules, ImportanceDisplay, JsonParse, type AtRiskRow, type OutcomeTitleText, type SemanticsCheckBinding, type TracedNumber, type TrustEvidence } from '@memberjunction/predictive-studio-core';
import type { PredictionGridRowsLoadedEvent } from '../components/ps-predictions-grid.component';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { PSResourceBase } from './ps-resource-base';
import { BusinessPredictions, type BusinessPredictionCard } from '../business-predictions.view-models';
import { BuildPredictionsAgentContext, ResolvePSRecord, BuildPSNotFoundError } from '../predictive-studio-agent-context';
import { validateStringParam } from '../../shared/agent-tool-validation';
import { BuildRecordIdFilter } from '../../shared/record-id-filter';
import { CreateListsClient } from '../../shared/lists-client';
import { BuildImprovePrompt, PS_CAPABILITY_CARDS, type PSCapabilityCard } from '../predictive-studio-copilot.view-models';

const PREDICTIVE_STUDIO_APP_ID = '299C9272-8D38-40CA-85D4-0980F2C9FAD1';
const MODEL_DEV_AGENT_NAME = 'Model Development Agent';

/** One trained-but-not-yet-published model surfaced on the Predictions landing page. */
interface TrainedNotPublishedCard {
  readonly ModelID: string;
  readonly Title: string;
  readonly Status: MJMLModelEntity['Status'];
  readonly TrustTitle: OutcomeTitleText;
  readonly Headline: string;
  readonly Reason: string;
  readonly RegistryUrl: string;
}

/**
 * **Predictions** — the business-user home for Predictive Studio (`option-b-refined` mockup). Reframes
 * published ML models as plain-language "predictions" in a catalog, each with a trust badge; opening one
 * goes to a workspace whose trust verdict GATES the actions (a prediction the gate did not ship, or one never
 * evaluated under an Evaluation Protocol, can't be acted on). "+ New prediction" opens the Model Development Agent (the deterministic builder) as a docked
 * co-pilot. Zero ML jargon — the analyst surfaces stay under the other nav items as "Advanced".
 */
@RegisterClass(BaseResourceComponent, 'PredictiveStudioPredictionsResource')
@Component({
  standalone: false,
  selector: 'mj-ps-predictions-resource',
  template: `
    <mj-page-header-interior
      [Title]="View === 'workspace' ? (Selected?.title || 'Prediction') : 'Predictions'"
      [Subtitle]="View === 'workspace' ? 'Who to focus on, how much to trust it, and what to do next' : 'Ready-to-use predictions for your records'">
      <div actions>
        @if (View === 'catalog') {
          <button mjButton variant="primary" size="sm" data-testid="ps-new-prediction" (click)="NewPrediction()">
            <i class="fa-solid fa-plus"></i> New prediction
          </button>
        }
      </div>
    </mj-page-header-interior>
    <mj-page-body-interior [Flex]="true" [Padding]="false">
      @if (isLoading) {
        <mj-loading text="Loading your predictions…" size="medium"></mj-loading>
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
        <div class="ps-biz-host" [class.chat-open]="ChatOpen">
          <as-split direction="horizontal" class="biz-copilot-splitter" unit="percent" [gutterSize]="ChatOpen ? 6 : 0" (dragEnd)="OnCopilotSplitDragEnd($event.sizes)">
            <as-split-area [size]="ChatOpen ? MainSizePct : 100" [minSize]="30">
              <div class="ps-biz-main">
                <!-- ───────── CATALOG ───────── -->
                @if (View === 'catalog') {
                  @if (Cards.length === 0 && TrainedNotPublishedCards.length === 0) {
                    <div class="ps-biz-intro" data-testid="ps-predictions-empty">
                      <div class="ps-biz-intro-head">
                        <i class="fa-solid fa-wand-magic-sparkles"></i>
                        <h2>Predict what's next for your data</h2>
                        <p>Predictive Studio turns your records into plain-language predictions — describe what you want to know, and the agent builds and trains a model with you. Here's what you can do:</p>
                      </div>
                      <div class="ps-cap-grid">
                        @for (cap of CapabilityCards; track cap.title) {
                          <div class="ps-cap-card">
                            <i [class]="cap.icon"></i>
                            <div class="ps-cap-title">{{ cap.title }}</div>
                            <div class="ps-cap-blurb">{{ cap.blurb }}</div>
                          </div>
                        }
                      </div>
                      <button mjButton variant="primary" size="md" data-testid="ps-intro-build" (click)="NewPrediction()"><i class="fa-solid fa-plus"></i> Build your first prediction</button>
                    </div>
                  } @else {
                    @if (Cards.length > 0) {
                      <div class="ps-biz-grid" data-testid="ps-predictions-grid">
                        @for (c of Cards; track c.modelId) {
                          <div class="ps-biz-card" [class.blocked]="!c.canOpen" data-testid="ps-prediction-card">
                            <div class="ps-biz-card-top">
                              <span class="ps-trust-badge" [class]="'ps-trust-badge ' + BadgeClass(c)" data-testid="ps-trust-badge">
                                <i class="fa-solid fa-shield-halved"></i> {{ Title(c) }}
                              </span>
                            </div>
                            <h3 class="ps-biz-card-title">{{ c.title }}</h3>
                            <p class="ps-biz-card-line">{{ c.canOpen ? c.trust.Headline : c.blockedReason }}</p>
                            <div class="ps-biz-card-foot">
                              @if (c.canOpen) {
                                <button mjButton variant="secondary" size="sm" data-testid="ps-open-prediction" (click)="Open(c)">Open <i class="fa-solid fa-arrow-right"></i></button>
                              } @else {
                                <button mjButton variant="secondary" size="sm" data-testid="ps-improve-prediction" (click)="ImprovePrediction(c)"><i class="fa-solid fa-wand-magic-sparkles"></i> Improve this</button>
                              }
                            </div>
                          </div>
                        }
                      </div>
                    }
                    @if (TrainedNotPublishedCards.length > 0) {
                      <section class="ps-biz-trained" data-testid="ps-trained-not-published">
                        <div class="ps-biz-trained-head">
                          <h3>Built, not yet published</h3>
                          <p class="ps-biz-trained-sub">These models finished training. Review their evidence and click Publish in the Model Registry to make them live predictions.</p>
                        </div>
                        <div class="ps-biz-grid">
                          @for (t of TrainedNotPublishedCards; track t.ModelID) {
                            <div class="ps-biz-card" data-testid="ps-trained-card">
                              <div class="ps-biz-card-top">
                                <span class="ps-trust-badge trust-unmeasured"><i class="fa-solid fa-cube"></i> Built, not yet published</span>
                                <span class="ps-trained-verdict">{{ t.TrustTitle }}</span>
                              </div>
                              <h3 class="ps-biz-card-title">{{ t.Title }}</h3>
                              <p class="ps-biz-card-line">{{ t.Headline }} {{ t.Reason }}</p>
                              <div class="ps-biz-card-foot">
                                <a class="ps-registry-link" data-testid="ps-open-in-registry" [href]="t.RegistryUrl" (click)="OpenInRegistry($event, t.ModelID)">
                                  Open in Models → Model Registry <i class="fa-solid fa-arrow-right"></i>
                                </a>
                              </div>
                            </div>
                          }
                        </div>
                      </section>
                    }
                  }
                }

                <!-- ───────── WORKSPACE (trust gate) ───────── -->
                @if (View === 'workspace' && Selected) {
                  <nav class="ps-biz-crumb">
                    <a (click)="BackToCatalog()" data-testid="ps-crumb-home">Predictions</a>
                    <i class="fa-solid fa-chevron-right"></i> <span>{{ Selected.title }}</span>
                  </nav>

                  <div class="ps-trust-banner" [class]="'ps-trust-banner ' + BadgeClass(Selected)" data-testid="ps-trust-banner">
                    <i class="fa-solid ps-trust-icon" [class.fa-circle-check]="Selected.canOpen" [class.fa-circle-xmark]="!Selected.canOpen"></i>
                    <div class="ps-trust-text">
                      <div class="ps-trust-grade">{{ Title(Selected) }}</div>
                      <div class="ps-trust-line">{{ Selected.trust.Headline }}</div>
                      <div class="ps-trust-explain muted">{{ Selected.trust.Reason }}</div>
                      <div class="ps-trust-evidence muted">{{ Evidence(Selected) }}</div>
                    </div>
                  </div>

                  <div class="ps-biz-workspace-body" data-testid="ps-workspace-body">
                    @if (Selected.canOpen) {
                      @if (Drivers.length > 0) {
                        <div class="ps-drivers" data-testid="ps-drivers">
                          <i class="fa-solid fa-lightbulb"></i> <strong>Weighted most by this model:</strong>
                          @for (d of Drivers; track d) { <span class="ps-driver-chip">{{ d }}</span> }
                        </div>
                      }
                      <!-- The grid reads the latest values of the model's scoring binding (MJ: Latest Feature Values); its rows feed the counts, export and list. -->
                      <ps-predictions-grid
                        data-testid="ps-atrisk-list"
                        #atriskList
                        Surface="at-risk-list"
                        [Provider]="Provider"
                        [ModelId]="Selected.modelId"
                        [RunId]="null"
                        [Title]="Selected.title"
                        [EntityName]="SelectedTargetEntityName"
                        [ProblemType]="SelectedProblemType"
                        Height="580px"
                        (RowsLoaded)="OnAtRiskRowsLoaded($event)"
                        (RowsLoadFailed)="OnAtRiskRowsLoadFailed($event)">
                      </ps-predictions-grid>
                    }
                    <div class="ps-action-bar" [class.locked]="!Selected.canOpen" data-testid="ps-action-bar">
                      @if (Selected.canOpen) {
                        <button mjButton variant="primary" size="sm" data-testid="ps-act-review" (click)="ScrollToList()"><i class="fa-solid fa-list-check"></i> Review the call list</button>
                        <a class="ps-action-link" data-testid="ps-act-operate" [href]="ProductionUrl" (click)="OpenProductionOperate($event)"><i class="fa-solid fa-rocket"></i> Set up scoring in Models in Production → Operate</a>
                        <button mjButton variant="secondary" size="sm" data-testid="ps-act-list" [disabled]="CreatingList || AtRiskRows.length === 0 || !AtRiskListRanked" [title]="AtRiskListRanked ? '' : NoRankingReason" (click)="SendToList()"><i class="fa-solid" [class.fa-paper-plane]="!CreatingList" [class.fa-spinner]="CreatingList" [class.fa-spin]="CreatingList"></i> Send to a list</button>
                        <button mjButton variant="secondary" size="sm" data-testid="ps-act-export" [disabled]="AtRiskRows.length === 0" (click)="ExportList()"><i class="fa-solid fa-file-export"></i> Share / export</button>
                      } @else {
                        <div class="ps-action-locked"><i class="fa-solid fa-lock"></i> {{ Selected.trust.Reason }}</div>
                      }
                    </div>
                    @if (Selected.canOpen && !AtRiskListRanked) { <div class="ps-list-result muted" data-testid="ps-act-list-reason">{{ NoRankingReason }}</div> }
                    @if (Selected.canOpen && AtRiskCapped) { <div class="ps-list-result muted" data-testid="ps-atrisk-capped">The latest run has more than {{ MaxRunDetailRowsLabel }} predictions; this list shows the first {{ MaxRunDetailRowsLabel }}.</div> }
                    @if (ListResult) { <div class="ps-list-result muted" data-testid="ps-list-result">{{ ListResult }}</div> }
                  </div>
                }
              </div>
            </as-split-area>

            @if (ChatOpen) {
              <as-split-area [size]="CopilotSizePct" [minSize]="20" [maxSize]="65">
                <aside class="ps-biz-copilot" data-testid="ps-predictions-copilot">
                  <div class="ps-biz-copilot-head">
                    <div class="ps-biz-copilot-title"><i class="fa-solid fa-robot"></i> New prediction</div>
                    <button class="ps-biz-copilot-close" (click)="CloseChat()" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
                  </div>
                  <div class="ps-biz-copilot-body">
                    @if (CurrentUser) {
                      <mj-conversation-chat-area
                        [Provider]="Provider" [environmentId]="ChatEnvironmentId" [currentUser]="CurrentUser"
                        [conversation]="ChatConversation" [conversationId]="ChatConversationId" [isNewConversation]="ChatIsNewConversation"
                        [suppressNewConversationEmptyState]="true" [allowMentions]="false" [overlayMode]="true"
                        [showExportButton]="false" [showShareButton]="false" [showArtifactIndicator]="false"
                        [showAgentPicker]="false" [showAgentModePicker]="false"
                        [defaultAgentId]="ModelDevAgentId" [pendingMessage]="PendingPrompt"
                        [applicationScope]="'Application'" [applicationId]="ApplicationID" [appContext]="ChatAppContext"
                        (conversationCreated)="OnChatConversationCreated($event)"
                        (pendingMessageConsumed)="OnChatPendingMessageConsumed()"
                        (OpenEntityRecord)="OnChatOpenEntityRecord($event)"
                        (OpenApp)="OnChatOpenApp($event)">
                      </mj-conversation-chat-area>
                    } @else { <div class="ps-biz-copilot-empty"><mj-loading text="Connecting…" size="small"></mj-loading></div> }
                  </div>
                </aside>
              </as-split-area>
            }
          </as-split>
        </div>
      }
    </mj-page-body-interior>
  `,
  styles: [
    `
      :host { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .ps-biz-host { display: flex; flex: 1; min-height: 0; overflow: hidden; }
      .biz-copilot-splitter { flex: 1; width: 100%; height: 100%; min-height: 0; min-width: 0; }
      .biz-copilot-splitter .as-split-gutter { background: transparent; transition: background-color 0.15s ease; position: relative; }
      .biz-copilot-splitter .as-split-gutter:hover { background-color: var(--mj-brand-primary, #6366f1); }
      .biz-copilot-splitter .as-split-gutter::after { content: ''; position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 2px; height: 24px; border-radius: 1px; background: var(--mj-border-strong, #cbd5e1); }
      .ps-biz-main { width: 100%; height: 100%; flex: 1; min-width: 0; overflow-y: auto; padding: 16px 18px 28px; }
      .ps-biz-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; }
      .ps-biz-card { background: var(--mj-bg-surface); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-md); padding: 18px; display: flex; flex-direction: column; gap: 10px; transition: border-color .12s, background .12s; }
      .ps-biz-card:hover { border-color: var(--mj-brand-primary); background: color-mix(in srgb, var(--mj-brand-primary) 4%, var(--mj-bg-surface)); }
      .ps-biz-card.blocked { opacity: .85; background: var(--mj-bg-surface-card); }
      .ps-biz-card-title { font-size: var(--mj-text-lg); font-weight: 600; color: var(--mj-text-primary); margin: 0; }
      .ps-biz-card-line { color: var(--mj-text-secondary); font-size: var(--mj-text-sm); margin: 0; flex: 1; }
      .ps-biz-card-foot { display: flex; justify-content: flex-end; }
      .ps-biz-trained { margin-top: 24px; display: flex; flex-direction: column; gap: 12px; }
      .ps-biz-trained-head h3 { margin: 0; font-size: var(--mj-text-base); font-weight: 600; color: var(--mj-text-primary); }
      .ps-biz-trained-sub { margin: 4px 0 0; font-size: var(--mj-text-sm); color: var(--mj-text-secondary); }
      .ps-trained-verdict { display: block; margin-top: 6px; font-size: var(--mj-text-xs); font-weight: 600; color: var(--mj-text-secondary); }
      .ps-registry-link, .ps-action-link { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: var(--mj-radius-md); border: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); color: var(--mj-text-link); font-size: var(--mj-text-sm); font-weight: 500; text-decoration: none; cursor: pointer; }
      .ps-registry-link:hover, .ps-action-link:hover { border-color: var(--mj-brand-primary); background: var(--mj-bg-surface-hover); }
      .ps-trust-badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: var(--mj-radius-full); font-size: var(--mj-text-xs); font-weight: 600; }
      .trust-ships { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); border-color: var(--mj-status-success-border); }
      .trust-none { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); border-color: var(--mj-status-error-border); }
      .trust-unmeasured { background: var(--mj-status-warning-bg); color: var(--mj-status-warning-text); border-color: var(--mj-status-warning-border); }
      .ps-biz-intro { max-width: 820px; margin: 32px auto; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 20px; }
      .ps-biz-intro-head i { font-size: 40px; color: var(--mj-brand-primary); }
      .ps-biz-intro-head h2 { margin: 12px 0 6px; color: var(--mj-text-primary); font-size: var(--mj-text-xl); }
      .ps-biz-intro-head p { margin: 0 auto; max-width: 620px; color: var(--mj-text-secondary); font-size: var(--mj-text-sm); }
      .ps-cap-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; width: 100%; }
      .ps-cap-card { background: var(--mj-bg-surface); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-md); padding: 18px 16px; text-align: left; display: flex; flex-direction: column; gap: 6px; }
      .ps-cap-card i { font-size: 20px; color: var(--mj-brand-primary); }
      .ps-cap-title { font-weight: 600; color: var(--mj-text-primary); font-size: var(--mj-text-sm); }
      .ps-cap-blurb { color: var(--mj-text-secondary); font-size: var(--mj-text-xs); line-height: 1.45; }
      .ps-biz-crumb { display: flex; align-items: center; gap: 8px; font-size: var(--mj-text-sm); color: var(--mj-text-muted); margin-bottom: 14px; }
      .ps-biz-crumb a { color: var(--mj-text-link); cursor: pointer; }
      .ps-biz-crumb a:hover { text-decoration: underline; }
      .ps-biz-crumb i { font-size: 10px; }
      .ps-trust-banner { display: flex; gap: 16px; align-items: center; padding: 18px 20px; border-radius: var(--mj-radius-md); border: 1px solid; margin-bottom: 18px; }
      .ps-trust-icon { font-size: 22px; color: var(--mj-text-secondary); }
      .ps-trust-grade { font-weight: 700; font-size: var(--mj-text-lg); color: var(--mj-text-primary); }
      .ps-trust-line { font-weight: 600; color: var(--mj-text-primary); margin-top: 2px; }
      .ps-trust-explain, .ps-trust-evidence { font-size: var(--mj-text-sm); margin-top: 4px; }
      .ps-action-bar { display: flex; gap: 10px; flex-wrap: wrap; padding: 14px 16px; border-radius: var(--mj-radius-md); background: var(--mj-bg-surface-card); border: 1px solid var(--mj-border-default); }
      .ps-action-bar.locked { background: var(--mj-status-error-bg); border-color: var(--mj-status-error-border); }
      .ps-action-locked { display: flex; align-items: center; gap: 8px; color: var(--mj-status-error-text); font-weight: 600; font-size: var(--mj-text-sm); }
      .ps-drivers { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 0 0 16px; color: var(--mj-text-secondary); font-size: var(--mj-text-sm); }
      .ps-drivers i { color: var(--mj-status-warning); }
      .ps-driver-chip { background: var(--mj-bg-surface-card); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-full); padding: 2px 10px; font-weight: 600; color: var(--mj-text-primary); }
      .ps-atrisk { border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-md); overflow: hidden; margin-bottom: 16px; background: var(--mj-bg-surface); }
      .ps-atrisk-head { display: grid; grid-template-columns: 1fr 140px 52px; gap: 12px; padding: 8px 14px; background: var(--mj-bg-surface-card); border-bottom: 1px solid var(--mj-border-default); font-size: var(--mj-text-xs); font-weight: 600; color: var(--mj-text-muted); text-transform: uppercase; letter-spacing: .03em; }
      .ps-atrisk-rcol { grid-column: 2 / span 2; text-align: right; }
      .ps-atrisk-row { display: grid; grid-template-columns: 1fr 140px 52px; gap: 12px; align-items: center; padding: 9px 14px; border-bottom: 1px solid var(--mj-border-subtle); }
      .ps-atrisk-row:last-child { border-bottom: none; }
      .ps-atrisk-row:hover { background: var(--mj-bg-surface-hover); }
      .ps-atrisk-idcell { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .ps-atrisk-id { font-size: var(--mj-text-xs); color: var(--mj-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ps-atrisk-why { display: flex; gap: 6px; flex-wrap: wrap; }
      .ps-why-chip { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; font-weight: 600; padding: 1px 7px; border-radius: var(--mj-radius-full); max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ps-why-chip i { font-size: 8px; }
      .ps-why-chip.up { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
      .ps-why-chip.down { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); }
      .ps-atrisk-bar { height: 8px; border-radius: var(--mj-radius-full); background: var(--mj-bg-surface-sunken); overflow: hidden; }
      .ps-atrisk-fill { display: block; height: 100%; border-radius: var(--mj-radius-full); }
      .ps-atrisk-pct { text-align: right; font-weight: 700; font-size: var(--mj-text-sm); font-variant-numeric: tabular-nums; }
      .ps-atrisk-fill.risk-high { background: var(--mj-status-error); }
      .ps-atrisk-fill.risk-medium { background: var(--mj-status-warning); }
      .ps-atrisk-fill.risk-low { background: var(--mj-status-success); }
      .ps-atrisk-pct.risk-high { color: var(--mj-status-error-text); }
      .ps-atrisk-pct.risk-medium { color: var(--mj-status-warning-text); }
      .ps-atrisk-pct.risk-low { color: var(--mj-status-success-text); }
      .ps-atrisk-foot { padding: 8px 14px; font-size: var(--mj-text-xs); }
      .ps-atrisk-empty { padding: 24px; text-align: center; border: 1px dashed var(--mj-border-default); border-radius: var(--mj-radius-md); margin-bottom: 16px; }
      .ps-atrisk-error { display: flex; align-items: center; gap: 10px; padding: 16px 18px; border: 1px solid var(--mj-status-error-border); background: var(--mj-status-error-bg); border-radius: var(--mj-radius-md); margin-bottom: 16px; color: var(--mj-status-error-text); font-size: var(--mj-text-sm); }
      .ps-atrisk-error i { color: var(--mj-status-error); }
      .ps-atrisk-error .ps-atrisk-error-msg { flex: 1; min-width: 0; word-break: break-word; }
      .mono { font-family: var(--mj-font-family-mono); }
      /* Kept local (not in the shared stylesheet) deliberately: shared styles are injected by the
         ViewEncapsulation.None PANEL components, and this banner renders precisely when panels DON'T. */
      .ps-load-error { display: flex; align-items: center; gap: 14px; max-width: 620px; margin: 32px auto; padding: 18px 20px; border: 1px solid var(--mj-status-error-border); background: var(--mj-status-error-bg); border-radius: var(--mj-radius-lg); }
      .ps-load-error > i { font-size: 24px; color: var(--mj-status-error); }
      .ps-load-error-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
      .ps-load-error-text strong { color: var(--mj-text-primary); }
      .ps-load-error-detail { color: var(--mj-text-secondary); font-size: var(--mj-text-sm); word-break: break-word; }
      .ps-biz-copilot { width: 100%; height: 100%; max-width: none; flex: 1; border-left: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); display: flex; flex-direction: column; min-height: 0; }
      .ps-biz-copilot-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid var(--mj-border-default); }
      .ps-biz-copilot-title { display: flex; align-items: center; gap: 8px; font-weight: 600; color: var(--mj-text-primary); }
      .ps-biz-copilot-title i { color: var(--mj-brand-primary); }
      .ps-biz-copilot-close { background: transparent; border: none; cursor: pointer; padding: 6px 8px; border-radius: 6px; color: var(--mj-text-muted); }
      .ps-biz-copilot-close:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-secondary); }
      .ps-biz-copilot-body { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
      .ps-biz-copilot-body mj-conversation-chat-area { flex: 1; min-height: 0; display: block; }
      .ps-biz-copilot-empty { display: flex; align-items: center; justify-content: center; flex: 1; }
      @media (max-width: 1100px) { .ps-biz-host.chat-open .ps-biz-main { display: none; } .ps-biz-copilot { width: 100%; max-width: none; border-left: none; } }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PSPredictionsResourceComponent extends PSResourceBase {
  protected readonly SectionKey = 'predictions';
  protected readonly SectionLabel = 'Predictions';
  protected readonly SectionIcon = 'fa-solid fa-wand-magic-sparkles';

  private readonly cdrLocal = inject(ChangeDetectorRef);

  /** catalog (the home grid) ↔ workspace (a selected prediction). */
  public View: 'catalog' | 'workspace' = 'catalog';

  public Selected: BusinessPredictionCard | null = null;

  public ChatOpen = false;

  public PendingPrompt: string | null = null;

  private _modelDevAgentId: string | null = null;

  /**
   * Embedded co-pilot conversation state. The chat-area starts in "new conversation" mode; on the first
   * send it creates the conversation and emits `conversationCreated`, at which point we capture the live
   * conversation and flip out of new-mode so subsequent sends append to the same thread. Without this
   * wiring the suppressed empty-state input has no valid conversation to write into and the first send
   * silently no-ops (matches the proven Form Builder co-pilot pattern).
   */
  public ChatConversation: MJConversationEntity | null = null;

  public ChatConversationId: string | null = null;

  public ChatIsNewConversation = true;

  public MainSizePct = 68;

  public CopilotSizePct = 32;

  private pendingPredictionParam: string | null = null;

  override ngOnInit(): void {
    super.ngOnInit();
    this.loadLayoutPrefs();
    this.applyQueryParams(this.GetQueryParams());
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
  }

  protected override async loadSection(): Promise<void> {
    await super.loadSection();
    if (this.pendingPredictionParam) {
      this.openPredictionByParam(this.pendingPredictionParam);
      this.pendingPredictionParam = null;
    }
  }

  private applyQueryParams(params: Record<string, string>): void {
    const predictionId = params['prediction']?.trim();
    if (predictionId) {
      if (this.Cards.length > 0) {
        this.openPredictionByParam(predictionId);
      } else {
        this.pendingPredictionParam = predictionId;
      }
    } else if ('prediction' in params && !params['prediction'] && this.View === 'workspace') {
      this.BackToCatalog();
    }
  }

  private openPredictionByParam(idOrName: string): void {
    const card =
      this.Cards.find((c) => UUIDsEqual(c.modelId, idOrName)) ??
      this.Cards.find((c) => c.title.toLowerCase() === idOrName.toLowerCase());
    if (card?.canOpen && (!this.Selected || !UUIDsEqual(this.Selected.modelId, card.modelId))) {
      this.Open(card);
    }
  }

  public OnCopilotSplitDragEnd(sizes: readonly (number | '*')[]): void {
    if (Array.isArray(sizes) && sizes.length === 2 && typeof sizes[0] === 'number' && typeof sizes[1] === 'number') {
      this.MainSizePct = Math.round(sizes[0]);
      this.CopilotSizePct = Math.round(sizes[1]);
      this.saveLayoutPrefs();
    }
  }

  /** Restores the saved split layout; an absent, malformed or non-object setting leaves the defaults. */
  private loadLayoutPrefs(): void {
    const parsed = JsonParse.ParseJsonText(UserInfoEngine.Instance.GetSetting('mj.predictiveStudio.predictions.layout'), 'mj.predictiveStudio.predictions.layout');
    if (parsed.Ok === false || !JsonParse.IsJsonObject(parsed.Value)) return;
    const copilotSizePct = JsonParse.JsonNumber(parsed.Value, 'copilotSizePct');
    if (copilotSizePct !== null && copilotSizePct >= 20 && copilotSizePct <= 60) {
      this.CopilotSizePct = copilotSizePct;
      this.MainSizePct = 100 - this.CopilotSizePct;
    }
  }

  private saveLayoutPrefs(): void {
    const prefs = {
      copilotSizePct: this.CopilotSizePct,
      mainSizePct: this.MainSizePct,
    };
    UserInfoEngine.Instance.SetSettingDebounced('mj.predictiveStudio.predictions.layout', JSON.stringify(prefs));
  }

  /** The ranked at-risk rows for the open prediction's latest run (empty until loaded / when no run yet). */
  public AtRiskRows: AtRiskRow[] = [];

  /** The open prediction's `at-risk-list` binding row, from the embedded grid; null when the model has none. */
  public AtRiskBinding: SemanticsCheckBinding | null = null;

  /** Why "Send to a list" is off for a list that is not a risk ranking (Core's one sentence). */
  public readonly NoRankingReason = AtRiskRules.NoRankingReason;

  /** True when the at-risk list is a risk ranking, so "Send to a list" can pick members by the risk floor. */
  public get AtRiskListRanked(): boolean {
    return AtRiskRules.ListIsRanked(this.AtRiskBinding);
  }

  /** The features the model weighted most for the open prediction (coefficient models only). */
  public Drivers: string[] = [];

  /**
   * True when the latest run has more predictions than {@link PredictiveStudioEngine.MaxRunDetailRows}: the at-risk
   * list holds only the first ones, and the workspace says so.
   */
  public AtRiskCapped = false;

  /** The run-detail cap, formatted for the capped notice. */
  public readonly MaxRunDetailRowsLabel = PredictiveStudioEngine.MaxRunDetailRowsLabel;

  /** The most at-risk records "Send to a list" adds, highest risk first. */
  public static readonly AtRiskListLimit = 200;

  /** Whether the at-risk list is loading for the open prediction. */
  public AtRiskLoading = false;

  /** Set when the at-risk load fails — the workspace shows a "couldn't load" banner with retry instead of the misleading no-results empty state. */
  public AtRiskError: string | null = null;

  /** "Send to a list" in-flight guard + last-result message (P1 #4). */
  public CreatingList = false;

  public ListResult: string | null = null;

  /** Capability cards for the first-run intro (what PS can do), shown when the catalog is empty. */
  public readonly CapabilityCards: readonly PSCapabilityCard[] = PS_CAPABILITY_CARDS;

  /**
   * The business catalog cards, derived from the engine's published models: each card's trust verdict renders the
   * stored gate decision of the training run that produced the model (the engine's already-loaded runs; the latest run
   * naming the model wins). Shipped models first, then kept simple baselines, no-signal, not evaluated.
   */
  public get Cards(): BusinessPredictionCard[] {
    // the engine loads runs newest first, so the first run naming a model is its latest
    const runByModel = IndexByUUID(this.engine.TrainingRuns, (r) => r.ResultingModelID);
    return BusinessPredictions.BuildBusinessCatalog(
      this.engine.PublishedModels.map((m: MJMLModelEntity) => {
        const run = runByModel.Get(m.ID);
        return {
          ModelID: m.ID,
          Name: this.engine.ModelDisplayName(m),
          // an empty column is not a stored record
          ValidationResults: run?.ValidationResults || null,
          Lineage: m.Lineage || null,
          UpdatedAt: m.__mj_UpdatedAt || null,
          RunID: run?.ID || null,
        };
      }),
    );
  }

  /** Trained models not yet published (`Draft`, `Validated`, `KeepBaseline`), newest first. */
  public get TrainedNotPublishedCards(): TrainedNotPublishedCard[] {
    const models = this.engine.TrainedNotPublishedModels ?? [];
    if (models.length === 0) return [];
    const runByModel = IndexByUUID(this.engine.TrainingRuns, (r) => r.ResultingModelID);
    return models.map((m: MJMLModelEntity) => {
      const run = runByModel.Get(m.ID);
      const trust = TrustVerdicts.DeriveTrustVerdict({
        ValidationResults: run?.ValidationResults || null,
        Lineage: m.Lineage || null,
      });
      return {
        ModelID: m.ID,
        Title: this.engine.ModelDisplayName(m),
        Status: m.Status,
        TrustTitle: TrustVerdicts.OutcomeTitle(trust),
        Headline: trust.Headline,
        Reason: m.StatusReason || trust.Reason,
        RegistryUrl: this.RegistryUrl(m.ID),
      };
    });
  }

  public readonly ProductionUrl = '/app/predictive-studio/Models?section=production';

  public RegistryUrl(modelId: string): string {
    return `/app/predictive-studio/Models?section=registry&modelId=${encodeURIComponent(modelId)}`;
  }

  public OpenInRegistry(event: Event, modelId: string): void {
    event.preventDefault();
    void this.navigationService.SwitchToApp?.(PREDICTIVE_STUDIO_APP_ID, 'Models', { section: 'registry', modelId });
  }

  public OpenProductionOperate(event: Event): void {
    event.preventDefault();
    void this.navigationService.SwitchToApp?.(PREDICTIVE_STUDIO_APP_ID, 'Models', { section: 'production' });
  }

  public OnChatOpenEntityRecord(event: { entityName: string; compositeKey: CompositeKey }): void {
    this.navigationService.OpenEntityRecord(event.entityName, event.compositeKey, { Provider: this.ProviderToUse });
  }

  public OnChatOpenApp(event: { AppNameOrID: string; NavItemName?: string; QueryParams?: Record<string, string> }): void {
    void this.navigationService.OpenAppFromChat(event);
  }

  /** "Checked against N past records it had never seen." — N is the locked holdout the stored decision was measured on. */
  public Evidence(c: BusinessPredictionCard): string {
    return this.evidenceLine(c).Text;
  }

  /**
   * Every number the trust banner renders (the evidence line's holdout count, the headline's comparison with the flat
   * guess, and the numbers the stored reason quotes), each traced to the card's training run, so a test or a gate can
   * recompute it from the stored row.
   */
  public TrustNumbers(c: BusinessPredictionCard): readonly TracedNumber[] {
    const runId = c.runId;
    if (runId === null) return this.evidenceLine(c).Numbers;
    const run = this.engine.TrainingRuns.find((r) => UUIDsEqual(r.ID, runId));
    const reason = TrustVerdicts.StoredReasonNumbers(run?.ValidationResults || null, runId);
    return [...this.evidenceLine(c).Numbers, ...TrustVerdicts.ComparisonNumbers(c.trust, runId), ...reason];
  }

  /** The card's evidence line, its count traced to the card's training run. */
  private evidenceLine(c: BusinessPredictionCard): TrustEvidence {
    return TrustVerdicts.TrustEvidenceLine({ count: c.trust.HoldoutRows, noun: 'records', runId: c.runId });
  }

  /** The card's or banner's title: the stored outcome in words. */
  public Title(c: BusinessPredictionCard): OutcomeTitleText {
    return TrustVerdicts.OutcomeTitle(c.trust);
  }

  /** The badge/banner colour class: ships (model or kept simple baseline), no signal, or not evaluated. */
  public BadgeClass(c: BusinessPredictionCard): 'trust-ships' | 'trust-none' | 'trust-unmeasured' {
    switch (c.trust.Outcome) {
      case 'model':
      case 'keep-simple-baseline':
        return 'trust-ships';
      case 'no-signal':
        return 'trust-none';
      case null:
        return 'trust-unmeasured';
    }
  }

  /** Deep agent context for the Predictions door: catalog counts + names, and (in workspace) the selection + at-risk breakdown. */
  protected override extraAgentContext(): Record<string, unknown> {
    const cards = this.Cards;
    return BuildPredictionsAgentContext({
      View: this.View,
      PredictionCount: cards.length,
      ReadyPredictionCount: cards.filter((c) => c.canOpen).length,
      VisiblePredictionNames: cards.map((c) => c.title),
      ChatOpen: this.ChatOpen,
      Selected: this.Selected ? { Name: this.Selected.title, TrustOutcome: this.Selected.trust.Outcome || 'not-evaluated', CanOpen: this.Selected.canOpen } : null,
      AtRiskLoaded: this.View === 'workspace' && !this.AtRiskLoading && !this.AtRiskError,
      AtRiskCount: this.AtRiskRows.length,
      AtRiskCapped: this.AtRiskCapped,
      HighRiskCount: this.AtRiskRows.filter((r) => r.Band === 'high').length,
      MediumRiskCount: this.AtRiskRows.filter((r) => r.Band === 'medium').length,
      LowRiskCount: this.AtRiskRows.filter((r) => r.Band === 'low').length,
      Drivers: this.Drivers,
    });
  }

  /**
   * 🔒 Read/navigate-only agent tools for the Predictions door: open a (trust-cleared) prediction, go back
   * to the catalog, review the call list, export the at-risk list (CSV — read-only, mirrors Data Explorer's
   * ExportView), and open the "+ New prediction" co-pilot. **DELIBERATELY NOT exposed:** "Save scores to
   * records", "Send to a list" (both WRITE records), and any train/publish/delete — those stay behind the
   * user's clicks and the approve-gated builder.
   */
  protected override registerAgentTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'OpenPrediction',
        Description:
          'Open a prediction to its workspace (trust verdict + who-is-at-risk list). Pass the prediction ID or name (see VisiblePredictionNames). Only trust-cleared predictions can open; a blocked one returns why.',
        ParameterSchema: { type: 'object', properties: { prediction: { type: 'string', description: 'The prediction ID or name to open' } } },
        Handler: async (params: Record<string, unknown>) => {
          const check = validateStringParam(params['prediction'], 'prediction');
          if (!check.ok) return check.result;
          const candidates = this.Cards.map((c) => ({ ID: c.modelId, Name: c.title }));
          const match = ResolvePSRecord(check.value, candidates);
          if (!match) return { Success: false, ErrorMessage: BuildPSNotFoundError(check.value, candidates, 'prediction') };
          const card = this.Cards.find((c) => UUIDsEqual(c.modelId, match.ID));
          if (!card) return { Success: false, ErrorMessage: BuildPSNotFoundError(check.value, candidates, 'prediction') };
          if (!card.canOpen) {
            return { Success: false, ErrorMessage: `"${card.title}" isn't ready to open: ${card.blockedReason || card.trust.Reason}` };
          }
          this.Open(card);
          return { Success: true, Data: { opened: card.title, trust: TrustVerdicts.OutcomeTitle(card.trust), headline: card.trust.Headline } };
        },
      },
      {
        Name: 'BackToPredictionCatalog',
        Description: 'Return from a prediction workspace to the catalog (the grid of all predictions).',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.BackToCatalog();
          this.publishAgentContext();
          return { Success: true, Data: { view: 'catalog' } };
        },
      },
      {
        Name: 'ReviewCallList',
        Description: 'Scroll the open prediction workspace to its ranked at-risk "call list". Only meaningful when a prediction is open.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          if (this.View !== 'workspace' || !this.Selected) return { Success: false, ErrorMessage: 'No prediction is open. Use OpenPrediction first.' };
          this.ScrollToList();
          return { Success: true };
        },
      },
      {
        Name: 'ExportAtRiskList',
        Description: 'Download the open prediction\'s at-risk list as a CSV (read-only export). Only works when a prediction is open and its list has loaded.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          if (this.View !== 'workspace' || this.AtRiskRows.length === 0) return { Success: false, ErrorMessage: 'No at-risk list is loaded to export. Open a prediction with results first.' };
          this.ExportList();
          return { Success: true, Data: { rows: this.AtRiskRows.length } };
        },
      },
      {
        Name: 'OpenNewPredictionCopilot',
        Description: 'Open the "+ New prediction" Model Development Agent co-pilot (does not send a message — the user drives the conversation). Use when the user wants to build a new prediction.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.OpenNewPredictionCopilot();
          return { Success: true, Data: { chatOpen: true } };
        },
      },
    ]);
  }

  public Open(c: BusinessPredictionCard): void {
    if (!c.canOpen) return;
    this.Selected = c;
    this.View = 'workspace';
    this.resetAtRiskState();
    this.ListResult = null;
    // Mark loading BEFORE the publish below: otherwise AtRiskLoaded computes true for one publish with
    // atRiskRows still [], fabricating "0 at risk" to the agent for a list that hasn't been fetched yet.
    this.AtRiskLoading = true;
    this.loadDrivers(c);
    this.UpdateQueryParams({ prediction: c.modelId });
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /** Clears everything derived from the previously open prediction, so a model switch never shows its rows or notices. */
  private resetAtRiskState(): void {
    this.AtRiskRows = [];
    this.AtRiskCapped = false;
    this.AtRiskBinding = null;
    this.Drivers = [];
    this.AtRiskError = null;
  }

  /**
   * The open prediction's plain-language drivers. Its rows are read by the embedded grid — the latest values of the
   * model's scoring binding from `MJ: Latest Feature Values` — and arrive through {@link OnAtRiskRowsLoaded}.
   */
  private loadDrivers(c: BusinessPredictionCard): void {
    const model = this.engine.PublishedModels.find((m) => UUIDsEqual(m.ID, c.modelId));
    this.Drivers = ImportanceDisplay.GlobalDriversShowable(model?.Lineage) ? AtRiskRules.TopGlobalDrivers(model?.FeatureImportance || null, 3) : [];
  }

  /** The grid parsed the latest values: its rows drive the counts, the export, "Send to a list" and the agent context. */
  public async OnAtRiskRowsLoaded(event: PredictionGridRowsLoadedEvent): Promise<void> {
    const selected = this.Selected;
    if (!selected) return;
    // Copies: the label lookup below writes Label onto these rows, and the grid owns the originals.
    this.AtRiskRows = event.Rows.map((r) => ({ ...r }));
    this.AtRiskCapped = event.Capped;
    this.AtRiskBinding = event.Binding;
    this.AtRiskError = null;
    const model = this.engine.PublishedModels.find((m) => UUIDsEqual(m.ID, selected.modelId));
    await this.resolveAtRiskLabels(model);
    this.AtRiskLoading = false;
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /** The grid could not read the latest values (it shows the error and a retry itself). */
  public OnAtRiskRowsLoadFailed(message: string): void {
    this.AtRiskRows = [];
    this.AtRiskCapped = false;
    this.AtRiskBinding = null;
    this.AtRiskError = message;
    this.AtRiskLoading = false;
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /**
   * P1 #3 — resolve the raw record ids in the at-risk list to human labels (member name/email) from the
   * model's target entity, so the list reads like a call sheet instead of a column of UUIDs. Resolves the
   * top-risk rows (capped) to keep the lookup light; unresolved rows fall back to their id in the template.
   */
  public get SelectedTargetEntityName(): string | null {
    if (!this.Selected) return null;
    const model = this.engine.PublishedModels.find((m) => UUIDsEqual(m.ID, this.Selected?.modelId));
    return this.targetEntityForModel(model)?.name || null;
  }

  public get SelectedProblemType(): string | null {
    if (!this.Selected) return null;
    const model = this.engine.PublishedModels.find((m) => UUIDsEqual(m.ID, this.Selected?.modelId));
    return model?.ProblemType || null;
  }

  private targetEntityForModel(model: MJMLModelEntity | undefined): { id: string; name: string } | null {
    const pipeline = model ? this.engine.Pipelines.find((pp) => UUIDsEqual(pp.ID, model.PipelineID)) : undefined;
    const id = pipeline?.TargetEntityID;
    if (!id) return null;
    const name = this.ProviderToUse.Entities.find((e) => UUIDsEqual(e.ID, id))?.Name;
    return name ? { id, name } : null;
  }

  private async resolveAtRiskLabels(model: MJMLModelEntity | undefined): Promise<void> {
    // Labels are cosmetic — any failure here degrades to record ids, it must never surface as a
    // "couldn't load who's at risk" error that hides a perfectly good list.
    try {
      const target = this.targetEntityForModel(model);
      if (!target || this.AtRiskRows.length === 0) return;
      const entity = this.ProviderToUse.EntityByName(target.name);
      if (!entity) return;
      // The target entity is arbitrary — its key can have any column name(s), including a composite key.
      const pkNames = entity.PrimaryKeys.map((pk) => pk.Name);
      const targets = this.AtRiskRows.slice(0, PSPredictionsResourceComponent.AtRiskListLimit); // the rows a user actually acts on
      const ids = targets.map((r) => r.RecordID);
      // Only fetch the columns LabelFromRecord can actually use (the entity's name field first) — a broad
      // no-Fields fetch pulls every column (incl. large text/JSON) of an arbitrary entity just to render a
      // display name. Fall back to the broad fetch only when the entity has none of the candidate label fields.
      const nameField = entity.NameField?.Name || null;
      const candidates = [...(nameField ? [nameField] : []), 'Name', 'FirstName', 'LastName', 'Email'];
      const labelFields = entity.Fields.filter((f) => candidates.some((c) => c.toLowerCase() === f.Name.toLowerCase())).map((f) => f.Name);
      const res = await RunView.FromMetadataProvider(this.ProviderToUse).RunView<Record<string, unknown>>(
        {
          EntityName: target.name,
          ExtraFilter: BuildRecordIdFilter(entity, ids),
          ...(labelFields.length > 0 ? { Fields: [...pkNames, ...labelFields] } : {}),
          ResultType: 'simple',
          MaxRows: ids.length,
          SkipTotalRowCount: true,
        },
        this.ProviderToUse.CurrentUser || undefined,
      );
      if (!res.Success) return;
      const byId = new Map<string, Record<string, unknown>>();
      for (const row of res.Results || []) byId.set(NormalizeUUID(CompositeKey.FromEntityRecord(entity, row).ToCompactURLSegment()), row);
      for (const r of this.AtRiskRows) {
        const rec = byId.get(NormalizeUUID(r.RecordID));
        if (rec) r.Label = AtRiskRules.LabelFromRecord(rec, nameField);
      }
    } catch (err) {
      LogError(`PSPredictionsResource.resolveAtRiskLabels (cosmetic — list keeps ids): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  public BackToCatalog(): void {
    this.View = 'catalog';
    this.Selected = null;
    this.resetAtRiskState();
    this.UpdateQueryParams({ prediction: null });
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /** "Review the call list" — scroll the ranked at-risk list into view. */
  public ScrollToList(): void {
    document.querySelector('[data-testid="ps-atrisk-list"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /**
   * P1 #4 — "Send to a list" as a one-click server action (no agent sentence to parse): create an MJ List
   * over the model's target entity and add the at-risk members (risk at least `AT_RISK_LIST_MIN_RISK_PCT`, highest
   * first, at most {@link AtRiskListLimit}, in one server call) so a team can act on it immediately; the result
   * line says how many of the qualifying records were added. Does nothing for a list that is not a risk ranking
   * ({@link AtRiskListRanked}: its at-risk-list binding sorts by `none`).
   */
  public async SendToList(): Promise<void> {
    const selected = this.Selected;
    // A list that is not a risk ranking has no members to pick by the risk floor (D4-121): nothing is written.
    if (this.CreatingList || this.AtRiskRows.length === 0 || !selected || !this.AtRiskListRanked) return;
    const model = this.engine.PublishedModels.find((m) => UUIDsEqual(m.ID, selected.modelId));
    const target = this.targetEntityForModel(model);
    const entityId = target?.id;
    if (!entityId) return;
    this.CreatingList = true;
    this.ListResult = null;
    this.cdrLocal.detectChanges();
    try {
      const p = this.ProviderToUse;
      const user = p.CurrentUser || undefined;
      const list = await p.GetEntityObject<MJListEntity>('MJ: Lists', user);
      // Minute-resolution timestamp so two sends on the same day don't produce identical-named lists.
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
      list.Name = AtRiskRules.FormatAtRiskListName(selected.title, stamp);
      list.EntityID = entityId;
      if (user?.ID) list.UserID = user.ID;
      list.RefreshMode = 'Additive';
      list.UseSnapshot = false;
      if (!(await list.Save())) {
        this.ListResult = `Couldn't create the list: ${list.LatestResult?.CompleteMessage || 'unknown error'}`;
        return;
      }
      const qualifying = AtRiskRules.SelectAtRiskListMembers(this.AtRiskRows, this.AtRiskRows.length).length;
      const members = AtRiskRules.SelectAtRiskListMembers(this.AtRiskRows, PSPredictionsResourceComponent.AtRiskListLimit);
      const { Added: added, Failed: failed, FirstFailure: firstFailure } = await this.addListMembers(list.ID, members);
      this.ListResult =
        failed === 0
          ? `Added ${added} of ${qualifying} at-risk record${qualifying === 1 ? '' : 's'} (highest risk first) to “${list.Name}”.`
          : `Added ${added} of ${members.length} records to “${list.Name}” — ${failed} failed to add (first error: ${firstFailure}).`;
      if (failed > 0) LogError(`PSPredictionsResource.sendToList: ${failed}/${members.length} adds failed. First: ${firstFailure}`);
    } catch (err) {
      this.ListResult = `Couldn't create the list: ${err instanceof Error ? err.message : String(err)}`;
      LogError(`PSPredictionsResource.sendToList: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.CreatingList = false;
      this.cdrLocal.detectChanges();
    }
  }

  /**
   * Adds the members to the list with one server call, as `Active` and in the given order. The first failure is the first per-record error, or the server
   * message when nothing was added.
   */
  private async addListMembers(listId: string, members: readonly AtRiskRow[]): Promise<{ Added: number; Failed: number; FirstFailure: string | null }> {
    const result = await CreateListsClient(this.ProviderToUse).AddRecordsToList(
      listId,
      members.map((m) => m.RecordID),
      { Status: 'Active', SequenceFromOrder: true },
    );
    const added = result.Counts?.Added ?? 0;
    if (result.Success) return { Added: added, Failed: 0, FirstFailure: null };
    const failed = result.Counts?.Failed ?? members.length - added;
    return { Added: added, Failed: failed, FirstFailure: result.Errors?.[0] ?? (result.Message || 'unknown error') };
  }

  /**
   * Quote one CSV cell: RFC-4180 double-quote escaping (handles commas/quotes/newlines in labels) plus a
   * leading `'` on formula-starting characters (`=`, `+`, `-`, `@`) so a hostile label can't execute as an
   * Excel/Sheets formula on open.
   */
  private csvCell(value: string): string {
    const guarded = /^[=+\-@]/.test(value) ? `'${value}` : value;
    return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
  }

  /** "Share / export" — download the at-risk list as a CSV (dependency-free). */
  public ExportList(): void {
    if (this.AtRiskRows.length === 0) return;
    const csv = [
      'Record,Risk %,Predicted',
      ...this.AtRiskRows.map((r) => `${this.csvCell(r.Label || r.RecordID)},${r.RiskPct},${this.csvCell(r.Class || '')}`),
    ].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(this.Selected?.title || 'prediction').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-at-risk.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** "+ New prediction" — open the co-pilot to a clean chat (Sonar-style); the user describes their goal and the agent drives the build. */
  public NewPrediction(): void {
    this.PendingPrompt = null;
    this.ChatOpen = true;
    void this.ensureModelDevAgentResolved();
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /**
   * "Improve this" on a blocked (not-trustworthy-enough) prediction — turns the trust dead-end into a next
   * step by opening the co-pilot seeded with the model's name + why it's held, so the agent proposes concrete
   * ways to make it reliable and can rebuild it.
   */
  public ImprovePrediction(c: BusinessPredictionCard): void {
    this.PendingPrompt = BuildImprovePrompt({
      Name: c.title,
      TrustTitle: TrustVerdicts.OutcomeTitle(c.trust),
      Reason: c.blockedReason || c.trust.Reason,
    });
    this.ChatOpen = true;
    void this.ensureModelDevAgentResolved();
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /** Open the "+ New prediction" co-pilot (clean chat) — used by the read-only `OpenNewPredictionCopilot` agent tool. */
  public OpenNewPredictionCopilot(): void {
    this.PendingPrompt = null;
    this.ChatOpen = true;
    void this.ensureModelDevAgentResolved();
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  public CloseChat(): void {
    this.ChatOpen = false;
    this.PendingPrompt = null;
    this.publishAgentContext();
    this.cdrLocal.detectChanges();
  }

  /**
   * The chat-area created its backing conversation after the user's first message — capture the live
   * conversation, re-feed the pending message in the same change-detection cycle, and leave new-mode so
   * the thread renders (mirrors the Form Builder co-pilot's atomic state-flip).
   */
  public OnChatConversationCreated(event: { conversation: MJConversationEntity; pendingMessage?: string }): void {
    this.PendingPrompt = event.pendingMessage || null;
    this.ChatConversation = event.conversation;
    this.ChatConversationId = event.conversation.ID;
    this.ChatIsNewConversation = false;
    this.cdrLocal.detectChanges();
  }

  /** The chat-area delivered the seeded prompt — clear the buffer so a re-render doesn't resend it. */
  public OnChatPendingMessageConsumed(): void {
    this.PendingPrompt = null;
    this.cdrLocal.detectChanges();
  }

  public get ModelDevAgentId(): string | null { return this._modelDevAgentId; }

  public get ChatAppContext(): Record<string, unknown> {
    return { app: 'Predictive Studio', section: 'predictions', publishedModels: this.engine.PublishedModels.length };
  }

  private async ensureModelDevAgentResolved(): Promise<void> {
    if (this._modelDevAgentId) return;
    try {
      await AIEngineBase.Instance.Config(false, this.ProviderToUse.CurrentUser || undefined, this.ProviderToUse);
      this._modelDevAgentId =
        AIEngineBase.Instance.Agents?.find((a) => a.Name?.trim().toLowerCase() === MODEL_DEV_AGENT_NAME.toLowerCase())?.ID || null;
      if (!this._modelDevAgentId) LogError(`PSPredictionsResource: '${MODEL_DEV_AGENT_NAME}' not found — chat uses default-agent routing.`);
      this.cdrLocal.detectChanges();
    } catch (err) {
      LogError(`PSPredictionsResource.ensureModelDevAgentResolved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Tree-shaking prevention — called from the subpath module so the @RegisterClass survives bundling. */
export function LoadPSPredictionsResource(): void {
  // intentionally empty
}
