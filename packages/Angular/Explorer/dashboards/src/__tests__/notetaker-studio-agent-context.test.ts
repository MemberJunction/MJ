// Angular components in this package are partial-compiled — load the JIT compiler first.
import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import {
    NotetakerArtifactOpenRequestedEventArgs,
    NotetakerSessionSelectedEventArgs,
    NotetakerStudioStateChangedEventArgs,
} from '@memberjunction/ng-conversations';
import {
    BuildNotetakerStudioAgentContext,
    VALID_NOTETAKER_DETAIL_TABS,
} from '../Notetaker/notetaker-studio-agent-context';
import { NotetakerStudioResourceComponent } from '../Notetaker/notetaker-studio-resource.component';

interface RegisteredTool {
    Name: string;
    Handler: (params: Record<string, unknown>) => Promise<{ Success: boolean; ErrorMessage?: string }>;
}

describe('BuildNotetakerStudioAgentContext', () => {
    it('returns safe idle defaults before the studio emits state', () => {
        const ctx = BuildNotetakerStudioAgentContext(null);
        expect(ctx).toEqual({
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
        });
    });

    it('bounds visible session titles and sets truncation flag when session count exceeds cap', () => {
        const titles = Array.from({ length: 30 }, (_, i) => `Session ${i + 1}`);
        const snapshot = new NotetakerStudioStateChangedEventArgs(
            'detail',
            '11111111-1111-1111-1111-111111111111',
            'Session 1',
            'Completed',
            'transcript',
            30,
            false,
            0,
            titles,
        );
        const ctx = BuildNotetakerStudioAgentContext(snapshot);
        expect(ctx.Mode).toBe('detail');
        expect(ctx.SelectedSessionStatus).toBe('Completed');
        expect(ctx.ActiveDetailTab).toBe('transcript');
        expect(ctx.VisibleSessionTitles).toHaveLength(25);
        expect(ctx.VisibleSessionTitlesTruncated).toBe(true);
        expect(VALID_NOTETAKER_DETAIL_TABS).toEqual(['notes', 'transcript', 'scratchpad', 'call-agent']);
    });
});

describe('NotetakerStudioResourceComponent L3 wrapper', () => {
    it('round-trips sessionId query params, delegates ArtifactOpenRequested, and refuses session/transcript tools during active recording', async () => {
        const updateQueryParams = vi.fn();
        const openArtifact = vi.fn();
        const openEntityRecord = vi.fn(async () => undefined);
        const setAgentContext = vi.fn();
        let registeredTools: RegisteredTool[] = [];
        const setAgentClientTools = vi.fn((_owner: unknown, tools: RegisteredTool[]) => {
            registeredTools = tools;
        });
        const notifyLoadComplete = vi.fn();
        const markForCheck = vi.fn();

        const resource = Object.create(NotetakerStudioResourceComponent.prototype) as NotetakerStudioResourceComponent;
        Object.assign(resource, {
            cdr: { markForCheck },
            SelectedSessionID: null,
            lastStudioState: null,
            StudioComponent: {
                IsRecording: true,
                Sessions: [{ ID: '22222222-2222-2222-2222-222222222222', Title: 'Sync' }],
                SelectSession: vi.fn(),
                SetActiveDetailTab: vi.fn(),
                SetTranscriptSearchQuery: vi.fn(),
                FilteredTranscriptSegments: [],
            },
            navigationService: {
                OpenArtifact: openArtifact,
                OpenEntityRecord: openEntityRecord,
                SetAgentContext: setAgentContext,
                SetAgentClientTools: setAgentClientTools,
            },
            GetQueryParams: () => ({ sessionId: '11111111-1111-1111-1111-111111111111' }),
            UpdateQueryParams: updateQueryParams,
            NotifyLoadComplete: notifyLoadComplete,
        });

        resource.SelectedSessionID = '11111111-1111-1111-1111-111111111111';
        resource.ngAfterViewInit();
        expect(notifyLoadComplete).toHaveBeenCalledTimes(1);
        expect(setAgentClientTools).toHaveBeenCalledTimes(1);
        expect(setAgentContext).toHaveBeenCalledTimes(1);

        // Tools MUST refuse session switching & transcript search while IsRecording is true
        const selectTool = registeredTools.find((t) => t.Name === 'SelectNotetakerSession')!;
        const transcriptSearchTool = registeredTools.find((t) => t.Name === 'SearchNotetakerTranscript')!;
        const selectRes = await selectTool.Handler({ SessionIdOrTitle: 'Sync' });
        const searchRes = await transcriptSearchTool.Handler({ Query: 'launch' });
        expect(selectRes).toEqual({
            Success: false,
            ErrorMessage: 'Cannot switch sessions or search transcript while a recording is active.',
        });
        expect(searchRes).toEqual({
            Success: false,
            ErrorMessage: 'Cannot switch sessions or search transcript while a recording is active.',
        });

        // OnSessionSelected pushes sessionId into query params
        resource.OnSessionSelected(
            new NotetakerSessionSelectedEventArgs('22222222-2222-2222-2222-222222222222', 'Sync'),
        );
        expect(resource.SelectedSessionID).toBe('22222222-2222-2222-2222-222222222222');
        expect(updateQueryParams).toHaveBeenCalledWith({
            sessionId: '22222222-2222-2222-2222-222222222222',
        });

        // OnQueryParamsChanged restores incoming deep-link sessionId
        (
            resource as unknown as {
                OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void;
            }
        ).OnQueryParamsChanged({ sessionId: '33333333-3333-3333-3333-333333333333' }, 'deeplink');
        expect(resource.SelectedSessionID).toBe('33333333-3333-3333-3333-333333333333');
        expect(markForCheck).toHaveBeenCalled();

        // ArtifactOpenRequested opens the rich MJ Doc / Artifact viewer via NavigationService.OpenArtifact (never the raw entity record form)
        resource.OnArtifactOpenRequested(
            new NotetakerArtifactOpenRequestedEventArgs(
                '77777777-7777-7777-7777-777777777777',
                '66666666-6666-6666-6666-666666666666',
                'Sync Notes',
            ),
        );
        expect(openArtifact).toHaveBeenCalledWith(
            '77777777-7777-7777-7777-777777777777',
            'Sync Notes',
        );
        expect(openEntityRecord).not.toHaveBeenCalled();

        // Fallback title when note title is omitted/blank
        resource.OnArtifactOpenRequested(
            new NotetakerArtifactOpenRequestedEventArgs(
                '88888888-8888-8888-8888-888888888888',
                '66666666-6666-6666-6666-666666666666',
                '   ',
            ),
        );
        expect(openArtifact).toHaveBeenCalledWith(
            '88888888-8888-8888-8888-888888888888',
            'MJ Doc',
        );
    });
});
