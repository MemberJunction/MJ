import { describe, expect, it, vi } from 'vitest';
import { createElement, Fragment, isValidElement } from 'react';
import { Track, type TrackPublication } from 'livekit-client';
import type { LiveKitParticipantView } from '@memberjunction/livekit-room-core';

vi.mock('react-native', () => ({
    View: 'View',
    Text: 'Text',
    StyleSheet: { create: <T,>(styles: T): T => styles },
}));

vi.mock('@livekit/react-native', () => ({
    VideoTrack: 'VideoTrack',
}));

import { ExtractVideoTiles, MeetVideoGrid } from '@/voice/MeetVideoGrid';

type HostNode = { type: string; props: Record<string, unknown>; children: RenderOutput };
type RenderOutput = string | number | HostNode | RenderOutput[] | null;

function render(node: unknown): RenderOutput {
    if (node == null || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map(render);
    if (!isValidElement(node)) return null;
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (el.type === Fragment) return render(el.props.children);
    if (typeof el.type === 'function') return render((el.type as (p: Record<string, unknown>) => unknown)(el.props));
    return { type: el.type as string, props: el.props, children: render(el.props.children) };
}

function findNodes(node: RenderOutput, type: string, out: HostNode[] = []): HostNode[] {
    if (node == null || typeof node === 'string' || typeof node === 'number') return out;
    if (Array.isArray(node)) {
        for (const child of node) findNodes(child, type, out);
        return out;
    }
    if (node.type === type) out.push(node);
    findNodes(node.children, type, out);
    return out;
}

function collectTexts(node: RenderOutput, out: string[] = []): string[] {
    if (node == null) return out;
    if (typeof node === 'string' || typeof node === 'number') {
        out.push(String(node));
        return out;
    }
    if (Array.isArray(node)) {
        for (const child of node) collectTexts(child, out);
        return out;
    }
    collectTexts(node.children, out);
    return out;
}

function makeParticipant(options: {
    identity: string;
    displayName: string;
    isLocal?: boolean;
    hasVideo?: boolean;
    isSpeaking?: boolean;
    cameraMuted?: boolean;
    omitPublication?: boolean;
}): LiveKitParticipantView {
    const pub = options.omitPublication
        ? undefined
        : ({
              source: Track.Source.Camera,
              isMuted: options.cameraMuted ?? false,
          } as unknown as TrackPublication);
    const raw = {
        identity: options.identity,
        getTrackPublication: (source: Track.Source) => (source === Track.Source.Camera ? pub : undefined),
    } as unknown as LiveKitParticipantView['Raw'];

    return {
        Identity: options.identity,
        DisplayName: options.displayName,
        Role: 'participant',
        IsLocal: options.isLocal ?? false,
        IsSpeaking: options.isSpeaking ?? false,
        HasAudio: true,
        HasVideo: options.hasVideo ?? true,
        IsScreenSharing: false,
        ConnectionQuality: 'good',
        AudioLevel: 0,
        Attributes: {},
        Raw: raw,
    };
}

describe('MeetVideoGrid & ExtractVideoTiles (P2-2)', () => {
    it('filters out participants without video, muted camera tracks, and missing publications while labeling local tile "You"', () => {
        const participants = [
            makeParticipant({ identity: 'u-audio-only', displayName: 'Jordan Lee', hasVideo: false }),
            makeParticipant({ identity: 'u-muted-cam', displayName: 'Taylor Brooks', hasVideo: true, cameraMuted: true }),
            makeParticipant({ identity: 'u-no-pub', displayName: 'Casey Morgan', hasVideo: true, omitPublication: true }),
            makeParticipant({ identity: 'u-remote', displayName: 'Priya Patel', hasVideo: true, isSpeaking: true }),
            makeParticipant({ identity: 'u-local', displayName: 'Alex Rivera', isLocal: true, hasVideo: true }),
        ];

        const tiles = ExtractVideoTiles(participants);
        expect(tiles).toHaveLength(2);
        expect(tiles[0]).toMatchObject({
            Identity: 'u-remote',
            DisplayName: 'Priya Patel',
            IsLocal: false,
            IsSpeaking: true,
        });
        expect(tiles[1]).toMatchObject({
            Identity: 'u-local',
            DisplayName: 'You',
            IsLocal: true,
        });
    });

    it('returns null when no renderable camera tiles exist', () => {
        const tree = render(
            createElement(MeetVideoGrid, {
                Participants: [makeParticipant({ identity: 'u-1', displayName: 'Jordan', hasVideo: false })],
            }),
        );
        expect(tree).toBeNull();
    });

    it('renders a mirrored primary tile when only the local camera is active', () => {
        const tree = render(
            createElement(MeetVideoGrid, {
                Participants: [makeParticipant({ identity: 'u-local', displayName: 'Alex Rivera', isLocal: true })],
            }),
        );
        const tracks = findNodes(tree, 'VideoTrack');
        expect(tracks).toHaveLength(1);
        expect(tracks[0].props.mirror).toBe(true);
        expect(tracks[0].props.zOrder).toBe(0);
        expect(collectTexts(tree)).toEqual(['You']);
    });

    it('renders remote tiles in the main grid without PiP when local camera is off', () => {
        const tree = render(
            createElement(MeetVideoGrid, {
                Participants: [
                    makeParticipant({ identity: 'u-r1', displayName: 'Priya Patel' }),
                    makeParticipant({ identity: 'u-r2', displayName: 'Samir Chen' }),
                ],
            }),
        );
        const tracks = findNodes(tree, 'VideoTrack');
        expect(tracks).toHaveLength(2);
        expect(tracks.every((t) => t.props.mirror === false && t.props.zOrder === 0)).toBe(true);
        expect(collectTexts(tree)).toEqual(['Priya Patel', 'Samir Chen']);
    });

    it('renders remote main grid plus mirrored local self-view PiP when both remote and local cameras are active', () => {
        const tree = render(
            createElement(MeetVideoGrid, {
                Participants: [
                    makeParticipant({ identity: 'u-r1', displayName: 'Priya Patel' }),
                    makeParticipant({ identity: 'u-local', displayName: 'Alex Rivera', isLocal: true }),
                ],
            }),
        );
        const tracks = findNodes(tree, 'VideoTrack');
        expect(tracks).toHaveLength(2);
        expect(tracks[0].props.mirror).toBe(false);
        expect(tracks[0].props.zOrder).toBe(0);
        expect(tracks[1].props.mirror).toBe(true);
        expect(tracks[1].props.zOrder).toBe(1);
        expect(collectTexts(tree)).toEqual(['Priya Patel', 'You']);
    });
});
