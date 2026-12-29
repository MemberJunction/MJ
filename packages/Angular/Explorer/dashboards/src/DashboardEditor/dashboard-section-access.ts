import type { IMetadataProvider } from '@memberjunction/core';
import { DashboardEngine } from '@memberjunction/core-entities';
import type { MJDashboardEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

/** Check the engine for the active provider and principal at discovery and again at execution. */
export function CanEditDashboardSections(provider: IMetadataProvider, dashboard: MJDashboardEntity): boolean {
    try {
        const userID = provider.CurrentUser?.ID;
        if (!userID || !dashboard.ID || dashboard.Type !== 'Config') return false;
        const engine = DashboardEngine.Instance;
        if (engine.ProviderToUse !== provider || (engine.ContextUser?.ID && !UUIDsEqual(engine.ContextUser.ID, userID))) {
            return false;
        }
        const permissions = engine.GetDashboardPermissions(dashboard.ID, userID);
        return permissions.CanRead && permissions.CanEdit;
    } catch {
        // An unconfigured engine or a provider being replaced cannot grant edit access.
        return false;
    }
}

/** A cached tab may remain mounted while an ancestor hides it from the user. */
export function IsDashboardSectionVisible(body?: HTMLElement): boolean {
    if (!body?.isConnected || body.closest('[hidden],[inert],[aria-hidden="true" i],[data-mj-agent-exclude]')) return false;
    if (body.checkVisibility) return body.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const view = body.ownerDocument.defaultView;
    if (!view) return false;
    for (let node: HTMLElement | null = body; node; node = node.parentElement) {
        const style = view.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    }
    return true;
}
