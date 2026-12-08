// Angular components in this package are partial-compiled — load the JIT compiler first.
import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { CompositeKey } from '@memberjunction/core';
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
        expect(ctx.ActiveDetailTab).toBe('transcript');
        expect(ctx.VisibleSessionTitles).toHaveLength(25);
        expect(ctx.VisibleSessionTitlesTruncated).toBe(true);
        expect(VALID_NOTETAKER_DETAIL_TABS).toEqual(['notes', 'transcript', 'scratchpad']);
    });
});

describe('NotetakerStudioResourceComponent L3 wrapper', () => {
    it('round-trips sessionId query params and delegates ArtifactOpenRequested to NavigationService', async () => {
        const updateQueryParams = vi.fn();
        const openEntityRecord = vi.fn(async () => undefined);
        const setAgentContext = vi.fn();
        const setAgentClientTools = vi.fn();
        const notifyLoadComplete = vi.fn();
        const markForCheck = vi.fn();

        const resource = Object.create(NotetakerStudioResourceComponent.prototype) as NotetakerStudioResourceComponent;
        Object.assign(resource, {
            cdr: { markForCheck },
            SelectedSessionID: null,
            lastStudioState: null,
            navigationService: {
                OpenEntityRecord: openEntityRecord,
                SetAgentContext: setAgentContext,
                SetAgentClientTools: setAgentClientTools,
            },
            GetQueryParams: () => ({ sessionId: '11111111-1111-1111-1111-111111111111' }),
            UpdateQueryParams: updateQueryParams,
            NotifyLoadComplete: notifyLoadComplete,
        });

        // Apply initial query param directly (matching ngOnInit logic without BaseResourceComponent super DI)
        resource.SelectedSessionID = '11111111-1111-1111-1111-111111111111';
        resource.ngAfterViewInit();
        expect(notifyLoadComplete).toHaveBeenCalledTimes(1);
        expect(setAgentClientTools).toHaveBeenCalledTimes(1);
        expect(setAgentContext).toHaveBeenCalledTimes(1);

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

        // ArtifactOpenRequested opens MJ: Artifacts via NavigationService
        await resource.OnArtifactOpenRequested(
            new NotetakerArtifactOpenRequestedEventArgs(
                '77777777-7777-7777-7777-777777777777',
                '66666666-6666-6666-6666-666666666666',
                'Sync Notes',
            ),
        );
        expect(openEntityRecord).toHaveBeenCalledWith(
            'MJ: Artifacts',
            CompositeKey.FromID('77777777-7777-7777-7777-777777777777'),
        );
    });
});
