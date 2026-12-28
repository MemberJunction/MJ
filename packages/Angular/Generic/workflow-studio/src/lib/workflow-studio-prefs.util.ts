import { UserInfoEngine } from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';
import type { FlowRoutingStyle } from '@memberjunction/ng-flow-editor';

export const WORKFLOW_STUDIO_PREFS_KEY = 'mj.workflowStudio.prefs.v1';

export type WorkflowStudioMode = 'simple' | 'pro';

export interface WorkflowStudioViewPrefs {
    ShowControls?: boolean;
    ShowMinimap?: boolean;
    RoutingStyle?: FlowRoutingStyle;
    Mode?: WorkflowStudioMode;
    DrawerWidthPct?: number;
}

/** Minimum right-drawer width percentage so Step Inspector and Test Run JSON payloads stay legible. */
const MIN_DRAWER_WIDTH_PCT = 24;
/** Maximum right-drawer width percentage so the Foblex workflow canvas remains unobstructed. */
const MAX_DRAWER_WIDTH_PCT = 56;

export function ClampStudioDrawerWidth(value: number): number {
    return Math.min(MAX_DRAWER_WIDTH_PCT, Math.max(MIN_DRAWER_WIDTH_PCT, Math.round(value)));
}

export function LoadWorkflowStudioPrefs(): WorkflowStudioViewPrefs {
    try {
        const raw = UserInfoEngine.Instance.GetSetting(WORKFLOW_STUDIO_PREFS_KEY);
        if (!raw) return {};
        const parsed = SafeJSONParse<Record<string, unknown>>(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const prefs: WorkflowStudioViewPrefs = {};
        if (typeof parsed['ShowControls'] === 'boolean') prefs.ShowControls = parsed['ShowControls'];
        if (typeof parsed['ShowMinimap'] === 'boolean') prefs.ShowMinimap = parsed['ShowMinimap'];
        if (parsed['RoutingStyle'] === 'orthogonal' || parsed['RoutingStyle'] === 'curved') {
            prefs.RoutingStyle = parsed['RoutingStyle'];
        }
        if (parsed['Mode'] === 'simple' || parsed['Mode'] === 'pro') {
            prefs.Mode = parsed['Mode'];
        }
        if (typeof parsed['DrawerWidthPct'] === 'number' && Number.isFinite(parsed['DrawerWidthPct'])) {
            prefs.DrawerWidthPct = ClampStudioDrawerWidth(parsed['DrawerWidthPct']);
        }
        return prefs;
    } catch {
        return {};
    }
}

export function SaveWorkflowStudioPrefs(prefs: WorkflowStudioViewPrefs): void {
    try {
        UserInfoEngine.Instance.SetSettingDebounced(WORKFLOW_STUDIO_PREFS_KEY, JSON.stringify(prefs));
    } catch {
        // Engine may not be bootstrapped in isolated DOM tests.
    }
}
