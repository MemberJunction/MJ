/**
 * @fileoverview Pure parser, deduplicator, and mobile navigation target resolver for
 * `MJ: Conversation Details.ActionableCommands` (`@memberjunction/ai-core-plus`).
 *
 * Kept free of React Native imports so command parsing, artifact deduplication, and
 * route resolution are unit-testable directly without mounting RN views.
 */

import { CompositeKey, Metadata } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type {
    ActionableCommand,
    ComposeEmailCommand,
    OpenResourceCommand,
    OpenURLCommand,
    ResourceType,
} from '@memberjunction/ai-core-plus';
import type { ConversationMessageArtifactRef } from '@/data/services/artifacts';

/** Icon key in `@/components/Icon` suited for a command chip. */
export type ActionableCommandIconName =
    | 'Database'
    | 'FileText'
    | 'Sparkle'
    | 'Grid'
    | 'ExternalLink'
    | 'Inbox'
    | 'ChevronRight';

/** Visual emphasis variant for an actionable command button. */
export type ActionableCommandVariant = 'primary' | 'outline' | 'secondary';

/** Resolved mobile action when the user taps an {@link ActionableCommand}. */
export type MobileCommandActionTarget =
    | {
          readonly Kind: 'route';
          readonly Pathname:
              | '/explorer/view/[id]'
              | '/explorer/record/[id]'
              | '/explorer/query/[id]'
              | '/explorer/dashboard/[id]'
              | '/explorer/views'
              | '/explorer/entities'
              | '/explorer/queries'
              | '/explorer/dashboards'
              | '/explorer'
              | '/apps/[appId]'
              | '/artifact/[id]';
          readonly Params?: Record<string, string>;
      }
    | {
          readonly Kind: 'artifact';
          readonly ArtifactID: string;
          readonly ArtifactVersionID?: string | null;
          readonly Source: 'artifact' | 'conversation-artifact';
      }
    | {
          readonly Kind: 'url';
          readonly Url: string;
      }
    | {
          readonly Kind: 'mailto';
          readonly Url: string;
      }
    | {
          readonly Kind: 'unsupported';
          readonly Reason: string;
      };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Resource types whose `open:resource` command duplicates an inline artifact card. */
const ARTIFACT_RESOURCE_TYPES = new Set(['artifact', 'file']);

/** Fallback resource types that occasionally mirror an attached artifact by exact ID/name. */
const FALLBACK_ARTIFACT_RESOURCE_TYPES = new Set(['report', 'dashboard']);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidActionableCommand(value: unknown): value is ActionableCommand {
    if (!isRecord(value)) return false;
    const type = value['type'];
    const label = value['label'] ?? value['Label'];
    return typeof type === 'string' && type.trim().length > 0 && typeof label === 'string' && label.trim().length > 0;
}

function matchesAttachedArtifact(
    resourceId: string | undefined,
    artifacts: readonly ConversationMessageArtifactRef[],
    suppressNonUuidPlaceholder: boolean,
): boolean {
    const trimmed = (resourceId ?? '').trim();
    if (!trimmed) {
        return true;
    }
    const lower = trimmed.toLowerCase();
    for (const art of artifacts) {
        if (UUIDsEqual(art.ArtifactID, trimmed)) return true;
        if (art.ArtifactVersionID && UUIDsEqual(art.ArtifactVersionID, trimmed)) return true;
        if (art.Name.trim().toLowerCase() === lower) return true;
    }
    return suppressNonUuidPlaceholder && !UUID_PATTERN.test(trimmed);
}

/**
 * Parses `MJ: Conversation Details.ActionableCommands` JSON and removes redundant
 * `open:resource` buttons that duplicate an inline artifact card already shown on the
 * same message (mirroring MJ Explorer's `FilterRedundantArtifactCommands`).
 *
 * Navigation commands (`View`, `Record`, `Query`, `Dashboard`, `App`, `NavItem`,
 * `open:url`, `compose:email`) are always preserved.
 */
export function ParseAndFilterActionableCommands(
    rawJson: string | null | undefined,
    attachedArtifacts: readonly ConversationMessageArtifactRef[] = [],
): ActionableCommand[] {
    if (!rawJson || !rawJson.trim()) {
        return [];
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return [];
    }
    if (!Array.isArray(parsed)) {
        return [];
    }

    const valid = parsed.filter(isValidActionableCommand);
    if (attachedArtifacts.length === 0) {
        return valid;
    }

    return valid.filter((cmd) => {
        if (cmd.type !== 'open:resource') {
            return true;
        }
        const resourceCmd = cmd as OpenResourceCommand;
        const rt = (resourceCmd.resourceType ?? '').trim().toLowerCase();
        if (ARTIFACT_RESOURCE_TYPES.has(rt)) {
            return !matchesAttachedArtifact(resourceCmd.resourceId, attachedArtifacts, true);
        }
        if (FALLBACK_ARTIFACT_RESOURCE_TYPES.has(rt)) {
            return !matchesAttachedArtifact(resourceCmd.resourceId, attachedArtifacts, false);
        }
        return true;
    });
}

/** Returns the display label for an {@link ActionableCommand}. */
export function GetActionableCommandLabel(command: ActionableCommand): string {
    if (command.type === 'start:tour') {
        return command.Label?.trim() || command.label?.trim() || 'Start Tour';
    }
    return command.label?.trim() || 'Open';
}

/** Returns a short subtitle/recipient hint for `compose:email` (matching web security invariant). */
export function GetComposeEmailRecipientsHint(command: ActionableCommand): string | null {
    if (command.type !== 'compose:email') {
        return null;
    }
    const emailCmd = command as ComposeEmailCommand;
    const to = (emailCmd.to ?? []).map((r) => r.trim()).filter(Boolean);
    const cc = (emailCmd.cc ?? []).map((r) => r.trim()).filter(Boolean);
    const bcc = (emailCmd.bcc ?? []).map((r) => r.trim()).filter(Boolean);
    if (to.length === 0 && cc.length === 0 && bcc.length === 0) {
        return "No recipient — you'll add one";
    }
    const parts: string[] = [];
    if (to.length > 0) parts.push(`To ${to.join(', ')}`);
    if (cc.length > 0) parts.push(`Cc ${cc.join(', ')}`);
    if (bcc.length > 0) parts.push(`Bcc ${bcc.join(', ')}`);
    return parts.join(' · ');
}

/** Picks an icon key in `@/components/Icon` for a command. */
export function GetActionableCommandIcon(command: ActionableCommand): ActionableCommandIconName {
    if (command.type === 'open:url') return 'ExternalLink';
    if (command.type === 'compose:email') return 'Inbox';
    if (command.type === 'open:resource') {
        switch ((command as OpenResourceCommand).resourceType) {
            case 'View':
            case 'Dashboard':
                return 'Sparkle';
            case 'Record':
            case 'Form':
                return 'Database';
            case 'Query':
            case 'App':
            case 'NavItem':
                return 'Grid';
            case 'Artifact':
            case 'File':
            case 'Report':
                return 'FileText';
            default:
                return 'ChevronRight';
        }
    }
    return 'ChevronRight';
}

/** Picks the button visual variant for a command. */
export function GetActionableCommandVariant(command: ActionableCommand): ActionableCommandVariant {
    if (command.type === 'open:resource' || command.type === 'compose:email') {
        return 'primary';
    }
    if (command.type === 'open:url') {
        return 'outline';
    }
    return 'secondary';
}

/** Validates that a URL uses an allowed external scheme (`http:` or `https:`). */
export function IsSafeExternalUrl(rawUrl: string | null | undefined): boolean {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed) return false;
    return /^https?:\/\/.+/i.test(trimmed);
}

/** Builds a `mailto:` URL for a `compose:email` command, encoding every recipient to prevent header injection. */
function buildMailtoUrl(cmd: ComposeEmailCommand): string {
    const to = (cmd.to ?? [])
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => encodeURIComponent(r))
        .join(',');
    const params: string[] = [];
    const cc = (cmd.cc ?? []).map((r) => r.trim()).filter(Boolean).join(',');
    const bcc = (cmd.bcc ?? []).map((r) => r.trim()).filter(Boolean).join(',');
    if (cc) params.push(`cc=${encodeURIComponent(cc)}`);
    if (bcc) params.push(`bcc=${encodeURIComponent(bcc)}`);
    if (cmd.subject?.trim()) params.push(`subject=${encodeURIComponent(cmd.subject.trim())}`);
    if (cmd.body?.trim()) params.push(`body=${encodeURIComponent(cmd.body.trim())}`);
    const query = params.length > 0 ? `?${params.join('&')}` : '';
    return `mailto:${to}${query}`;
}

/** Resolves a `Record` command's compact URL key from `keys` or `resourceId`. */
function resolveRecordIdParam(cmd: OpenResourceCommand, entityName: string): string | null {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const entityInfo = md.EntityByName(entityName);
    if (cmd.keys && Object.keys(cmd.keys).length > 0) {
        if (entityInfo) {
            const key = CompositeKey.FromEntityRecord(entityInfo, cmd.keys);
            const seg = key.ToCompactURLSegment();
            if (seg) return seg;
        }
        const validEntries = Object.entries(cmd.keys).filter(
            ([, v]) => v !== null && v !== undefined && String(v).trim().length > 0,
        );
        if (validEntries.length === 1) {
            return String(validEntries[0][1]).trim();
        }
        if (validEntries.length > 1) {
            return validEntries.map(([k, v]) => `${k}|${String(v).trim()}`).join('||');
        }
    }
    const rawId = cmd.resourceId?.trim();
    if (!rawId) return null;
    if (entityInfo) {
        return CompositeKey.FromURLSegment(entityInfo, rawId).ToCompactURLSegment() || rawId;
    }
    return rawId;
}

/** Resolves an `App` or `NavItem` command to an app shell route or Data Explorer fallback. */
function resolveAppOrNavItemTarget(cmd: OpenResourceCommand): MobileCommandActionTarget {
    const rawTarget = (
        cmd.resourceId ||
        (typeof cmd.parameters?.['appName'] === 'string' ? cmd.parameters['appName'] : '') ||
        (typeof cmd.parameters?.['appId'] === 'string' ? cmd.parameters['appId'] : '') ||
        ''
    ).trim();
    const navItem = (
        (typeof cmd.parameters?.['navItemName'] === 'string' ? cmd.parameters['navItemName'] : '') ||
        (typeof cmd.parameters?.['navItem'] === 'string' ? cmd.parameters['navItem'] : '') ||
        (cmd.resourceType === 'NavItem' ? cmd.resourceId ?? '' : '')
    ).trim();

    // Direct Data Explorer shortcut when a viewId is supplied in parameters.
    const paramViewId =
        typeof cmd.parameters?.['viewId'] === 'string' ? cmd.parameters['viewId'].trim() : '';
    if (paramViewId) {
        return {
            Kind: 'route',
            Pathname: '/explorer/view/[id]',
            Params: { id: paramViewId },
        };
    }

    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const apps = md.Applications ?? [];
    const normalizedTarget = rawTarget.toLowerCase().replace(/[-_]+/g, ' ');
    const matchedApp = apps.find(
        (a) =>
            UUIDsEqual(a.ID, rawTarget) ||
            a.Name.trim().toLowerCase() === normalizedTarget ||
            a.Name.trim().toLowerCase().replace(/\s+/g, '-') === rawTarget.toLowerCase(),
    );

    if (matchedApp) {
        return {
            Kind: 'route',
            Pathname: '/apps/[appId]',
            Params: {
                appId: matchedApp.ID,
                ...(navItem ? { navItem } : {}),
            },
        };
    }

    // Fallback routes when Data Explorer nav items are requested by name without an App ID.
    const navLower = navItem.toLowerCase();
    if (navLower === 'views' || normalizedTarget === 'views') {
        return { Kind: 'route', Pathname: '/explorer/views' };
    }
    if (navLower === 'queries' || normalizedTarget === 'queries') {
        return { Kind: 'route', Pathname: '/explorer/queries' };
    }
    if (navLower === 'dashboards' || normalizedTarget === 'dashboards') {
        return { Kind: 'route', Pathname: '/explorer/dashboards' };
    }
    if (normalizedTarget.includes('data explorer') || navLower === 'data') {
        return { Kind: 'route', Pathname: '/explorer' };
    }

    return {
        Kind: 'unsupported',
        Reason: `"${GetActionableCommandLabel(cmd)}" opens in MJ Explorer on desktop.`,
    };
}

/**
 * Resolves an {@link ActionableCommand} into a concrete mobile navigation target.
 */
export function ResolveMobileActionableCommandTarget(command: ActionableCommand): MobileCommandActionTarget {
    if (command.type === 'open:url') {
        const urlCmd = command as OpenURLCommand;
        if (!IsSafeExternalUrl(urlCmd.url)) {
            return { Kind: 'unsupported', Reason: 'This link uses an unsupported URL scheme.' };
        }
        return { Kind: 'url', Url: urlCmd.url.trim() };
    }

    if (command.type === 'compose:email') {
        return { Kind: 'mailto', Url: buildMailtoUrl(command as ComposeEmailCommand) };
    }

    if (command.type === 'open:resource') {
        const cmd = command as OpenResourceCommand;
        const resourceType: ResourceType = cmd.resourceType;
        const rawId = cmd.resourceId?.trim() ?? '';

        switch (resourceType) {
            case 'View': {
                const viewId =
                    rawId ||
                    (typeof cmd.parameters?.['viewId'] === 'string' ? cmd.parameters['viewId'].trim() : '');
                if (viewId) {
                    return { Kind: 'route', Pathname: '/explorer/view/[id]', Params: { id: viewId } };
                }
                return { Kind: 'route', Pathname: '/explorer/views' };
            }

            case 'Record':
            case 'Form': {
                const entityName =
                    cmd.entityName?.trim() ||
                    (typeof cmd.parameters?.['entityName'] === 'string' ? cmd.parameters['entityName'].trim() : '');
                if (!entityName) {
                    return { Kind: 'unsupported', Reason: 'Missing entity name for record command.' };
                }
                const recordId = resolveRecordIdParam(cmd, entityName);
                if (!recordId) {
                    return { Kind: 'unsupported', Reason: 'Missing record ID for record command.' };
                }
                return {
                    Kind: 'route',
                    Pathname: '/explorer/record/[id]',
                    Params: { id: recordId, entity: entityName },
                };
            }

            case 'Query': {
                const queryId =
                    rawId ||
                    (typeof cmd.parameters?.['queryId'] === 'string' ? cmd.parameters['queryId'].trim() : '');
                if (queryId) {
                    return { Kind: 'route', Pathname: '/explorer/query/[id]', Params: { id: queryId } };
                }
                return { Kind: 'route', Pathname: '/explorer/queries' };
            }

            case 'Dashboard': {
                const dashboardId =
                    rawId ||
                    (typeof cmd.parameters?.['dashboardId'] === 'string' ? cmd.parameters['dashboardId'].trim() : '');
                if (dashboardId) {
                    return { Kind: 'route', Pathname: '/explorer/dashboard/[id]', Params: { id: dashboardId } };
                }
                return { Kind: 'route', Pathname: '/explorer/dashboards' };
            }

            case 'Artifact':
            case 'File': {
                if (rawId) {
                    const versionId =
                        typeof cmd.parameters?.['versionId'] === 'string'
                            ? cmd.parameters['versionId'].trim()
                            : undefined;
                    return {
                        Kind: 'artifact',
                        ArtifactID: rawId,
                        ArtifactVersionID: versionId ?? null,
                        Source: 'artifact',
                    };
                }
                return { Kind: 'unsupported', Reason: 'Missing artifact ID.' };
            }

            case 'App':
            case 'NavItem':
                return resolveAppOrNavItemTarget(cmd);

            default:
                return {
                    Kind: 'unsupported',
                    Reason: `"${GetActionableCommandLabel(cmd)}" is best opened on MJ Explorer desktop.`,
                };
        }
    }

    return {
        Kind: 'unsupported',
        Reason: `"${GetActionableCommandLabel(command)}" is available on MJ Explorer desktop.`,
    };
}
