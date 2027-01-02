import { Component, OnInit, AfterViewInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  BuildGovernanceOverviewSummary,
  GovernanceOverviewSummary,
} from '../../governance/ai-governance-core';

/**
 * Represents a single stat badge displayed inside a navigation card.
 */
interface CardStat {
  Label: string;
  Value: number;
}

/**
 * Represents a navigation card on the Command Center / Overview Hub grid.
 */
interface NavigationCard {
  Key: string;
  GroupLabel: string;
  Title: string;
  Description: string;
  Icon: string;
  ColorClass: string;
  Stats: CardStat[];
  NavItemLabel: string;
  TargetGroup: 'Operate' | 'Govern' | 'Infra' | 'Build' | 'Observe';
  TargetSection: string;
}

/**
 * AI Command Center (Overview Hub) — default landing screen under `Operate` in the
 * 5-group AI Administration workspace. Displays instant KPIs, ZDR & Governance posture,
 * actionable alerts, and quick-jump navigation cards to every AI workspace group.
 */
@RegisterClass(BaseResourceComponent, 'AIMonitorResource')
@Component({
  standalone: false,
  selector: 'app-ai-overview-hub',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="overview-hub">
      <!-- Hero Section -->
      <div class="hero-section">
        <div class="hero-content">
          <div class="hero-title-row">
            <i class="fa-solid fa-robot hero-icon"></i>
            <h1 class="hero-title">AI Command Center</h1>
            <mj-badge Tone="info" Variant="subtle" Size="xs" Pill>5-Group Workspace</mj-badge>
          </div>
          <p class="hero-subtitle">
            Operate, govern, build, and observe your MemberJunction AI platform — models, agents, prompts, MCP tools, and fail-closed privacy governance.
          </p>
        </div>
        <div class="hero-actions">
          <button mjButton variant="secondary" size="sm" (click)="NavigateToSection('Govern', 'simulator')">
            <i class="fa-solid fa-play"></i> Policy Simulator
          </button>
          <button mjButton variant="primary" size="sm" (click)="NavigateToSection('Govern', 'agreements')">
            <i class="fa-solid fa-shield-halved"></i> Governance Hub
          </button>
        </div>
      </div>

      <!-- Quick Stats Strip (Core Platform Metrics) -->
      <mj-surface class="stats-strip" Level="bare" [Frameless]="true" Padding="none" aria-label="AI platform summary metrics">
        <mj-stat-tile
          class="overview-stat-tile"
          Label="Active Agents"
          [Value]="ActiveAgentCount"
          IconName="activity"
          IconTone="success"
          Size="sm"
          Level="elevated"
          Elevation="sm"
          [AriaLabel]="'Active Agents: ' + ActiveAgentCount" />
        <mj-stat-tile
          class="overview-stat-tile"
          Label="Models"
          [Value]="ModelCount"
          IconName="chart-line"
          IconTone="info"
          Size="sm"
          Level="elevated"
          Elevation="sm"
          [AriaLabel]="'Models: ' + ModelCount" />
        <mj-stat-tile
          class="overview-stat-tile"
          Label="Prompts"
          [Value]="PromptCount"
          IconName="info"
          IconTone="info"
          Size="sm"
          Level="elevated"
          Elevation="sm"
          [AriaLabel]="'Prompts: ' + PromptCount" />
        <mj-stat-tile
          class="overview-stat-tile"
          Label="Vendors"
          [Value]="VendorCount"
          IconName="check"
          IconTone="neutral"
          Size="sm"
          Level="elevated"
          Elevation="sm"
          [AriaLabel]="'Vendors: ' + VendorCount" />
      </mj-surface>

      <!-- Governance & Privacy Posture Strip -->
      @if (GovernanceSummary) {
        <div class="gov-posture-bar">
          <button type="button" class="posture-item" (click)="NavigateToSection('Infra', 'models')">
            <span class="posture-label">ZDR-Ready Models</span>
            <span class="posture-value">{{ GovernanceSummary.ZdrReadyModels }} / {{ GovernanceSummary.TotalModels }}</span>
          </button>
          <button type="button" class="posture-item" (click)="NavigateToSection('Govern', 'agreements')">
            <span class="posture-label">Active Agreements</span>
            <span class="posture-value">{{ GovernanceSummary.ActiveAgreements }} ({{ GovernanceSummary.CustomAgreements }} Custom)</span>
          </button>
          <button type="button" class="posture-item" (click)="NavigateToSection('Govern', 'requirements')">
            <span class="posture-label">Privacy Policies</span>
            <span class="posture-value">{{ GovernanceSummary.ActiveRequirements }} Active</span>
          </button>
          <button type="button" class="posture-item" (click)="NavigateToSection('Govern', 'agreements')">
            <span class="posture-label">Governance Alerts</span>
            <mj-badge
              [Tone]="GovernanceSummary.TotalGovernanceAlerts > 0 ? 'warning' : 'success'"
              Variant="subtle"
              Size="xs"
              Pill>
              {{ GovernanceSummary.TotalGovernanceAlerts > 0 ? (GovernanceSummary.TotalGovernanceAlerts + ' need review') : 'All clear' }}
            </mj-badge>
          </button>
        </div>
      }

      <!-- Actionable Alerts Strip -->
      @if (GovernanceSummary && GovernanceSummary.TotalGovernanceAlerts > 0) {
        <div class="alerts-strip">
          @if (GovernanceSummary.StaleTermCount > 0) {
            <button type="button" class="alert-pill alert-pill--danger" (click)="NavigateToSection('Govern', 'agreements')">
              <i class="fa-solid fa-clock-rotate-left"></i>
              <span>{{ GovernanceSummary.StaleTermCount }} stale vendor term(s) past verification window</span>
              <i class="fa-solid fa-arrow-right"></i>
            </button>
          }
          @if (GovernanceSummary.RenewalAlertCount > 0) {
            <button type="button" class="alert-pill alert-pill--warning" (click)="NavigateToSection('Govern', 'agreements')">
              <i class="fa-solid fa-calendar-exclamation"></i>
              <span>{{ GovernanceSummary.RenewalAlertCount }} agreement(s) approaching renewal / expiration</span>
              <i class="fa-solid fa-arrow-right"></i>
            </button>
          }
          @if (GovernanceSummary.UnknownHostingEndpointCount > 0) {
            <button type="button" class="alert-pill alert-pill--info" (click)="NavigateToSection('Infra', 'models')">
              <i class="fa-solid fa-server"></i>
              <span>{{ GovernanceSummary.UnknownHostingEndpointCount }} model endpoint(s) have HostingType = Unknown</span>
              <i class="fa-solid fa-arrow-right"></i>
            </button>
          }
        </div>
      }

      <!-- Navigation Cards Grid (All 5 Workspace Groups) -->
      <div class="cards-grid">
        @for (card of Cards; track card.Key) {
          <mj-card
            class="nav-card"
            [class]="card.ColorClass"
            Level="elevated"
            Elevation="sm"
            Padding="lg"
            Gap="sm"
            [Interactive]="true"
            [AriaLabel]="'Open ' + card.Title"
            (AfterActivate)="NavigateToTab(card.NavItemLabel)">
            <div class="card-header">
              <div class="card-icon-circle" [class]="card.ColorClass + '-icon'">
                <i [class]="card.Icon"></i>
              </div>
              <div class="card-header-right">
                <mj-badge Tone="neutral" Variant="subtle" Size="xs" Pill>{{ card.GroupLabel }}</mj-badge>
                <i class="fa-solid fa-arrow-right card-arrow"></i>
              </div>
            </div>
            <h3 class="card-title">{{ card.Title }}</h3>
            <p class="card-description">{{ card.Description }}</p>
            <div class="card-stats">
              @for (stat of card.Stats; track stat.Label) {
                <mj-badge class="card-stat-badge" Tone="neutral" Variant="subtle" Size="xs" Pill>
                  <span class="card-stat-value">{{ stat.Value }}</span>
                  {{ stat.Label }}
                </mj-badge>
              }
            </div>
          </mj-card>
        }
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      height: 100%;
      overflow-y: auto;
      background: var(--mj-bg-page);
    }

    .overview-hub {
      max-width: 1240px;
      margin: 0 auto;
      padding: 28px 24px 36px;
    }

    /* Hero Section */
    .hero-section {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 22px;
    }

    .hero-title-row {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 6px;
    }

    .hero-icon {
      font-size: 26px;
      color: var(--mj-brand-primary);
    }

    .hero-title {
      font-size: 26px;
      font-weight: 700;
      color: var(--mj-text-primary);
      margin: 0;
    }

    .hero-subtitle {
      font-size: 14px;
      color: var(--mj-text-muted);
      margin: 0;
      line-height: 1.5;
      max-width: 720px;
    }

    .hero-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    /* Stats Strip */
    .stats-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }

    .overview-stat-tile {
      min-width: 0;
    }

    /* Governance Posture Strip */
    .gov-posture-bar {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }

    .posture-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      padding: 12px 14px;
      border-radius: var(--mj-radius-md);
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: border-color 150ms ease, background-color 150ms ease;
    }

    .posture-item:hover {
      border-color: var(--mj-brand-primary);
      background: var(--mj-bg-surface-hover);
    }

    .posture-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-muted);
    }

    .posture-value {
      font-size: 13px;
      font-weight: 700;
      color: var(--mj-text-primary);
    }

    /* Alerts Strip */
    .alerts-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 20px;
    }

    .alert-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 7px 12px;
      border-radius: var(--mj-radius-md);
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity 150ms ease;
    }

    .alert-pill:hover {
      opacity: 0.9;
    }

    .alert-pill--danger {
      background: var(--mj-status-error-bg);
      border-color: var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }

    .alert-pill--warning {
      background: var(--mj-status-warning-bg);
      border-color: var(--mj-status-warning-border);
      color: var(--mj-status-warning-text);
    }

    .alert-pill--info {
      background: var(--mj-status-info-bg);
      border-color: var(--mj-status-info-border);
      color: var(--mj-status-info-text);
    }

    /* Cards Grid */
    .cards-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 18px;
    }

    .nav-card {
      position: relative;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 12px;
      padding: 22px;
      cursor: pointer;
      transition: transform 0.2s ease, box-shadow 0.2s ease;
      overflow: hidden;
    }

    .nav-card:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
    }

    .nav-card::before {
      content: '';
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 4px;
    }

    .nav-card:hover {
      transform: translateY(-3px);
      box-shadow: 0 8px 24px color-mix(in srgb, var(--mj-brand-primary) 15%, transparent);
    }

    .nav-card:hover .card-arrow {
      transform: translateX(4px);
    }

    /* Card color variants - top border */
    .card-analytics::before { background: var(--mj-brand-primary); }
    .card-govern::before { background: var(--mj-status-info); }
    .card-agents::before { background: var(--mj-status-success); }
    .card-prompts::before { background: var(--mj-brand-primary); }
    .card-models::before { background: var(--mj-brand-tertiary); }
    .card-mcp::before { background: var(--mj-text-violet); }
    .card-requests::before { background: var(--mj-status-warning); }
    .card-config::before { background: var(--mj-text-muted); }
    .card-feedback::before { background: var(--mj-status-success); }

    /* Card icon circles */
    .card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 14px;
    }

    .card-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .card-icon-circle {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
    }

    .card-analytics-icon {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .card-govern-icon {
      background: var(--mj-status-info-bg);
      color: var(--mj-status-info-text);
    }

    .card-agents-icon {
      background: color-mix(in srgb, var(--mj-status-success) 12%, var(--mj-bg-surface));
      color: var(--mj-status-success);
    }

    .card-prompts-icon {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .card-models-icon {
      background: color-mix(in srgb, var(--mj-brand-tertiary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-tertiary);
    }

    .card-mcp-icon {
      background: color-mix(in srgb, var(--mj-text-violet) 14%, var(--mj-bg-surface));
      color: var(--mj-text-violet);
    }

    .card-requests-icon {
      background: color-mix(in srgb, var(--mj-status-warning) 12%, var(--mj-bg-surface));
      color: var(--mj-status-warning);
    }

    .card-config-icon {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
    }

    .card-feedback-icon {
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
    }

    .card-arrow {
      color: var(--mj-text-muted);
      font-size: 14px;
      transition: transform 0.2s ease;
    }

    .card-title {
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
      margin: 0 0 6px 0;
    }

    .card-description {
      font-size: 13px;
      color: var(--mj-text-muted);
      line-height: 1.5;
      margin: 0 0 14px 0;
    }

    .card-stats {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .card-stat-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 10px;
      background: var(--mj-bg-surface-sunken);
      border-radius: 12px;
      font-size: 12px;
      color: var(--mj-text-secondary);
    }

    .card-stat-value {
      font-weight: 700;
      color: var(--mj-text-primary);
    }

    /* Responsive */
    @media (max-width: 1024px) {
      .cards-grid,
      .gov-posture-bar {
        grid-template-columns: repeat(2, 1fr);
      }
    }

    @media (max-width: 640px) {
      .cards-grid,
      .stats-strip,
      .gov-posture-bar {
        grid-template-columns: 1fr;
      }

      .overview-hub {
        padding: 18px 14px;
      }

      .hero-title {
        font-size: 22px;
      }
    }
  `]
})
export class AIOverviewHubComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
  private cdr = inject(ChangeDetectorRef);

  public ActiveAgentCount = 0;
  public ModelCount = 0;
  public PromptCount = 0;
  public VendorCount = 0;
  public GovernanceSummary: GovernanceOverviewSummary | null = null;
  public Cards: NavigationCard[] = [];

  override async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.loadStats();
    this.buildCards();
    this.NotifyLoadComplete();
    this.cdr.markForCheck();
  }

  public ngAfterViewInit(): void {
    this.publishAgentContext();
  }

  override ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'AI Command Center';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-gauge-high';
  }

  private getEngine(): AIEngineBase {
    return (AIEngineBase.GetProviderInstance<AIEngineBase>(this.ProviderToUse, AIEngineBase) as AIEngineBase | undefined) ?? AIEngineBase.Instance;
  }

  private loadStats(): void {
    const engine = this.getEngine();
    this.ActiveAgentCount = engine.Agents.filter(a => a.Status === 'Active').length;
    this.ModelCount = engine.Models.length;
    this.PromptCount = engine.Prompts.length;
    this.VendorCount = engine.Vendors.length;

    try {
      this.GovernanceSummary = BuildGovernanceOverviewSummary(
        engine.Models,
        engine.VendorAgreements ?? [],
        engine.VendorAgreementTerms ?? [],
        engine.PrivacyRequirements ?? [],
        engine.VendorAgreementCredentials ?? [],
        engine,
        engine.PrivacyEvaluator,
      );
    } catch {
      this.GovernanceSummary = null;
    }
  }

  private buildCards(): void {
    const engine = this.getEngine();
    const agreementsCount = engine.VendorAgreements?.length ?? 0;
    const reqsCount = engine.PrivacyRequirements?.length ?? 0;

    this.Cards = [
      {
        Key: 'analytics',
        GroupLabel: 'Observe',
        Title: 'Analytics & Monitoring',
        Description: 'View execution metrics, cost trends, model performance leaderboards, error rates, and usage patterns.',
        Icon: 'fa-solid fa-chart-line',
        ColorClass: 'card-analytics',
        NavItemLabel: 'Analytics',
        TargetGroup: 'Observe',
        TargetSection: 'executive-summary',
        Stats: [
          { Label: 'Agents', Value: engine.Agents.length },
          { Label: 'Models', Value: engine.Models.length }
        ]
      },
      {
        Key: 'govern',
        GroupLabel: 'Govern',
        Title: 'Governance & Privacy Hub',
        Description: 'Vendor Agreements & Terms, Privacy Requirements, Credential Bindings, Live 6-Step Policy Simulator, Redaction Modes, and Audit.',
        Icon: 'fa-solid fa-shield-halved',
        ColorClass: 'card-govern',
        NavItemLabel: 'Govern',
        TargetGroup: 'Govern',
        TargetSection: 'agreements',
        Stats: [
          { Label: 'Agreements', Value: agreementsCount },
          { Label: 'Policies', Value: reqsCount }
        ]
      },
      {
        Key: 'agents',
        GroupLabel: 'Build',
        Title: 'Agents',
        Description: 'Configure and manage AI agents, hierarchy & sub-agents, privacy requirements, prompts, and execution modes.',
        Icon: 'fa-solid fa-robot',
        ColorClass: 'card-agents',
        NavItemLabel: 'Agents',
        TargetGroup: 'Build',
        TargetSection: 'agents',
        Stats: [
          { Label: 'Active', Value: engine.Agents.filter(a => a.Status === 'Active').length },
          { Label: 'Types', Value: engine.AgentTypes.length }
        ]
      },
      {
        Key: 'prompts',
        GroupLabel: 'Build',
        Title: 'Prompts',
        Description: 'Manage prompt templates, model priority matrix, version history & diffs, and interactive test runner.',
        Icon: 'fa-solid fa-comment-dots',
        ColorClass: 'card-prompts',
        NavItemLabel: 'Prompts',
        TargetGroup: 'Build',
        TargetSection: 'prompts',
        Stats: [
          { Label: 'Total', Value: engine.Prompts.length },
          { Label: 'Categories', Value: engine.PromptCategories.length }
        ]
      },
      {
        Key: 'models',
        GroupLabel: 'Infra',
        Title: 'Models & Vendors',
        Description: 'Full All-Models catalog with multi-facet filters, HostingType & ZDR Vendor Matrix, and Vendors directory.',
        Icon: 'fa-solid fa-microchip',
        ColorClass: 'card-models',
        NavItemLabel: 'Models',
        TargetGroup: 'Infra',
        TargetSection: 'models',
        Stats: [
          { Label: 'Models', Value: engine.Models.length },
          { Label: 'Vendors', Value: engine.Vendors.length }
        ]
      },
      {
        Key: 'mcp',
        GroupLabel: 'Build',
        Title: 'MCP Servers & Tools',
        Description: 'Configure Model Context Protocol servers, OAuth/mTLS connections, discovered tools, and execution logs.',
        Icon: 'fa-solid fa-plug-circle-bolt',
        ColorClass: 'card-mcp',
        NavItemLabel: 'MCP',
        TargetGroup: 'Build',
        TargetSection: 'mcp',
        Stats: [
          { Label: 'Vendors', Value: engine.Vendors.length }
        ]
      },
      {
        Key: 'requests',
        GroupLabel: 'Operate',
        Title: 'Agent Requests',
        Description: 'Human-in-the-loop inbox for agent approvals, clarifications, and escalation responses.',
        Icon: 'fa-solid fa-inbox',
        ColorClass: 'card-requests',
        NavItemLabel: 'Agent Requests',
        TargetGroup: 'Operate',
        TargetSection: 'agent-requests',
        Stats: [
          { Label: 'Active Agents', Value: engine.Agents.filter(a => a.Status === 'Active').length },
          { Label: 'Request Types', Value: engine.AgentRequestTypes?.length ?? 0 }
        ]
      },
      {
        Key: 'config',
        GroupLabel: 'Infra',
        Title: 'Configurations & Routing',
        Description: 'AI Configuration inheritance chains, default privacy requirements, linked prompts, parameters, and realtime bridges.',
        Icon: 'fa-solid fa-gear',
        ColorClass: 'card-config',
        NavItemLabel: 'Configuration',
        TargetGroup: 'Infra',
        TargetSection: 'configurations',
        Stats: [
          { Label: 'Configs', Value: engine.Configurations.length },
          { Label: 'Params', Value: engine.ConfigurationParams.length }
        ]
      },
      {
        Key: 'feedback',
        GroupLabel: 'Observe',
        Title: 'Testing & Feedback',
        Description: 'Review user conversation ratings, comments, sentiment breakdown, and agent quality feedback.',
        Icon: 'fa-solid fa-star-half-stroke',
        ColorClass: 'card-feedback',
        NavItemLabel: 'Feedback',
        TargetGroup: 'Observe',
        TargetSection: 'feedback',
        Stats: [
          { Label: 'Agents', Value: engine.Agents.length }
        ]
      }
    ];
  }

  /**
   * Navigate to another workspace group & section in the AI application.
   */
  public NavigateToSection(groupLabel: 'Operate' | 'Govern' | 'Infra' | 'Build' | 'Observe', sectionId: string): void {
    const cfg = this.Data?.Configuration as { navigateToAISection?: (id: string) => void } | undefined;
    if (groupLabel === 'Operate' && typeof cfg?.navigateToAISection === 'function') {
      cfg.navigateToAISection(sectionId);
      return;
    }
    const params = { section: sectionId };
    void this.navigationService.OpenNavItemByName(groupLabel, params, undefined, { queryParams: params });
  }

  /**
   * Navigate to another tab in the current AI application by its legacy or card nav label.
   */
  public NavigateToTab(navItemLabel: string): void {
    const card = this.Cards.find(c => c.NavItemLabel === navItemLabel);
    if (card) {
      this.NavigateToSection(card.TargetGroup, card.TargetSection);
      return;
    }
    void this.navigationService.OpenNavItemByName(navItemLabel);
  }

  private publishAgentContext(): void {
    if (typeof this.navigationService?.SetAgentContext !== 'function') return;
    this.navigationService.SetAgentContext(this, {
      Surface: 'AI Command Center',
      ActiveAgentCount: this.ActiveAgentCount,
      ModelCount: this.ModelCount,
      PromptCount: this.PromptCount,
      VendorCount: this.VendorCount,
      ZdrReadyModels: this.GovernanceSummary?.ZdrReadyModels ?? 0,
      GovernanceAlerts: this.GovernanceSummary?.TotalGovernanceAlerts ?? 0,
    });
  }
}

/** Tree-shaking prevention */
export function LoadAIOverviewHub(): void { /* intentionally empty */ }
