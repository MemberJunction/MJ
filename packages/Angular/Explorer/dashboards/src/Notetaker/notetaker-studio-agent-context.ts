import type { MJNotetakerSessionEntity } from '@memberjunction/core-entities';
import type {
    NotetakerStudioDetailTab,
    NotetakerStudioMode,
    NotetakerStudioStateChangedEventArgs,
} from '@memberjunction/ng-conversations';
import { BoundNameList } from '../shared/agent-tool-validation';

/** Valid post-session detail tabs exposed to the Notetaker navigation client tool. */
export const VALID_NOTETAKER_DETAIL_TABS: readonly NotetakerStudioDetailTab[] = Object.freeze([
    'notes',
    'transcript',
    'scratchpad',
    'call-agent',
]);

/** Structured agent context payload published by {@link NotetakerStudioResourceComponent}. */
export interface NotetakerStudioAgentContext {
    Surface: 'Notetaker';
    Mode: NotetakerStudioMode;
    SelectedSessionID: string | null;
    SelectedSessionTitle: string | null;
    SelectedSessionStatus: MJNotetakerSessionEntity['Status'] | null;
    ActiveDetailTab: NotetakerStudioDetailTab;
    SessionCount: number;
    IsRecording: boolean;
    UploadedShardCount: number;
    VisibleSessionTitles: string[];
    VisibleSessionTitlesTruncated: boolean;
}

/**
 * Builds the bounded, structured agent context snapshot for {@link NotetakerStudioResourceComponent}.
 * Pure and side-effect-free for unit testing.
 */
export function BuildNotetakerStudioAgentContext(
    snapshot: NotetakerStudioStateChangedEventArgs | null,
): NotetakerStudioAgentContext {
    if (!snapshot) {
        return {
            Surface: 'Notetaker',
            Mode: 'setup',
            SelectedSessionID: null,
            SelectedSessionTitle: null,
            SelectedSessionStatus: null,
            ActiveDetailTab: 'notes',
            SessionCount: 0,
            IsRecording: false,
            UploadedShardCount: 0,
            VisibleSessionTitles: [],
            VisibleSessionTitlesTruncated: false,
        };
    }

    const boundedTitles = BoundNameList(snapshot.VisibleSessionTitles);
    return {
        Surface: 'Notetaker',
        Mode: snapshot.Mode,
        SelectedSessionID: snapshot.SelectedSessionID,
        SelectedSessionTitle: snapshot.SelectedSessionTitle,
        SelectedSessionStatus: snapshot.SelectedSessionStatus,
        ActiveDetailTab: snapshot.ActiveDetailTab,
        SessionCount: snapshot.SessionCount,
        IsRecording: snapshot.IsRecording,
        UploadedShardCount: snapshot.UploadedShardCount,
        VisibleSessionTitles: boundedTitles,
        VisibleSessionTitlesTruncated: snapshot.SessionCount > boundedTitles.length,
    };
}
