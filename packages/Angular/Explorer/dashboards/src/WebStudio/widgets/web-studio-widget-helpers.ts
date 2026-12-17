/**
 * @fileoverview Shared plumbing for the compiled Web Studio Home/Dashboard widgets: resolving a
 * positive-integer "max rows" setting (user settings → panel props → input) and opening a Web Studio
 * section through the three host seams (dashboard viewer → widget host → Explorer navigation).
 */
import { CompositeKey } from '@memberjunction/core';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import type { BaseDashboardPart } from '@memberjunction/ng-dashboard-viewer';
import type { ApplicationManager } from '@memberjunction/ng-base-application';
import type { NavigationService } from '@memberjunction/ng-shared';

/** Application name of the Web Studio app (`metadata/applications/.web-studio-application.json`). */
export const WEB_STUDIO_APP_NAME = 'Web Studio';

/** Web Studio nav item labels the widgets deep-link into. */
export type WebStudioSection = 'Pages' | 'Brand Kits' | 'Split Tests' | 'Visitors';

/** MJ core entities behind the widget rows — all keyed by a single `ID` column. */
export type WebStudioRecordEntity = 'MJ: Pages' | 'MJ: Brand Kits' | 'MJ: Split Tests' | 'MJ: Visitors';

/** Where a widget row click should land. */
export interface WebStudioNavTarget {
    /** Web Studio nav item to open. */
    Section: WebStudioSection;
    /**
     * Deep-link query params the section's resource reads (`page`, `panel`, `variant`, `kit`, `test`,
     * `visitor`). A `null` value removes that param from the target tab, so a stale value left by an
     * earlier visit never leaks into this navigation.
     */
    QueryParams: Record<string, string | null>;
    /** Entity of the record behind the row (record-open fallback). */
    EntityName: WebStudioRecordEntity;
    /** Primary key of the record behind the row; null when the row has no record. */
    RecordID: string | null;
}

/** Host seams a widget may have available when a row is clicked. */
export interface WebStudioNavHost {
    Part: BaseDashboardPart;
    HostProps: WidgetHostProps | null;
    Navigation: NavigationService | null;
    AppManager: ApplicationManager | null;
}

type PanelPropValue = JsonObject | string | number | boolean | null;

function asPositiveInt(value: PanelPropValue | undefined): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

/**
 * Resolves a positive-integer widget setting: the user's widget settings win, then the dashboard
 * panel's configured `props`, then the component input.
 */
export function ResolveMaxSetting(part: BaseDashboardPart, hostProps: WidgetHostProps | null, key: string, inputValue: number): number {
    const fromSettings = asPositiveInt(hostProps?.userSettings?.[key] as PanelPropValue | undefined);
    if (fromSettings != null) return fromSettings;
    const panelProps = part.Panel?.config?.['props'];
    if (panelProps && typeof panelProps === 'object' && !Array.isArray(panelProps)) {
        const fromPanel = asPositiveInt((panelProps as Record<string, PanelPropValue>)[key]);
        if (fromPanel != null) return fromPanel;
    }
    return inputValue;
}

/**
 * Opens a Web Studio section for a widget row: an upward `OpenNavItem` request inside the dashboard
 * viewer, else the widget host's record opener, else Explorer navigation to the Web Studio app (or the
 * record itself when the app is not available to this user).
 */
export function OpenInWebStudio(host: WebStudioNavHost, target: WebStudioNavTarget): void {
    if (host.Part.Panel && host.Part.NavigationRequested.observers.length > 0) {
        host.Part.RequestOpenNavItem(target.Section, WEB_STUDIO_APP_NAME, ToStringQueryParams(target.QueryParams));
        return;
    }
    if (host.HostProps?.onOpenRecord && target.RecordID) {
        void host.HostProps.onOpenRecord({
            entityName: target.EntityName,
            primaryKey: [{ fieldName: 'ID', value: target.RecordID }],
            openMode: 'default',
        });
        return;
    }
    if (!host.Navigation) return;
    const app = host.AppManager?.GetAppByName(WEB_STUDIO_APP_NAME);
    if (app) {
        void host.Navigation.SwitchToApp(app.ID, target.Section, target.QueryParams);
        return;
    }
    if (target.RecordID) {
        host.Navigation.OpenEntityRecord(target.EntityName, CompositeKey.FromID(target.RecordID)); // first-pk-ok: MJ core entity union keyed by ID
    }
}

/**
 * Query params for a host contract that only carries strings (`OpenNavItem` requests): a removal
 * (`null`) becomes an empty value, which overwrites the stale param in the merged tab config and
 * which every Web Studio resource reads as absent (`params[x] || null`).
 */
export function ToStringQueryParams(params: Record<string, string | null>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
        result[key] = value ?? '';
    }
    return result;
}

/** Human-readable message for a caught load error. */
export function WidgetErrorMessage(err: Error | string | null | undefined, fallback: string): string {
    if (err instanceof Error) return err.message || fallback;
    return typeof err === 'string' && err ? err : fallback;
}
