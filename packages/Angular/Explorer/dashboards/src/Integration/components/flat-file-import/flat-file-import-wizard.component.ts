import {
  AfterViewInit,
  Component,
  Input,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { IsValidUUID, RegisterClass, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { ResourceData } from '@memberjunction/core-entities';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import type {
  FlatFileEntityDescriptor,
  FlatFileImportExecutionOutcome,
} from '@memberjunction/integration-engine-base';
import {
  FlatFileImportWizardWidgetComponent,
  IsFlatFileIntegrationOption,
  IsRetryableFlatFileRunStatus,
  type FlatFileImportExecutor,
  type FlatFileIntegrationOption,
  type FlatFilePreviewExecutor,
  type FlatFileRecentRunSummary,
  type FlatFileStorageUploader,
  type FlatFileWizardStateSnapshot,
} from '@memberjunction/ng-flat-file-import';
import { IntegrationDataService } from '../../services/integration-data.service';
import {
  BuildFlatFileImportAgentContext,
  NavLabelForSurface,
  ResolveIntegrationSurface,
} from '../../integration-agent-context';
import type { AgentToolResult } from '../../../shared/agent-tool-validation';

/**
 * Thin L3 MJ Explorer resource host wrapping the reusable L2 `<mj-flat-file-import-wizard>` widget
 * (`@memberjunction/ng-flat-file-import`).
 *
 * Bridges Explorer-only concerns — `BaseResourceComponent` tab lifecycle, `IntegrationDataService`
 * loaders/actions, and `NavigationService` agent context + navigation tools — while keeping all
 * flat-file import UX inside the standalone generic package.
 */
@RegisterClass(BaseResourceComponent, 'IntegrationFlatFileImport')
@Component({
  standalone: false,
  selector: 'mj-integration-flat-file-import-resource',
  template: `
    <mj-flat-file-import-wizard
      [CompanyIntegrationID]="CompanyIntegrationID"
      [ShowIntegrationPicker]="ShowIntegrationPicker"
      [Provider]="ProviderToUse"
      [TargetEntityNames]="TargetEntityNames"
      [EntityDescriptors]="EntityDescriptors"
      [UploadFileToStorageFn]="UploadFileToStorageFn"
      [PreviewImportFn]="PreviewImportCallback"
      [ExecuteImportFn]="ExecuteImportCallback"
      [LoadIntegrationsFn]="LoadIntegrationsCallback"
      [LoadRecentRunsFn]="LoadRecentRunsCallback"
      (StateChanged)="OnWizardStateChanged($event)"
      (ImportCompleted)="OnImportCompleted($event)">
    </mj-flat-file-import-wizard>
  `,
  styles: [':host { display: block; height: 100%; }'],
})
export class FlatFileImportWizardComponent
  extends BaseResourceComponent
  implements OnInit, AfterViewInit
{
  @ViewChild(FlatFileImportWizardWidgetComponent)
  public Widget?: FlatFileImportWizardWidgetComponent;

  /** Optional explicit Company Integration ID to pre-select (or lock when ShowIntegrationPicker is false). */
  @Input() CompanyIntegrationID: string | null = null;

  /** Controls whether the header connection dropdown is shown. */
  @Input() ShowIntegrationPicker = true;

  /** Optional list of allowed target MJ entity names constraining mapping suggestions. */
  @Input() TargetEntityNames: string[] | null = null;

  /** Optional entity descriptors override (defaults to live ProviderToUse metadata). */
  @Input() EntityDescriptors: FlatFileEntityDescriptor[] | null = null;

  /** Optional MJ File Storage upload callback so large files pass StoragePath instead of inline bytes. */
  @Input() UploadFileToStorageFn: FlatFileStorageUploader | null = null;

  /** Optional preview callback override (defaults to IntegrationDataService.PreviewFlatFileImport). */
  @Input() PreviewImportFn: FlatFilePreviewExecutor | null = null;

  /** Optional execution callback override (defaults to IntegrationDataService.RunFlatFileImport). */
  @Input() ExecuteImportFn: FlatFileImportExecutor | null = null;

  private readonly dataService = inject(IntegrationDataService);
  private lastStateSnapshot: FlatFileWizardStateSnapshot | null = null;
  private knownFlatFileIntegrationIDs = new UUIDSet();
  private knownNonFlatFileIntegrationIDs = new UUIDSet();
  private customFlatFileIntegrationIDs = new UUIDSet();
  private integrationsLoadPromise: Promise<void> | null = null;
  private integrationsLoadGeneration = 0;
  private hasLoadedIntegrations = false;

  public readonly LoadIntegrationsCallback = async (
    forceRefresh = false
  ): Promise<FlatFileIntegrationOption[]> => {
    const loadGen = ++this.integrationsLoadGeneration;
    let resolveLoad!: () => void;
    const loadGate = new Promise<void>(resolve => {
      resolveLoad = resolve;
    });
    this.integrationsLoadPromise = loadGate;
    try {
      const integrations = await this.dataService.LoadCompanyIntegrations(forceRefresh, this.RunViewToUse);
      const options: FlatFileIntegrationOption[] = integrations.map(integration => ({
        ID: integration.ID,
        Name: integration.Name,
        IntegrationID: integration.IntegrationID ?? null,
        IntegrationClassName: integration.DriverClassName ?? null,
        IntegrationTypeName: integration.Integration ?? null,
        IsActive: integration.IsActive !== false,
        Configuration: integration.Configuration,
      }));
      const known = new UUIDSet();
      const nonFlatFile = new UUIDSet();
      const custom = new UUIDSet();
      for (const option of options) {
        if (IsFlatFileIntegrationOption(option, options)) {
          known.Add(option.ID);
          if ((option.IntegrationTypeName ?? '').trim().toLowerCase() !== 'flat file import') {
            custom.Add(option.ID);
          }
        } else {
          nonFlatFile.Add(option.ID);
        }
      }
      if (loadGen === this.integrationsLoadGeneration) {
        this.knownFlatFileIntegrationIDs = known;
        this.knownNonFlatFileIntegrationIDs = nonFlatFile;
        this.customFlatFileIntegrationIDs = custom;
        this.hasLoadedIntegrations = true;
      }
      return options;
    } finally {
      resolveLoad();
      if (this.integrationsLoadPromise === loadGate) {
        this.integrationsLoadPromise = null;
      }
    }
  };

  public readonly LoadRecentRunsCallback = async (
    limit: number,
    companyIntegrationID: string | null
  ): Promise<FlatFileRecentRunSummary[]> => {
    // Always drain any overlapping in-flight LoadIntegrationsCallback (and lazily warm once if never loaded)
    // so both unfiltered SQL scoping AND scoped CanRetry recognize custom flat-file connections.
    if (this.integrationsLoadPromise) {
      while (this.integrationsLoadPromise) {
        await this.integrationsLoadPromise;
      }
    } else if (!this.hasLoadedIntegrations) {
      try {
        await this.LoadIntegrationsCallback(false);
      } catch {
        // Fail closed on unknown integrations if loading integrations fails.
      }
    }
    const validKnownFlatFileIds = Array.from(this.knownFlatFileIntegrationIDs).filter(id => IsValidUUID(id));
    const hasCustomFlatFile = this.customFlatFileIntegrationIDs.Size > 0 && validKnownFlatFileIds.length > 0;
    const runs = companyIntegrationID
      ? await this.dataService.LoadRecentRuns(limit, this.RunViewToUse, companyIntegrationID)
      : hasCustomFlatFile
        ? await this.dataService.LoadRecentRuns(
            limit,
            this.RunViewToUse,
            null,
            null,
            validKnownFlatFileIds
          )
        : await this.dataService.LoadRecentRuns(limit, this.RunViewToUse, null, 'Flat File Import');
    const isFlatFileRun = (run: (typeof runs)[number]): boolean => {
      if (run.CompanyIntegrationID && this.knownNonFlatFileIntegrationIDs.Has(run.CompanyIntegrationID)) {
        return false;
      }
      if (run.CompanyIntegrationID && this.knownFlatFileIntegrationIDs.Has(run.CompanyIntegrationID)) {
        return true;
      }
      const typeLower = (run.IntegrationType ?? '').trim().toLowerCase();
      return typeLower === 'flat file import';
    };
    const filtered = companyIntegrationID
      ? runs.filter(
          run =>
            Boolean(run.CompanyIntegrationID) &&
            UUIDsEqual(run.CompanyIntegrationID, companyIntegrationID)
        )
      : runs.filter(isFlatFileRun);
    return filtered.map(run => ({
      RunID: run.RunID,
      CompanyIntegrationID: run.CompanyIntegrationID,
      IntegrationName: run.IntegrationName,
      Status: run.Status,
      StatusColor: mapActivityColor(run.Status, run.StatusColor),
      TotalRecords: run.TotalRecords,
      RelativeTime: run.RelativeTime,
      RunByUser: run.RunByUser,
      CanRetry: isFlatFileRun(run) && IsRetryableFlatFileRunStatus(run.Status),
    }));
  };

  public readonly PreviewImportCallback: FlatFilePreviewExecutor = async request => {
    if (this.PreviewImportFn) {
      return this.PreviewImportFn(request);
    }
    return this.dataService.PreviewFlatFileImport(request, this.ProviderToUse);
  };

  public readonly ExecuteImportCallback: FlatFileImportExecutor = async request => {
    if (this.ExecuteImportFn) {
      return this.ExecuteImportFn(request);
    }
    return this.dataService.RunFlatFileImport(request, this.ProviderToUse);
  };

  override ngOnInit(): void {
    super.ngOnInit();
    this.NotifyLoadComplete();
  }

  ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Flat File Import';
  }

  override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-file-import';
  }

  public OnWizardStateChanged(snapshot: FlatFileWizardStateSnapshot): void {
    this.lastStateSnapshot = snapshot;
    this.emitAgentContext();
  }

  public OnImportCompleted(_outcome: FlatFileImportExecutionOutcome): void {
    this.emitAgentContext();
  }

  private emitAgentContext(): void {
    if (!this.navigationService) return;
    const state = this.lastStateSnapshot;
    const context = BuildFlatFileImportAgentContext({
      IsLoading: state?.IsLoading ?? false,
      CurrentStep: state?.CurrentStep ?? 1,
      SelectedIntegrationName: state?.SelectedIntegrationName ?? null,
      UploadedFileNames: state?.UploadedFileNames ?? [],
      TargetEntityNames: state?.TargetEntityNames ?? [],
      MatchedSavedLayoutName: state?.MatchedSavedLayoutName ?? null,
      PlannedRecordCount: state?.PlannedRecordCount ?? 0,
      ValidationErrorCount: state?.ValidationErrorCount ?? 0,
      ValidationWarningCount: state?.ValidationWarningCount ?? 0,
      RecentRunCount: state?.RecentRunCount ?? 0,
    });
    this.navigationService.SetAgentContext(this, context);
  }

  /** Registers read-only navigation/refresh tools; live imports remain strictly user-driven. */
  private registerAgentTools(): void {
    if (!this.navigationService) return;
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchIntegrationSurface',
        Description:
          'Switch to a different Integration surface. Valid surfaces: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.',
        ParameterSchema: { type: 'object', properties: { surface: { type: 'string' } }, required: ['surface'] },
        Handler: async (params: Record<string, unknown>) => this.toolSwitchSurface(params),
      },
      {
        Name: 'RefreshImportHistory',
        Description: 'Reload the recent flat-file import run history.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          if (this.Widget) {
            await this.Widget.RefreshHistory();
          }
          return { Success: true };
        },
      },
    ]);
  }

  private async toolSwitchSurface(params: Record<string, unknown>): Promise<AgentToolResult> {
    const surface = ResolveIntegrationSurface(params['surface']);
    if (!surface) {
      return {
        Success: false,
        ErrorMessage:
          'Invalid surface. Expected one of: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.',
      };
    }
    const tabId = await this.navigationService.OpenNavItemByName(
      NavLabelForSurface(surface),
      surface === 'ConnectorAnalytics' ? { queryParams: { view: 'telemetry' } } : undefined
    );
    return tabId ? { Success: true } : { Success: false, ErrorMessage: `Could not open the "${surface}" surface.` };
  }
}

function mapActivityColor(
  status: string,
  color: 'amber' | 'green' | 'red' | 'gray'
): FlatFileRecentRunSummary['StatusColor'] {
  const lower = status.trim().toLowerCase();
  if (lower.includes('progress') || lower.includes('running')) return 'info';
  if (color === 'green') return 'success';
  if (color === 'red') return 'error';
  if (color === 'amber') return 'warning';
  return 'muted';
}

/** Tree-shaking prevention loader for IntegrationFlatFileImport @RegisterClass registration. */
export function LoadFlatFileImportWizardComponent(): void {
  // Importing this module causes @RegisterClass(BaseResourceComponent, 'IntegrationFlatFileImport') to execute.
}
