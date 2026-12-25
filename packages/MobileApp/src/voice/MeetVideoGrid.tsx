import { StyleSheet, Text, View } from 'react-native';
import { Track } from 'livekit-client';
import { VideoTrack } from '@livekit/react-native';
import type { LiveKitParticipantView } from '@memberjunction/livekit-room-core';
import { Type } from '@/theme/tokens';

/**
 * @fileoverview Optional LiveKit video track renderer for MJ Meet rooms.
 *
 * Keeps `@livekit/react-native`'s native `VideoTrack` isolated from {@link VoiceCallBody} so
 * audio-first calls and pure layout unit tests never mount native WebRTC video surfaces.
 * When any remote participant or the local camera publishes video, this component renders
 * remote tiles in the stage with a mirrored self-view PiP tile.
 */

export interface MeetVideoGridProps {
    /** Active video-publishing participants from `LiveKitRoomState` (remote + optional local). */
    Participants: readonly LiveKitParticipantView[];
}

interface VideoTileModel {
    Identity: string;
    DisplayName: string;
    IsLocal: boolean;
    IsSpeaking: boolean;
    TrackRef: {
        participant: LiveKitParticipantView['Raw'];
        publication: NonNullable<ReturnType<LiveKitParticipantView['Raw']['getTrackPublication']>>;
        source: Track.Source;
    };
}

/** Extracts renderable LiveKit `TrackReference` tiles from participants with active camera tracks. */
export function ExtractVideoTiles(participants: readonly LiveKitParticipantView[]): VideoTileModel[] {
    const tiles: VideoTileModel[] = [];
    for (const participant of participants) {
        if (!participant.HasVideo || !participant.Raw) {
            continue;
        }
        const pub = participant.Raw.getTrackPublication(Track.Source.Camera);
        if (!pub || pub.isMuted) {
            continue;
        }
        tiles.push({
            Identity: participant.Identity,
            DisplayName: participant.IsLocal ? 'You' : participant.DisplayName,
            IsLocal: participant.IsLocal,
            IsSpeaking: participant.IsSpeaking,
            TrackRef: {
                participant: participant.Raw,
                publication: pub,
                source: Track.Source.Camera,
            },
        });
    }
    return tiles;
}

/** Renders active Meet room video tracks (remote main grid + mirrored local self-view PiP). */
export function MeetVideoGrid({ Participants }: MeetVideoGridProps) {
    const tiles = ExtractVideoTiles(Participants);
    if (tiles.length === 0) {
        return null;
    }

    const remoteTiles = tiles.filter((t) => !t.IsLocal);
    const localTile = tiles.find((t) => t.IsLocal) ?? null;
    const primaryTiles = remoteTiles.length > 0 ? remoteTiles : localTile ? [localTile] : [];
    const showLocalPip = remoteTiles.length > 0 && localTile !== null;

    return (
        <View style={styles.container}>
            <View style={styles.grid}>
                {primaryTiles.map((tile) => (
                    <View
                        key={tile.Identity}
                        style={[
                            styles.tile,
                            primaryTiles.length > 1 && styles.tileHalf,
                            tile.IsSpeaking && styles.tileSpeaking,
                        ]}
                    >
                        <VideoTrack
                            trackRef={tile.TrackRef}
                            style={styles.video}
                            objectFit="cover"
                            mirror={tile.IsLocal}
                            zOrder={0}
                        />
                        <View style={styles.nameBadge}>
                            <Text style={styles.nameText} numberOfLines={1}>
                                {tile.DisplayName}
                            </Text>
                        </View>
                    </View>
                ))}
            </View>

            {showLocalPip && localTile ? (
                <View style={styles.pip}>
                    <VideoTrack
                        trackRef={localTile.TrackRef}
                        style={styles.video}
                        objectFit="cover"
                        mirror
                        zOrder={1}
                    />
                    <View style={styles.pipBadge}>
                        <Text style={styles.pipText}>You</Text>
                    </View>
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        marginHorizontal: 18,
        marginBottom: 14,
        borderRadius: 20,
        overflow: 'hidden',
        backgroundColor: '#14151d',
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.10)',
    },
    grid: {
        flex: 1,
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 6,
        padding: 6,
    },
    tile: {
        flex: 1,
        minWidth: '47%',
        minHeight: 160,
        borderRadius: 14,
        overflow: 'hidden',
        backgroundColor: '#1b1d28',
        borderWidth: 1.5,
        borderColor: 'transparent',
    },
    tileHalf: {
        flexBasis: '47%',
    },
    tileSpeaking: {
        borderColor: '#6ce0c0',
    },
    video: {
        width: '100%',
        height: '100%',
    },
    nameBadge: {
        position: 'absolute',
        left: 8,
        bottom: 8,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 8,
        backgroundColor: 'rgba(13,13,18,0.72)',
    },
    nameText: {
        fontSize: 11.5,
        fontWeight: Type.semibold,
        color: '#f6f6f8',
    },
    pip: {
        position: 'absolute',
        right: 12,
        bottom: 12,
        width: 88,
        height: 124,
        borderRadius: 12,
        overflow: 'hidden',
        borderWidth: 1.5,
        borderColor: 'rgba(255,255,255,0.28)',
        backgroundColor: '#1b1d28',
    },
    pipBadge: {
        position: 'absolute',
        left: 6,
        bottom: 6,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 6,
        backgroundColor: 'rgba(13,13,18,0.72)',
    },
    pipText: {
        fontSize: 10,
        fontWeight: Type.semibold,
        color: '#f6f6f8',
    },
});
