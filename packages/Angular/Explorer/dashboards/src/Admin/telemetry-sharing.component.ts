import { AfterViewInit, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import {
    ResourceData,
    TelemetryGetConsentOperation,
    TelemetrySetConsentOperation,
    type TelemetryConsentOutput,
    type TelemetryConsentTier,
} from '@memberjunction/core-entities';
import { HealthObservatoryService, type ShareLayerPreviewModel } from '../HealthObservatory/services/health-observatory.service';

/** One consent tier as the page shows it. */
export interface TelemetryTierOption {
    Value: TelemetryConsentTier;
    Label: string;
    Description: string;
}

/** One section of the preview package and its row count. */
export interface TelemetryPreviewSection {
    Name: string;
    Count: number;
}

const TIER_OPTIONS: TelemetryTierOption[] = [
    { Value: 'Off', Label: 'Off', Description: 'Nothing is sent.' },
    { Value: 'HealthOnly', Label: 'Health only', Description: 'Daily health signal counts.' },
    { Value: 'HealthAndAggregatedUsage', Label: 'Health and aggregated usage', Description: 'Health, daily usage counts and connector runs.' },
    { Value: 'HealthAndMetadataEvents', Label: 'Health and metadata events', Description: 'All of the above with hourly usage buckets.' },
];

/**
 * Admin > Monitoring > Telemetry sharing. Shows what this install shares with MemberJunction,
 * lets an admin select the consent tier, and previews the package the next send would send.
 *
 * SAFETY BOUNDARY: the agent can read the consent state and reload it. It cannot change the
 * tier, save, or build a preview. Only the user changes consent, from this page.
 */
@RegisterClass(BaseResourceComponent, 'TelemetrySharingResource')
@Component({
    standalone: false,
    selector: 'mj-telemetry-sharing',
    templateUrl: './telemetry-sharing.component.html',
    styleUrls: ['./telemetry-sharing.component.css'],
})
export class TelemetrySharingComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    public readonly Tiers = TIER_OPTIONS;
    public Consent: TelemetryConsentOutput | null = null;
    public SelectedTier: TelemetryConsentTier = 'Off';
    public IsLoading = false;
    public IsSaving = false;
    public IsPreviewing = false;
    public Preview: ShareLayerPreviewModel | null = null;
    public PreviewSections: TelemetryPreviewSection[] = [];
    public ErrorMessage: string | null = null;
    public CopyState: 'idle' | 'copied' | 'failed' = 'idle';

    private readonly previewService = inject(HealthObservatoryService);
    private readonly cdr = inject(ChangeDetectorRef, { optional: true });
    private isDestroyed = false;
    private loadNotified = false;
    /** Counts preview requests; a result whose request is no longer the latest is dropped. */
    private previewRequest = 0;

    /** True when MJ Central sets the tier of this install. */
    public get IsManaged(): boolean {
        return this.Consent?.ManagedByEnvironment ?? false;
    }

    /** True when the selected tier can be saved. */
    public get CanSave(): boolean {
        return this.Consent != null && !this.IsSaving && !this.IsManaged && this.SelectedTier !== this.Consent.ConsentTier;
    }

    /** True when a tier other than Off is saved but this server does not run scheduled jobs. */
    public get ShowSchedulerWarning(): boolean {
        return this.Consent != null && this.Consent.ConsentTier !== 'Off' && !this.Consent.SchedulerRunning;
    }

    /** True when a preview can be built for the selected tier. */
    public get CanPreview(): boolean {
        return this.SelectedTier !== 'Off' && !this.IsPreviewing;
    }

    ngOnInit(): void {
        super.ngOnInit();
        void this.loadConsent();
    }

    ngAfterViewInit(): void {
        this.registerAgentTools();
        this.publishAgentContext();
    }

    ngOnDestroy(): void {
        super.ngOnDestroy();
        this.isDestroyed = true;
    }

    public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Telemetry sharing';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-share-nodes';
    }

    /** Reloads the consent state from the server. */
    public async Refresh(): Promise<void> {
        await this.loadConsent();
    }

    /** Selects a tier in the form. Nothing is saved until Save. */
    public SelectTier(tier: TelemetryConsentTier): void {
        if (this.IsManaged || tier === this.SelectedTier) return;
        this.SelectedTier = tier;
        this.clearPreview();
        this.publishAgentContext();
    }

    /** Saves the selected tier and shows the new consent state. */
    public async Save(): Promise<void> {
        if (!this.CanSave) return;
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.render();
        const result = await new TelemetrySetConsentOperation().Execute({ ConsentTier: this.SelectedTier }, { provider: this.ProviderToUse });
        if (this.isDestroyed) return;
        this.IsSaving = false;
        if (result.Success && result.Output) {
            this.applyConsent(result.Output);
        } else {
            this.ErrorMessage = result.ErrorMessage ?? 'The consent tier was not saved.';
        }
        this.publishAgentContext();
        this.render();
    }

    /**
     * Builds the package the next send would send at the selected tier. A result that arrives after
     * another tier is selected is dropped, so the page never shows a preview of a different tier.
     */
    public async BuildPreview(): Promise<void> {
        if (!this.CanPreview) return;
        const request = ++this.previewRequest;
        this.IsPreviewing = true;
        this.ErrorMessage = null;
        this.CopyState = 'idle';
        this.render();
        try {
            const preview = await this.previewService.PreviewSharePackage(this.SelectedTier, this.ProviderToUse);
            if (!this.isCurrentPreview(request)) return;
            this.Preview = preview;
            this.PreviewSections = Object.entries(preview.sectionRowCounts).map(([Name, Count]) => ({ Name, Count }));
        } catch (error) {
            if (!this.isCurrentPreview(request)) return;
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        }
        this.IsPreviewing = false;
        this.publishAgentContext();
        this.render();
    }

    /** Copies the preview JSON to the clipboard. */
    public async CopyPreview(): Promise<void> {
        if (!this.Preview) return;
        try {
            await navigator.clipboard.writeText(this.Preview.payloadJson);
            this.CopyState = 'copied';
        } catch {
            this.CopyState = 'failed';
        }
        this.render();
    }

    /** Loads the consent state. Ends the loading state and shows the error when the call fails or throws. */
    private async loadConsent(): Promise<void> {
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.publishAgentContext();
        this.render();
        try {
            const result = await new TelemetryGetConsentOperation().Execute({}, { provider: this.ProviderToUse });
            if (this.isDestroyed) return;
            if (result.Success && result.Output) {
                this.applyConsent(result.Output);
            } else {
                this.ErrorMessage = result.ErrorMessage ?? 'The consent state was not loaded.';
            }
        } catch (error) {
            if (this.isDestroyed) return;
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        }
        this.IsLoading = false;
        this.notifyFirstLoad();
        this.publishAgentContext();
        this.render();
    }

    private applyConsent(consent: TelemetryConsentOutput): void {
        this.Consent = consent;
        this.SelectedTier = consent.ConsentTier;
        this.clearPreview();
    }

    /** Removes the preview and drops any preview request still running. */
    private clearPreview(): void {
        this.previewRequest++;
        this.IsPreviewing = false;
        this.Preview = null;
        this.PreviewSections = [];
        this.CopyState = 'idle';
    }

    /** True when the component is alive and `request` is the latest preview request. */
    private isCurrentPreview(request: number): boolean {
        return !this.isDestroyed && request === this.previewRequest;
    }

    private notifyFirstLoad(): void {
        if (this.loadNotified) return;
        this.loadNotified = true;
        this.NotifyLoadComplete();
    }

    private render(): void {
        this.cdr?.markForCheck();
    }

    private publishAgentContext(): void {
        this.navigationService.SetAgentContext(this, {
            Surface: 'TelemetrySharing',
            ConsentTier: this.Consent?.ConsentTier ?? null,
            SelectedTier: this.SelectedTier,
            ManagedByEnvironment: this.IsManaged,
            SchedulerRunning: this.Consent?.SchedulerRunning ?? null,
            KeyRegistered: this.Consent?.KeyRegistered ?? null,
            PendingCount: this.Consent?.PendingCount ?? null,
            DeadLetterCount: this.Consent?.DeadLetterCount ?? null,
            IsLoading: this.IsLoading,
        });
    }

    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'RefreshTelemetrySharing',
                Description: 'Reloads the telemetry consent state of this install. Read-only: it does not change the tier.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.Refresh();
                    return { Success: this.ErrorMessage == null, ErrorMessage: this.ErrorMessage ?? undefined };
                },
            },
        ]);
    }
}
