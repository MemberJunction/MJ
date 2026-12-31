/**
 * L2R MemberJunction-connected React 19 wrapper for {@link MJMediaPlayer}.
 *
 * Resolves `MJ: Files` IDs (`FileID`, `PosterFileID`, `CaptionsFileID`, `PeaksFileID`)
 * through `GraphQLFileStorageClient.CreateMediaAccessToken`, fetches WebVTT captions and
 * `peaks.json` sidecars when requested, and delegates all rendering to L1R {@link MJMediaPlayer}.
 */

import { forwardRef, useEffect, useState } from 'react';
import {
  ParseWaveformPeaksJson,
  ParseWebVtt,
  type MediaTrack,
  type MediaTrackKind,
  type MediaTranscriptCue,
} from '@memberjunction/artifacts-core';
import { Metadata, type IMetadataProvider } from '@memberjunction/core';
import {
  GraphQLFileStorageClient,
  type GraphQLDataProvider,
} from '@memberjunction/graphql-dataprovider';
import {
  MJMediaPlayer,
  type MJMediaPlayerHandle,
  type MJMediaPlayerProps,
} from '../components/MJMediaPlayer.js';

/** Props for the L2R MJ-storage-connected {@link MJConnectedMediaPlayer} component. */
export interface MJConnectedMediaPlayerProps extends Omit<MJMediaPlayerProps, 'Tracks'> {
  /** Optional explicit metadata/GraphQL provider (defaults to `Metadata.Provider`). */
  Provider?: IMetadataProvider | null;
  /** Primary `MJ: Files` ID to mint a signed streaming URL for. */
  FileID?: string | null;
  /** Media kind hint when resolving `FileID` (`'audio'` or `'video'`). */
  MediaKind?: MediaTrackKind;
  /** Optional `MJ: Files` ID for video poster artwork. */
  PosterFileID?: string | null;
  /** Optional `MJ: Files` ID for WebVTT captions track. */
  CaptionsFileID?: string | null;
  /** BCP-47 language code for captions (defaults to `'en'`). */
  CaptionsLang?: string;
  /** Human label for captions track (defaults to `'Captions'`). */
  CaptionsLabel?: string;
  /** Whether native captions track defaults to active. */
  CaptionsDefault?: boolean;
  /** When true, fetches `CaptionsFileID` WebVTT text and merges cues into `Transcript`. */
  LoadCaptionsAsTranscript?: boolean;
  /** Optional `MJ: Files` ID for precomputed `peaks.json` waveform peaks. */
  PeaksFileID?: string | null;
  /** Direct fallback tracks used when `FileID` is omitted (e.g. offline/showcase fixtures). */
  Tracks?: MediaTrack[];
}

function inferKindFromContentType(
  contentType: string | undefined,
  fallback: MediaTrackKind,
): MediaTrackKind {
  if (!contentType) return fallback;
  const lower = contentType.toLowerCase();
  if (lower.startsWith('audio/')) return 'audio';
  if (lower.startsWith('video/')) return 'video';
  return fallback;
}

/** Connected L2R React 19 Media Player hydrating signed MJ Storage URLs + sidecars. */
export const MJConnectedMediaPlayer = forwardRef<MJMediaPlayerHandle, MJConnectedMediaPlayerProps>(
  function MJConnectedMediaPlayer(props, ref) {
    const {
      Provider,
      FileID,
      MediaKind = 'video',
      PosterFileID,
      CaptionsFileID,
      CaptionsLang = 'en',
      CaptionsLabel = 'Captions',
      CaptionsDefault = true,
      LoadCaptionsAsTranscript = false,
      PeaksFileID,
      Tracks: directTracks,
      Transcript: directTranscript,
      ...rest
    } = props;

    const [resolvedTracks, setResolvedTracks] = useState<MediaTrack[]>(() => directTracks ?? []);
    const [resolvedTranscript, setResolvedTranscript] = useState<MediaTranscriptCue[] | null>(
      () => directTranscript ?? null,
    );
    const [accessError, setAccessError] = useState<string | null>(null);

    useEffect(() => {
      if (!FileID || FileID.trim().startsWith('inline:')) {
        setResolvedTracks(directTracks ?? []);
        setResolvedTranscript(directTranscript ?? null);
        setAccessError(null);
        return;
      }

      const activeProvider = Provider ?? Metadata.Provider;
      if (!activeProvider) {
        setAccessError('No MemberJunction provider is configured for media playback.');
        setResolvedTracks([]);
        return;
      }

      let cancelled = false;
      const client = new GraphQLFileStorageClient(
        activeProvider as unknown as GraphQLDataProvider,
      );

      const load = async (): Promise<void> => {
        try {
          const [primaryRes, posterRes, captionsRes, peaksRes] = await Promise.all([
            client.CreateMediaAccessToken(FileID),
            PosterFileID && !PosterFileID.startsWith('inline:')
              ? client.CreateMediaAccessToken(PosterFileID)
              : Promise.resolve(null),
            CaptionsFileID && !CaptionsFileID.startsWith('inline:')
              ? client.CreateMediaAccessToken(CaptionsFileID)
              : Promise.resolve(null),
            PeaksFileID && !PeaksFileID.startsWith('inline:')
              ? client.CreateMediaAccessToken(PeaksFileID)
              : Promise.resolve(null),
          ]);
          if (cancelled) return;

          if (!primaryRes?.Success || !primaryRes.Url) {
            setAccessError(primaryRes?.ErrorMessage || 'Unable to load media file.');
            setResolvedTracks([]);
            return;
          }

          let peaks: number[] | undefined = primaryRes.Peaks;
          if (peaksRes?.Success && peaksRes.Url && typeof fetch === 'function') {
            try {
              const resp = await fetch(peaksRes.Url);
              if (resp.ok) {
                const parsed = ParseWaveformPeaksJson(await resp.text());
                if (parsed) peaks = parsed;
              }
            } catch {
              // Fall back gracefully to client-side decode or plain scrubber
            }
          }

          let nextTranscript = directTranscript ?? null;
          if (
            LoadCaptionsAsTranscript &&
            captionsRes?.Success &&
            captionsRes.Url &&
            typeof fetch === 'function'
          ) {
            try {
              const resp = await fetch(captionsRes.Url);
              if (resp.ok) {
                const cues = ParseWebVtt(await resp.text());
                if (cues.length > 0) nextTranscript = cues;
              }
            } catch {
              // Keep direct transcript when VTT sidecar fetch fails
            }
          }
          if (cancelled) return;

          const track: MediaTrack = {
            Id: FileID,
            Kind: inferKindFromContentType(primaryRes.MimeType, MediaKind),
            Url: primaryRes.Url,
            ...(primaryRes.MimeType ? { MimeType: primaryRes.MimeType } : {}),
            ...(posterRes?.Success && posterRes.Url ? { PosterUrl: posterRes.Url } : {}),
            ...(captionsRes?.Success && captionsRes.Url
              ? {
                  CaptionsUrl: captionsRes.Url,
                  CaptionsLang,
                  CaptionsLabel,
                  CaptionsDefault,
                }
              : {}),
            ...(peaks ? { Peaks: peaks } : {}),
          };

          setAccessError(null);
          setResolvedTracks([track]);
          setResolvedTranscript(nextTranscript);
        } catch (err) {
          if (cancelled) return;
          setAccessError(err instanceof Error ? err.message : 'Unable to load media.');
          setResolvedTracks([]);
        }
      };

      void load();
      return () => {
        cancelled = true;
      };
    }, [
      Provider,
      FileID,
      MediaKind,
      PosterFileID,
      CaptionsFileID,
      CaptionsLang,
      CaptionsLabel,
      CaptionsDefault,
      LoadCaptionsAsTranscript,
      PeaksFileID,
      directTracks,
      directTranscript,
    ]);

    if (accessError) {
      return (
        <div
          className={rest.ClassName}
          style={rest.Style}
          role="alert"
          data-testid={rest.TestId ?? 'mj-connected-media-player-error'}
        >
          {accessError}
        </div>
      );
    }

    return (
      <MJMediaPlayer
        ref={ref}
        {...rest}
        Tracks={resolvedTracks}
        Transcript={resolvedTranscript}
        TestId={rest.TestId ?? 'mj-connected-media-player-react'}
      />
    );
  },
);
