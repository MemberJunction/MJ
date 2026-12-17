import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { UserHasNavItemAuthorization } from '@memberjunction/ng-base-application';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    HealthObservatoryService,
    ObservatoryMinuteSeriesModel,
    OtelStatusModel,
    RingBufferEventSummaryModel,
} from '../../HealthObservatory/services/health-observatory.service';
import { ADMIN_APPLICATION_ID } from '../admin-constants';

export const ADMIN_RUNTIME_TELEMETRY_WIDGET_CLASS = 'AdminRuntimeTelemetryWidget';

interface TelemetryChartPoint {
    label: string;
    requests: number;
    latencyMs: number;
}

/**
 * Compiled Angular `BaseDashboardPart` widget rendering live runtime telemetry
 * (requests/min and latency from the local ring buffer & OTLP spine).
 * Reusable on Admin Overview, Home, and any custom dashboard.
 */
@RegisterClass(BaseDashboardPart, 'AdminRuntimeTelemetryWidget')
@Component({
    standalone: true,
    selector: 'mj-admin-runtime-telemetry-widget',
    templateUrl: './admin-runtime-telemetry-widget.component.html',
    styleUrls: ['./admin-runtime-telemetry-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CommonModule],
})
export class AdminRuntimeTelemetryWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        ADMIN_RUNTIME_TELEMETRY_WIDGET_CLASS,
        {
            Title: 'Live Runtime Telemetry (24h Ring Buffer)',
            Description: 'Live server request volume and latency from the in-process ring buffer and OpenTelemetry spine.',
            Icon: 'fa-solid fa-wave-square',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
            Properties: [],
            SettingsSchema: {
                type: 'object',
                title: 'Runtime Telemetry Settings',
                properties: {},
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public Points: TelemetryChartPoint[] = [];
    public OtelStatus: OtelStatusModel | null = null;
    public TotalOps = 0;

    private readonly observatory = inject(HealthObservatoryService);
    private readonly navigationService = inject(NavigationService, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get IsAuthorized(): boolean {
        return (
            UserHasNavItemAuthorization('Admin: Overview', this.ProviderToUse) ||
            UserHasNavItemAuthorization('Admin: System & Dev', this.ProviderToUse)
        );
    }

    public get SubtitleText(): string {
        if (this.OtelStatus?.enabled) {
            return `In-process ring buffer (${this.TotalOps} ops) · OTLP Spine Active`;
        }
        return `In-process ring buffer (${this.TotalOps} ops) · Local-first telemetry`;
    }

    /** Left Y-axis upper bound (Requests / bucket). */
    public get MaxRequestsY(): number {
        const raw = Math.max(4, ...this.Points.map((p) => p.requests));
        const step = raw <= 20 ? 4 : 20;
        return Math.ceil(raw / step) * step;
    }

    /** Right Y-axis upper bound (Avg Latency in ms). */
    public get MaxLatencyY(): number {
        const raw = Math.max(20, ...this.Points.map((p) => p.latencyMs));
        const step = raw <= 100 ? 20 : 100;
        return Math.ceil(raw / step) * step;
    }

    public get RequestYTicks(): Array<{ value: number; y: number }> {
        const max = this.MaxRequestsY;
        const padT = 14;
        const plotH = 142;
        return [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
            value: Math.round(max * frac),
            y: Number((padT + plotH * (1 - frac)).toFixed(1)),
        }));
    }

    public get LatencyYTicks(): Array<{ value: number; y: number }> {
        const max = this.MaxLatencyY;
        const padT = 14;
        const plotH = 142;
        return [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
            value: Math.round(max * frac),
            y: Number((padT + plotH * (1 - frac)).toFixed(1)),
        }));
    }

    public get XTicks(): Array<{ label: string; x: number }> {
        const pts = this.Points;
        if (pts.length === 0) return [];
        const padL = 36;
        const plotW = 508;
        const step = Math.max(1, Math.floor((pts.length - 1) / 5));
        const out: Array<{ label: string; x: number }> = [];
        for (let i = 0; i < pts.length; i += step) {
            const x = pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW;
            out.push({ label: pts[i].label, x: Number(x.toFixed(1)) });
        }
        const last = pts.length - 1;
        if (out.length === 0 || out[out.length - 1].label !== pts[last].label) {
            out.push({ label: pts[last].label, x: padL + plotW });
        }
        return out;
    }

    public get RequestsLinePath(): string {
        return this.buildLinePath((p) => p.requests, this.MaxRequestsY);
    }

    public get RequestsAreaPath(): string {
        return this.buildAreaPath((p) => p.requests, this.MaxRequestsY);
    }

    public get LatencyLinePath(): string {
        return this.buildLinePath((p) => p.latencyMs, this.MaxLatencyY);
    }

    public get LatencyAreaPath(): string {
        return this.buildAreaPath((p) => p.latencyMs, this.MaxLatencyY);
    }

    protected override initialize(): void {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.Points = [];
            this.OtelStatus = null;
            this.TotalOps = 0;
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public async loadContent(): Promise<void> {
        if (!this.IsAuthorized) {
            this.IsLoading = false;
            this.Points = [];
            this.OtelStatus = null;
            this.TotalOps = 0;
            this.ErrorMessage = 'You do not have permission to view this widget.';
            this.cdr.markForCheck();
            return;
        }
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const [series, events, otel] = await Promise.all([
                this.observatory.GetObservatoryMinuteSeries('All').catch(() => null),
                this.observatory.GetRecentRingBufferEvents(100, 'All').catch(() => [] as RingBufferEventSummaryModel[]),
                this.observatory.GetOtelStatus().catch(() => null),
            ]);
            this.OtelStatus = otel;
            this.Points = this.buildPoints(series, events);
            this.TotalOps = events.length || (series?.countBuckets?.reduce((s, b) => s + b.count, 0) ?? 0);
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OpenTelemetry(): void {
        void this.navigationService?.SwitchToApp(ADMIN_APPLICATION_ID, 'System & Dev', { section: 'telemetry' });
    }

    private buildPoints(
        series: ObservatoryMinuteSeriesModel | null,
        events: RingBufferEventSummaryModel[],
    ): TelemetryChartPoint[] {
        const buckets = series?.countBuckets ?? [];
        if (buckets.length >= 2) {
            const recent = buckets.slice(-12);
            return recent.map((b, idx) => {
                const d = new Date(b.bucketStartIso);
                const lbl = idx === recent.length - 1
                    ? 'Now'
                    : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                const avgMs = b.count > 0 ? b.totalElapsedMs / b.count : 0;
                return { label: lbl, requests: b.count, latencyMs: Number(avgMs.toFixed(1)) };
            });
        }

        // Fall back to bucketing recent ring-buffer events into 7 chronological slices
        const sliceCount = 7;
        const labels = ['-6m', '-5m', '-4m', '-3m', '-2m', '-1m', 'Now'];
        if (events.length === 0) {
            return labels.map((label) => ({ label, requests: 0, latencyMs: 0 }));
        }
        const sorted = [...events].reverse();
        const perBucket = Math.max(1, Math.ceil(sorted.length / sliceCount));
        const out: TelemetryChartPoint[] = [];
        for (let i = 0; i < sliceCount; i++) {
            const chunk = sorted.slice(i * perBucket, (i + 1) * perBucket);
            const avgLat =
                chunk.length > 0
                    ? chunk.reduce((sum, e) => sum + (e.elapsedMs ?? 0), 0) / chunk.length
                    : 0;
            out.push({
                label: labels[i],
                requests: chunk.length,
                latencyMs: Number(avgLat.toFixed(1)),
            });
        }
        return out;
    }

    private buildCoords(pick: (p: TelemetryChartPoint) => number, maxY: number): Array<{ x: number; y: number }> {
        const pts = this.Points;
        if (pts.length === 0) return [];
        const padL = 36;
        const padT = 14;
        const plotW = 508;
        const plotH = 142;
        const max = Math.max(1, maxY);
        return pts.map((pt, i) => {
            const x = pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW;
            const y = padT + plotH * (1 - pick(pt) / max);
            return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
        });
    }

    private buildLinePath(pick: (p: TelemetryChartPoint) => number, maxY: number): string {
        const pts = this.buildCoords(pick, maxY);
        if (pts.length === 0) return '';
        return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
    }

    private buildAreaPath(pick: (p: TelemetryChartPoint) => number, maxY: number): string {
        const pts = this.buildCoords(pick, maxY);
        if (pts.length === 0) return '';
        const baseY = 156;
        const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
        return `${line} L${pts[pts.length - 1].x} ${baseY} L${pts[0].x} ${baseY} Z`;
    }
}

/** Retains `AdminRuntimeTelemetryWidgetComponent` against bundler tree-shaking. */
export function LoadAdminRuntimeTelemetryWidget(): void {
    void AdminRuntimeTelemetryWidgetComponent;
}
