import { IMetadataProvider, RunView } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { ApplicationManager } from '@memberjunction/ng-base-application';
import type { NavigationService } from '@memberjunction/ng-shared';

/** Well-known Application ID for Unified Inbox (`metadata/applications/.inbox-application.json`). */
export const INBOX_APPLICATION_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';

const INBOX_THREADS_ENTITY = 'MJ: Inbox Threads';
const INBOX_MESSAGES_ENTITY = 'MJ: Inbox Messages';

/** True when `entityName` is a Unified Inbox thread or message entity. */
export function IsInboxSearchEntity(entityName: string | null | undefined): boolean {
    if (!entityName) return false;
    const normalized = entityName.trim().toLowerCase();
    return normalized === INBOX_THREADS_ENTITY.toLowerCase()
        || normalized === INBOX_MESSAGES_ENTITY.toLowerCase();
}

/**
 * Resolve the Inbox application ID via ApplicationManager when available,
 * falling back to the well-known shipped Application ID.
 */
function resolveInboxAppId(appManager?: ApplicationManager | null): string {
    const byPath = appManager?.GetAppByPath?.('inbox');
    if (byPath?.ID) {
        return byPath.ID;
    }
    const byName = appManager?.GetAppByName?.('Inbox');
    if (byName?.ID) {
        return byName.ID;
    }
    return INBOX_APPLICATION_ID;
}

/** Extract `ThreadID` from opaque search result routing metadata JSON when present. */
function extractThreadIdFromMetadata(rawMetadata?: string): string | null {
    if (!rawMetadata) {
        return null;
    }
    try {
        const parsed = JSON.parse(rawMetadata) as Record<string, unknown>;
        const threadId = parsed['ThreadID'];
        if (typeof threadId === 'string' && threadId.trim().length > 0) {
            return threadId.trim();
        }
    } catch {
        // Ignore malformed metadata and fall back to RunView lookup
    }
    return null;
}

/** Look up an Inbox Message's parent `ThreadID` through the caller's metadata provider (RLS-enforced). */
async function lookupMessageThreadId(
    messageId: string,
    provider?: IMetadataProvider | null
): Promise<string | null> {
    try {
        const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
        const res = await rv.RunView<{ ThreadID?: string | null }>({
            EntityName: INBOX_MESSAGES_ENTITY,
            Fields: ['ThreadID'],
            ExtraFilter: `ID='${EscapeSQLString(messageId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        });
        const threadId = res.Success ? res.Results?.[0]?.ThreadID : null;
        return typeof threadId === 'string' && threadId.trim().length > 0 ? threadId.trim() : null;
    } catch {
        return null;
    }
}

/**
 * If a search result is an `MJ: Inbox Threads` or `MJ: Inbox Messages` record,
 * navigate directly to the thread inside the Unified Inbox application (`?thread=<id>`).
 *
 * Returns `true` when navigation was handled by Unified Inbox; `false` for all other
 * entities or when the thread/app could not be opened (caller should fall back to
 * `NavigationService.OpenEntityRecord`).
 */
export async function TryOpenInboxSearchResult(params: {
    EntityName: string;
    RecordID: string;
    RawMetadata?: string;
    Navigation: NavigationService;
    AppManager?: ApplicationManager | null;
    Provider?: IMetadataProvider | null;
}): Promise<boolean> {
    const normalized = params.EntityName.trim().toLowerCase();
    const isThread = normalized === INBOX_THREADS_ENTITY.toLowerCase();
    const isMessage = normalized === INBOX_MESSAGES_ENTITY.toLowerCase();
    if (!isThread && !isMessage) {
        return false;
    }

    const trimmedRecordId = params.RecordID.trim();
    if (!trimmedRecordId) {
        return false;
    }

    const threadId = isThread
        ? trimmedRecordId
        : (extractThreadIdFromMetadata(params.RawMetadata) ?? await lookupMessageThreadId(trimmedRecordId, params.Provider));

    if (!threadId) {
        return false;
    }

    const appId = resolveInboxAppId(params.AppManager);
    let canceled = false;
    const cancelSub = params.Navigation.BeforeNavigate$?.subscribe(event => {
        if (event.Cancel) {
            canceled = true;
        }
    });
    try {
        const switched = await params.Navigation.SwitchToApp(appId, 'Inbox', {
            view: null,
            schedView: null,
            channel: null,
            thread: threadId,
        });
        return switched || canceled;
    } catch {
        return false;
    } finally {
        cancelSub?.unsubscribe();
    }
}
