import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { RunView } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type MeetingInfo,
} from '@memberjunction/graphql-dataprovider';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MintMediaAccessUrl } from '@memberjunction/ng-media-player';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  BuildReplayPlaylist,
  BuildWebVttForSegment,
  BuildWebVttFromTranscriptCues,
  CanUserAccessMeetingReplay,
  FindActiveCueIndex,
  FormatReplayTimestamp,
  ResolveSegmentForTimestamp,
  ResolveTranscriptCueSeekTarget,
  ResolveTranscriptMsForPlayback,
  type MeetingReplayChatItem,
  type MeetingReplaySegment,
  type MeetingReplayTranscriptCue,
  type MeetingReplayWhiteboardItem,
  type ReplayPlaylistEntry,
} from './meeting-replay-utils';

/** Active tab within the companion drawer of `<mj-meeting-replay>`. */
export type MeetingReplayDrawerTab = 'transcript' | 'chat' | 'whiteboards';

/** Built-in Whiteboard Artifact Type ID matching `MJLiveKitRoomComponent.OnSaveWhiteboardArtifact`. */
const MJ_WHITEBOARD_ARTIFACT_TYPE_ID = 'B9634092-7B74-4F00-8D67-5133F6996A73';

/** Milliseconds per second conversion factor. */
const MS_PER_SECOND = 1_000; // Time unit conversion: 1s = 1000ms

interface TranscriptSegmentRow {
  ID: string;
  Sequence: number;
  StartMs: number;
  EndMs: number;
  SpeakerLabel: string | null;
  SpeakerKey: string | null;
  Text: string;
}

interface WhiteboardArtifactRow {
  ID: string;
  Name: string;
  Description: string | null;
  __mj_CreatedAt?: string | null;
}

/**
 * L2 synchronized post-meeting replay workspace (`<mj-meeting-replay>`).
 *
 * Capabilities:
 * - **Multi-Segment Seamless Playlist Playback:** Loads ordered `Ready` `MJ: Meeting Recording Segments`
 *   (`SegmentIndex ASC`), renders segment switcher pills with mode (`Video` / `Audio Only`) and duration,
 *   auto-advances cleanly from Segment N to Segment N+1 on `ended`, and tracks cumulative timeline offset.
 * - **Synced Clickable Transcript:** Loads `MJ: Transcript Segments`, highlights the active cue during
 *   playback, and clicking any timestamped utterance (e.g. `00:42`) seeks the exact recording segment
 *   and intra-segment offset.
 * - **WebVTT Closed Captions Toggle:** Loads `Meeting.CaptionsFileID` or generates WebVTT directly from
 *   `MJ: Transcript Segments` so the CC toggle works reliably across all meetings.
 * - **Tabbed Companion Drawer:** Searchable **Transcript**, searchable **Chat Archive** (`MJ: Meeting Chat Messages`),
 *   and **Saved Whiteboards** (`MJ: Artifacts`) with `@Output() WhiteboardOpened`.
 * - **Strict Participant/Host Access Check:** Enforces host/unbanned-participant access via server/RLS
 *   plus client-side guard; non-participants see an access-denied view and NEVER receive media URLs,
 *   transcript, chat, or whiteboard data.
 *
 * Strictly L2 (`mjUILayer: "widgets"`): zero `@angular/router` and zero Explorer package imports.
 */
@Component({
  selector: 'mj-meeting-replay',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJButtonDirective],
  template: `
    <section class="mj-mr" data-testid="meeting-replay">
      @if (Loading) {
        <div class="mj-mr__state" data-testid="meeting-replay-loading">
          <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
          <span>Loading meeting replay…</span>
        </div>
      } @else if (AccessDenied) {
        <div class="mj-mr__denied" role="alert" data-testid="meeting-replay-access-denied">
          <div class="mj-mr__denied-icon">
            <i class="fa-solid fa-lock" aria-hidden="true"></i>
          </div>
          <h3 class="mj-mr__denied-title">Replay access restricted</h3>
          <p class="mj-mr__denied-text">
            {{ ErrorMessage || 'Only the meeting host and unbanned participants can view this recording, transcript, chat archive, or saved whiteboards.' }}
          </p>
        </div>
      } @else if (ResolvedMeeting; as meeting) {
        <header class="mj-mr__header">
          <div class="mj-mr__header-info">
            <h2 class="mj-mr__title" data-testid="replay-meeting-title">{{ meeting.Title }}</h2>
            <div class="mj-mr__meta">
              <span class="mj-mr__status-badge">{{ meeting.Status }}</span>
              @if (meeting.EndedAt) {
                <span><i class="fa-solid fa-clock" aria-hidden="true"></i> {{ meeting.EndedAt | date: 'medium' }}</span>
              }
              @if (TotalDurationSeconds > 0) {
                <span data-testid="replay-total-duration">
                  <i class="fa-solid fa-film" aria-hidden="true"></i>
                  {{ FormatTime(TotalDurationSeconds) }} total ({{ Playlist.length }} {{ Playlist.length === 1 ? 'segment' : 'segments' }})
                </span>
              }
            </div>
          </div>
          <div class="mj-mr__header-actions">
            @if (HasCaptions) {
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="CaptionsVisible ? 'primary' : 'outline'"
                [attr.aria-pressed]="CaptionsVisible"
                data-testid="replay-cc-toggle"
                (click)="ToggleCaptions()">
                <i class="fa-solid fa-closed-captioning" aria-hidden="true"></i>
                <span>{{ CaptionsVisible ? 'CC On' : 'CC Off' }}</span>
              </button>
            }
          </div>
        </header>

        <div class="mj-mr__workspace">
          <!-- Left pane: Media player + segment playlist pills -->
          <div class="mj-mr__player-pane">
            @if (ActiveEntry; as entry) {
              <div class="mj-mr__media-frame" [class.mj-mr__media-frame--audio]="entry.Segment.RecordingMode === 'AudioOnly'">
                @if (entry.Segment.RecordingMode === 'AudioOnly') {
                  <div class="mj-mr__audio-stage" data-testid="replay-audio-stage">
                    <div class="mj-mr__audio-badge">
                      <i class="fa-solid fa-waveform-lines" aria-hidden="true"></i>
                      <span>Audio-Only Recording — Segment {{ entry.Segment.SegmentIndex }}</span>
                    </div>
                    <audio
                      #mediaElement
                      class="mj-mr__audio"
                      controls
                      [src]="ActiveMediaUrl || ''"
                      data-testid="replay-media-element"
                      (timeupdate)="OnMediaTimeUpdate($event)"
                      (ended)="OnMediaEnded()"
                      (loadedmetadata)="OnMediaLoadedMetadata()">
                      @if (CaptionsTrackUrl) {
                        <track
                          kind="captions"
                          srclang="en"
                          label="Captions"
                          [src]="CaptionsTrackUrl"
                          [default]="CaptionsVisible" />
                      }
                    </audio>
                  </div>
                } @else {
                  <video
                    #mediaElement
                    class="mj-mr__video"
                    controls
                    playsinline
                    [src]="ActiveMediaUrl || ''"
                    data-testid="replay-media-element"
                    (timeupdate)="OnMediaTimeUpdate($event)"
                    (ended)="OnMediaEnded()"
                    (loadedmetadata)="OnMediaLoadedMetadata()">
                    @if (CaptionsTrackUrl) {
                      <track
                        kind="captions"
                        srclang="en"
                        label="Captions"
                        [src]="CaptionsTrackUrl"
                        [default]="CaptionsVisible" />
                    }
                  </video>
                }

                @if (CaptionsVisible && ActiveCue; as activeCaption) {
                  <div class="mj-mr__caption-overlay" role="status" aria-live="polite" data-testid="replay-caption-overlay">
                    @if (activeCaption.SpeakerLabel) {
                      <strong class="mj-mr__caption-speaker">{{ activeCaption.SpeakerLabel }}:</strong>
                    }
                    <span>{{ activeCaption.Text }}</span>
                  </div>
                }
              </div>

              <div class="mj-mr__timeline-bar" data-testid="replay-timeline-bar">
                <span>Now playing: <strong>Segment {{ entry.Segment.SegmentIndex }}</strong></span>
                <span data-testid="replay-current-time">
                  {{ FormatTime(CumulativeCurrentSeconds) }} / {{ FormatTime(TotalDurationSeconds) }}
                </span>
              </div>

              @if (Playlist.length > 0) {
                <div class="mj-mr__segments" role="tablist" aria-label="Recording segments" data-testid="replay-segment-list">
                  @for (item of Playlist; track item.Segment.ID; let idx = $index) {
                    <button
                      mjButton
                      type="button"
                      Size="sm"
                      [Variant]="idx === ActivePlaylistIndex ? 'primary' : 'outline'"
                      class="mj-mr__segment-pill"
                      [attr.aria-selected]="idx === ActivePlaylistIndex"
                      [attr.data-testid]="'replay-segment-pill-' + item.Segment.SegmentIndex"
                      (click)="SelectSegment(idx, 0)">
                      <span>Segment {{ item.Segment.SegmentIndex }}</span>
                      <span class="mj-mr__mode-chip">
                        {{ item.Segment.RecordingMode === 'AudioOnly' ? 'Audio Only' : 'Video' }}
                      </span>
                      <span class="mj-mr__duration-chip">{{ FormatTime(item.DurationSeconds) }}</span>
                    </button>
                  }
                </div>
              }
            } @else {
              <div class="mj-mr__empty-media" data-testid="replay-no-recordings">
                <i class="fa-solid fa-video-slash" aria-hidden="true"></i>
                <p>No completed cloud recording segments are available for this meeting yet.</p>
              </div>
            }
          </div>

          <!-- Right pane: Tabbed companion drawer -->
          <aside class="mj-mr__drawer" aria-label="Meeting companion archive">
            <div class="mj-mr__tabs" role="tablist" aria-label="Replay companion tabs">
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="ActiveTab === 'transcript' ? 'primary' : 'flat'"
                role="tab"
                [attr.aria-selected]="ActiveTab === 'transcript'"
                data-testid="replay-tab-transcript"
                (click)="SelectTab('transcript')">
                <i class="fa-solid fa-align-left" aria-hidden="true"></i>
                <span>Transcript ({{ TranscriptCues.length }})</span>
              </button>
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="ActiveTab === 'chat' ? 'primary' : 'flat'"
                role="tab"
                [attr.aria-selected]="ActiveTab === 'chat'"
                data-testid="replay-tab-chat"
                (click)="SelectTab('chat')">
                <i class="fa-solid fa-comments" aria-hidden="true"></i>
                <span>Chat Archive ({{ ChatMessages.length }})</span>
              </button>
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="ActiveTab === 'whiteboards' ? 'primary' : 'flat'"
                role="tab"
                [attr.aria-selected]="ActiveTab === 'whiteboards'"
                data-testid="replay-tab-whiteboards"
                (click)="SelectTab('whiteboards')">
                <i class="fa-solid fa-chalkboard" aria-hidden="true"></i>
                <span>Saved Whiteboards ({{ SavedWhiteboards.length }})</span>
              </button>
            </div>

            @if (ActiveTab === 'transcript') {
              <div class="mj-mr__drawer-panel" role="tabpanel" data-testid="replay-panel-transcript">
                <div class="mj-mr__search">
                  <label class="mj-mr__sr-only" for="mj-mr-transcript-search">Search transcript</label>
                  <input
                    id="mj-mr-transcript-search"
                    type="search"
                    class="mj-mr__search-input"
                    placeholder="Search transcript by speaker or text…"
                    data-testid="replay-transcript-search"
                    [(ngModel)]="TranscriptSearchQuery"
                  />
                </div>
                @if (FilteredTranscriptCues.length === 0) {
                  <p class="mj-mr__empty-tab" data-testid="replay-transcript-empty">No matching transcript lines.</p>
                } @else {
                  <ul class="mj-mr__cue-list">
                    @for (cue of FilteredTranscriptCues; track cue.ID) {
                      <li
                        class="mj-mr__cue-item"
                        [class.mj-mr__cue-item--active]="IsActiveCue(cue)"
                        [attr.data-testid]="'replay-cue-' + cue.ID">
                        <button
                          mjButton
                          type="button"
                          Variant="flat"
                          Size="sm"
                          class="mj-mr__cue-btn"
                          [attr.data-testid]="'replay-cue-seek-' + cue.ID"
                          (click)="OnTranscriptCueClick(cue)">
                          <span class="mj-mr__cue-time">{{ FormatTime(cue.StartMs / 1000) }}</span>
                          <span class="mj-mr__cue-body">
                            <strong class="mj-mr__cue-speaker">{{ cue.SpeakerLabel }}</strong>
                            <span class="mj-mr__cue-text">{{ cue.Text }}</span>
                          </span>
                        </button>
                      </li>
                    }
                  </ul>
                }
              </div>
            }

            @if (ActiveTab === 'chat') {
              <div class="mj-mr__drawer-panel" role="tabpanel" data-testid="replay-panel-chat">
                <div class="mj-mr__search">
                  <label class="mj-mr__sr-only" for="mj-mr-chat-search">Search chat archive</label>
                  <input
                    id="mj-mr-chat-search"
                    type="search"
                    class="mj-mr__search-input"
                    placeholder="Search chat archive…"
                    data-testid="replay-chat-search"
                    [(ngModel)]="ChatSearchQuery"
                  />
                </div>
                @if (FilteredChatMessages.length === 0) {
                  <p class="mj-mr__empty-tab" data-testid="replay-chat-empty">No chat messages archived for this meeting.</p>
                } @else {
                  <ul class="mj-mr__chat-list">
                    @for (msg of FilteredChatMessages; track msg.ID) {
                      <li class="mj-mr__chat-item" [attr.data-testid]="'replay-chat-msg-' + msg.ID">
                        <div class="mj-mr__chat-head">
                          <strong class="mj-mr__chat-sender">{{ msg.SenderDisplayName }}</strong>
                          <span class="mj-mr__chat-time">{{ msg.SentAt | date: 'shortTime' }}</span>
                        </div>
                        <p class="mj-mr__chat-body">{{ msg.Body }}</p>
                      </li>
                    }
                  </ul>
                }
              </div>
            }

            @if (ActiveTab === 'whiteboards') {
              <div class="mj-mr__drawer-panel" role="tabpanel" data-testid="replay-panel-whiteboards">
                @if (SavedWhiteboards.length === 0) {
                  <p class="mj-mr__empty-tab" data-testid="replay-whiteboards-empty">No saved whiteboards for this meeting.</p>
                } @else {
                  <ul class="mj-mr__wb-list">
                    @for (wb of SavedWhiteboards; track wb.ArtifactID) {
                      <li class="mj-mr__wb-item" [attr.data-testid]="'replay-wb-' + wb.ArtifactID">
                        <div class="mj-mr__wb-info">
                          <strong class="mj-mr__wb-name">{{ wb.Name }}</strong>
                          @if (wb.Description) {
                            <p class="mj-mr__wb-desc">{{ wb.Description }}</p>
                          }
                        </div>
                        <button
                          mjButton
                          type="button"
                          Variant="outline"
                          Size="sm"
                          [attr.data-testid]="'replay-wb-open-' + wb.ArtifactID"
                          (click)="OpenWhiteboard(wb)">
                          <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i>
                          <span>Open</span>
                        </button>
                      </li>
                    }
                  </ul>
                }
              </div>
            }
          </aside>
        </div>
      } @else {
        <div class="mj-mr__state" data-testid="meeting-replay-empty">
          <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
          <span>Select a completed meeting to open replay.</span>
        </div>
      }
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
      }
      .mj-mr {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        color: var(--mj-text-primary);
      }
      .mj-mr__state,
      .mj-mr__denied {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.75rem;
        padding: 2rem 1.25rem;
        border-radius: 12px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        text-align: center;
      }
      .mj-mr__denied {
        background: var(--mj-status-error-bg);
        border-color: var(--mj-status-error-border);
        color: var(--mj-status-error-text);
      }
      .mj-mr__denied-icon {
        font-size: 1.75rem;
      }
      .mj-mr__denied-title {
        margin: 0;
        font-size: 1.125rem;
        font-weight: 600;
      }
      .mj-mr__denied-text {
        margin: 0;
        max-width: 34rem;
        font-size: 0.875rem;
      }
      .mj-mr__header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 1rem 1.25rem;
        border-radius: 12px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
      }
      .mj-mr__header-info {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
      }
      .mj-mr__title {
        margin: 0;
        font-size: 1.125rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-mr__meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
      }
      .mj-mr__status-badge {
        padding: 0.125rem 0.5rem;
        border-radius: 999px;
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        border: 1px solid var(--mj-status-info-border);
        font-weight: 600;
      }
      .mj-mr__workspace {
        display: grid;
        grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr);
        gap: 1rem;
        align-items: start;
      }
      .mj-mr__player-pane {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        min-width: 0;
      }
      .mj-mr__media-frame {
        position: relative;
        border-radius: 12px;
        overflow: hidden;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
      }
      .mj-mr__video {
        display: block;
        width: 100%;
        max-height: 520px;
        background: var(--mj-bg-surface-sunken);
      }
      .mj-mr__audio-stage {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 1.5rem 1.25rem;
        background: var(--mj-bg-surface-card);
      }
      .mj-mr__audio-badge {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--mj-brand-primary);
      }
      .mj-mr__audio {
        width: 100%;
      }
      .mj-mr__caption-overlay {
        padding: 0.625rem 0.875rem;
        background: var(--mj-bg-surface-elevated);
        border-top: 1px solid var(--mj-border-default);
        color: var(--mj-text-primary);
        font-size: 0.875rem;
        line-height: 1.4;
      }
      .mj-mr__caption-speaker {
        margin-right: 0.375rem;
        color: var(--mj-brand-primary);
      }
      .mj-mr__timeline-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
      }
      .mj-mr__segments {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .mj-mr__segment-pill {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
      }
      .mj-mr__mode-chip,
      .mj-mr__duration-chip {
        font-size: 0.75rem;
        opacity: 0.85;
      }
      .mj-mr__empty-media {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.5rem;
        padding: 2.5rem 1rem;
        border-radius: 12px;
        background: var(--mj-bg-surface-card);
        border: 1px dashed var(--mj-border-strong);
        color: var(--mj-text-secondary);
        text-align: center;
      }
      .mj-mr__drawer {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 0.875rem;
        border-radius: 12px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        min-width: 0;
      }
      .mj-mr__tabs {
        display: flex;
        flex-wrap: wrap;
        gap: 0.375rem;
        border-bottom: 1px solid var(--mj-border-subtle);
        padding-bottom: 0.5rem;
      }
      .mj-mr__drawer-panel {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
        max-height: 480px;
        overflow-y: auto;
      }
      .mj-mr__search-input {
        width: 100%;
        box-sizing: border-box;
        padding: 0.5rem 0.75rem;
        border-radius: 8px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        font-size: 0.875rem;
      }
      .mj-mr__search-input:focus {
        outline: 2px solid var(--mj-border-focus);
        outline-offset: 1px;
      }
      .mj-mr__cue-list,
      .mj-mr__chat-list,
      .mj-mr__wb-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
      }
      .mj-mr__cue-item {
        border-radius: 8px;
        border: 1px solid var(--mj-border-subtle);
        background: var(--mj-bg-surface-card);
      }
      .mj-mr__cue-item--active {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      }
      .mj-mr__cue-btn {
        width: 100%;
        display: flex;
        align-items: flex-start;
        justify-content: flex-start;
        gap: 0.625rem;
        text-align: left;
      }
      .mj-mr__cue-time {
        flex-shrink: 0;
        font-family: monospace;
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--mj-brand-primary);
        padding-top: 0.125rem;
      }
      .mj-mr__cue-body {
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
        min-width: 0;
      }
      .mj-mr__cue-speaker {
        font-size: 0.8125rem;
        color: var(--mj-text-primary);
      }
      .mj-mr__cue-text {
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
        white-space: normal;
      }
      .mj-mr__chat-item,
      .mj-mr__wb-item {
        padding: 0.625rem 0.75rem;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-mr__chat-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        margin-bottom: 0.25rem;
      }
      .mj-mr__chat-sender {
        font-size: 0.8125rem;
        color: var(--mj-text-primary);
      }
      .mj-mr__chat-time {
        font-size: 0.75rem;
        color: var(--mj-text-muted);
      }
      .mj-mr__chat-body {
        margin: 0;
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
      }
      .mj-mr__wb-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .mj-mr__wb-info {
        min-width: 0;
      }
      .mj-mr__wb-name {
        display: block;
        font-size: 0.875rem;
        color: var(--mj-text-primary);
      }
      .mj-mr__wb-desc {
        margin: 0.125rem 0 0;
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
      }
      .mj-mr__empty-tab {
        margin: 0.5rem 0;
        font-size: 0.8125rem;
        color: var(--mj-text-muted);
        text-align: center;
      }
      .mj-mr__sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
      }
      @media (max-width: 767px) {
        .mj-mr__workspace {
          grid-template-columns: minmax(0, 1fr);
        }
        .mj-mr__header-actions button,
        .mj-mr__tabs button,
        .mj-mr__segments button,
        .mj-mr__cue-btn,
        .mj-mr__wb-item button {
          min-height: 44px;
          min-width: 44px;
        }
      }
    `,
  ],
})
export class MJMeetingReplayComponent extends BaseAngularComponent implements OnInit, OnChanges, OnDestroy {
  @ViewChild('mediaElement') public MediaElementRef?: ElementRef<HTMLMediaElement>;

  /** Preloaded meeting record (optional; loaded via `MeetingID` when omitted). */
  @Input() public Meeting: MeetingInfo | null = null;
  /** Meeting ID to load when `Meeting` is not preloaded. */
  @Input() public MeetingID: string | null = null;
  /** Optional preloaded recording segments (tests / host pre-fetch). */
  @Input() public SegmentsOverride: MeetingReplaySegment[] | null = null;
  /** Optional preloaded transcript cues (tests / host pre-fetch). */
  @Input() public TranscriptCuesOverride: MeetingReplayTranscriptCue[] | null = null;
  /** Optional preloaded chat archive entries (tests / host pre-fetch). */
  @Input() public ChatMessagesOverride: MeetingReplayChatItem[] | null = null;
  /** Optional preloaded saved whiteboard items (tests / host pre-fetch). */
  @Input() public SavedWhiteboardsOverride: MeetingReplayWhiteboardItem[] | null = null;
  /** Optional preloaded WebVTT string override (tests). */
  @Input() public CaptionsVttOverride: string | null = null;
  /** Optional ISO timestamp anchoring transcript `StartMs = 0` when overriding cues in tests. */
  @Input() public TranscriptOriginOverride: string | null = null;
  /** Optional GraphQLMeetingClient injection seam (tests). */
  @Input() public MeetingClientOverride: GraphQLMeetingClient | null = null;
  /** Optional media URL resolver injection seam (tests). */
  @Input() public ResolveMediaUrlOverride: ((fileID: string) => Promise<string | null>) | null = null;

  /** Emits when the user clicks Open on a saved whiteboard artifact. */
  @Output() public WhiteboardOpened = new EventEmitter<MeetingReplayWhiteboardItem>();
  /** Emits when active playlist segment changes (click, transcript seek, or auto-advance). */
  @Output() public SegmentChanged = new EventEmitter<{ SegmentIndex: number; Segment: MeetingReplaySegment }>();
  /** Emits when the host requests closing the replay workspace. */
  @Output() public CloseRequested = new EventEmitter<void>();

  public Loading = false;
  public AccessDenied = false;
  public ErrorMessage: string | null = null;
  public ResolvedMeeting: MeetingInfo | null = null;
  public Playlist: ReplayPlaylistEntry[] = [];
  public ActivePlaylistIndex = 0;
  public ActiveMediaUrl: string | null = null;
  public ActiveTab: MeetingReplayDrawerTab = 'transcript';
  public TranscriptCues: MeetingReplayTranscriptCue[] = [];
  public ChatMessages: MeetingReplayChatItem[] = [];
  public SavedWhiteboards: MeetingReplayWhiteboardItem[] = [];
  public TranscriptSearchQuery = '';
  public ChatSearchQuery = '';
  public CaptionsVisible = false;
  public CaptionsTrackUrl: SafeResourceUrl | null = null;
  public CumulativeCurrentSeconds = 0;
  public ActiveCueIndex = -1;

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);
  private initialized = false;
  private loadSeq = 0;
  private pendingSeekOffsetSec: number | null = null;
  private generatedCaptionObjectUrl: string | null = null;
  private transcriptOriginMs: number | null = null;
  private resolvedCaptionsFileUrl: string | null = null;

  /** Active playlist entry currently loaded in the media player. */
  public get ActiveEntry(): ReplayPlaylistEntry | null {
    return this.Playlist[this.ActivePlaylistIndex] ?? null;
  }

  /** Total cumulative recording duration in seconds across all `Ready` segments. */
  public get TotalDurationSeconds(): number {
    if (this.Playlist.length === 0) {
      return 0;
    }
    return this.Playlist[this.Playlist.length - 1].CumulativeEndSeconds;
  }

  /** Currently active transcript cue synchronized with playback time. */
  public get ActiveCue(): MeetingReplayTranscriptCue | null {
    return this.ActiveCueIndex >= 0 ? (this.TranscriptCues[this.ActiveCueIndex] ?? null) : null;
  }

  /** Returns true when `cue` matches the currently highlighted transcript cue (case-insensitive UUID match). */
  public IsActiveCue(cue: MeetingReplayTranscriptCue): boolean {
    return Boolean(this.ActiveCue && UUIDsEqual(this.ActiveCue.ID, cue.ID));
  }

  /** True when either a WebVTT captions file or transcript cues exist for closed captions. */
  public get HasCaptions(): boolean {
    return Boolean(this.CaptionsTrackUrl || this.TranscriptCues.length > 0);
  }

  /** Transcript cues filtered by the drawer search input. */
  public get FilteredTranscriptCues(): MeetingReplayTranscriptCue[] {
    const q = this.TranscriptSearchQuery.trim().toLowerCase();
    if (!q) {
      return this.TranscriptCues;
    }
    return this.TranscriptCues.filter(
      (c) => c.Text.toLowerCase().includes(q) || c.SpeakerLabel.toLowerCase().includes(q),
    );
  }

  /** Chat archive messages filtered by the drawer search input. */
  public get FilteredChatMessages(): MeetingReplayChatItem[] {
    const q = this.ChatSearchQuery.trim().toLowerCase();
    if (!q) {
      return this.ChatMessages;
    }
    return this.ChatMessages.filter(
      (m) => m.Body.toLowerCase().includes(q) || m.SenderDisplayName.toLowerCase().includes(q),
    );
  }

  public ngOnInit(): void {
    this.initialized = true;
    void this.LoadReplay();
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (!this.initialized) {
      return;
    }
    if (
      changes['Meeting'] ||
      changes['MeetingID'] ||
      changes['SegmentsOverride'] ||
      changes['TranscriptCuesOverride'] ||
      changes['ChatMessagesOverride'] ||
      changes['SavedWhiteboardsOverride']
    ) {
      void this.LoadReplay();
    }
  }

  public ngOnDestroy(): void {
    this.revokeCaptionObjectUrl();
  }

  /** Formats seconds as `MM:SS` or `H:MM:SS` for template bindings. */
  public FormatTime(seconds: number): string {
    return FormatReplayTimestamp(seconds);
  }

  /** Switches the active companion drawer tab (`transcript` | `chat` | `whiteboards`). */
  public SelectTab(tab: MeetingReplayDrawerTab): void {
    this.ActiveTab = tab;
    this.cdr.markForCheck();
  }

  /** Toggles WebVTT closed captions on the active media element and caption overlay. */
  public ToggleCaptions(): void {
    this.CaptionsVisible = !this.CaptionsVisible;
    this.applyCaptionTrackMode();
    this.cdr.markForCheck();
  }

  /** Emits {@link WhiteboardOpened} when the user opens a saved meeting whiteboard. */
  public OpenWhiteboard(wb: MeetingReplayWhiteboardItem): void {
    this.WhiteboardOpened.emit(wb);
  }

  /** Switches to playlist index `index` and seeks to `offsetSeconds` within that segment. */
  public SelectSegment(index: number, offsetSeconds = 0): void {
    const entry = this.Playlist[index];
    if (!entry) {
      return;
    }
    const changed = index !== this.ActivePlaylistIndex;
    this.ActivePlaylistIndex = index;
    this.ActiveMediaUrl = entry.Segment.MediaUrl ?? null;
    const clampedOffset = Math.max(0, offsetSeconds);
    this.CumulativeCurrentSeconds = entry.CumulativeStartSeconds + clampedOffset;
    const activeTranscriptMs = ResolveTranscriptMsForPlayback(
      this.Playlist,
      index,
      clampedOffset,
      this.transcriptOriginMs,
    );
    this.ActiveCueIndex = FindActiveCueIndex(this.TranscriptCues, activeTranscriptMs);
    this.pendingSeekOffsetSec = clampedOffset;

    const media = this.MediaElementRef?.nativeElement;
    if (media && !changed) {
      try {
        media.currentTime = clampedOffset;
      } catch {
        // jsdom / unready media falls back to pendingSeekOffsetSec on loadedmetadata
      }
    }

    if (changed) {
      this.rebuildActiveSegmentCaptionsTrack();
      this.SegmentChanged.emit({ SegmentIndex: entry.Segment.SegmentIndex, Segment: entry.Segment });
    }
    this.cdr.markForCheck();
  }

  /** Seeks across the multi-segment playlist to a cumulative timestamp in seconds. */
  public SeekToCumulativeSeconds(cumulativeSeconds: number): void {
    const target = ResolveSegmentForTimestamp(this.Playlist, cumulativeSeconds);
    if (!target) {
      this.CumulativeCurrentSeconds = Math.max(0, cumulativeSeconds);
      this.ActiveCueIndex = FindActiveCueIndex(this.TranscriptCues, this.CumulativeCurrentSeconds * MS_PER_SECOND);
      this.cdr.markForCheck();
      return;
    }
    this.SelectSegment(target.PlaylistIndex, target.OffsetSeconds);
  }

  /** Click handler for any transcript line — maps transcript time onto the owning segment & local offset. */
  public OnTranscriptCueClick(cue: MeetingReplayTranscriptCue): void {
    const target = ResolveTranscriptCueSeekTarget(this.Playlist, cue.StartMs, this.transcriptOriginMs);
    if (!target) {
      this.SeekToCumulativeSeconds(cue.StartMs / MS_PER_SECOND);
      return;
    }
    this.SelectSegment(target.PlaylistIndex, target.OffsetSeconds);
  }

  /** Handles HTMLMediaElement `timeupdate` events to keep cumulative offset and active cue in sync. */
  public OnMediaTimeUpdate(event: Event): void {
    const el = event.target as HTMLMediaElement | null;
    const entry = this.ActiveEntry;
    if (!el || !entry) {
      return;
    }
    const localSec = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    this.CumulativeCurrentSeconds = entry.CumulativeStartSeconds + localSec;
    const activeTranscriptMs = ResolveTranscriptMsForPlayback(
      this.Playlist,
      this.ActivePlaylistIndex,
      localSec,
      this.transcriptOriginMs,
    );
    this.ActiveCueIndex = FindActiveCueIndex(this.TranscriptCues, activeTranscriptMs);
    this.cdr.markForCheck();
  }

  /** Handles HTMLMediaElement `loadedmetadata` events to apply any deferred cross-segment seek and CC mode. */
  public OnMediaLoadedMetadata(): void {
    const media = this.MediaElementRef?.nativeElement;
    if (media && this.pendingSeekOffsetSec !== null) {
      try {
        media.currentTime = this.pendingSeekOffsetSec;
      } catch {
        // Ignore unseekable test stubs
      }
      this.pendingSeekOffsetSec = null;
    }
    this.applyCaptionTrackMode();
  }

  /** Seamlessly auto-advances from Segment N to Segment N+1 when a segment finishes playing. */
  public OnMediaEnded(): void {
    const nextIndex = this.ActivePlaylistIndex + 1;
    if (nextIndex < this.Playlist.length) {
      this.SelectSegment(nextIndex, 0);
      const media = this.MediaElementRef?.nativeElement;
      if (media && typeof media.play === 'function') {
        void Promise.resolve(media.play()).catch(() => undefined);
      }
    }
  }

  /** Loads meeting metadata, enforces participant/host access, and hydrates playlist + companion tabs. */
  public async LoadReplay(): Promise<void> {
    const seq = ++this.loadSeq;
    this.Loading = true;
    this.AccessDenied = false;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const meeting = await this.resolveMeeting();
      if (seq !== this.loadSeq) {
        return;
      }
      if (!meeting) {
        this.denyAccess('Meeting could not be found or you do not have permission to access its replay.');
        return;
      }

      const currentUserId = this.ProviderToUse?.CurrentUser?.ID;
      if (!CanUserAccessMeetingReplay(meeting, currentUserId)) {
        this.denyAccess('You must be the meeting host or an unbanned participant to view this meeting replay.');
        return;
      }

      this.ResolvedMeeting = meeting;
      const [segments, transcriptData, chat, whiteboards] = await Promise.all([
        this.loadSegmentsWithUrls(meeting.ID),
        this.loadTranscriptCues(meeting),
        this.loadChatArchive(meeting.ID),
        this.loadSavedWhiteboards(meeting),
      ]);
      if (seq !== this.loadSeq) {
        return;
      }

      const cues = transcriptData.Cues;
      this.transcriptOriginMs = transcriptData.OriginMs;
      this.resolvedCaptionsFileUrl = null;
      this.Playlist = BuildReplayPlaylist(segments);
      this.TranscriptCues = cues;
      this.ChatMessages = chat;
      this.SavedWhiteboards = whiteboards;
      this.ActivePlaylistIndex = 0;
      this.ActiveMediaUrl = this.Playlist[0]?.Segment.MediaUrl ?? null;
      this.CumulativeCurrentSeconds = 0;
      const initialTranscriptMs = ResolveTranscriptMsForPlayback(this.Playlist, 0, 0, this.transcriptOriginMs);
      this.ActiveCueIndex = FindActiveCueIndex(cues, initialTranscriptMs);

      await this.resolveCaptionsTrack(meeting, cues, seq);
    } catch (error) {
      if (seq !== this.loadSeq) {
        return;
      }
      this.denyAccess(error instanceof Error ? error.message : 'Unable to load meeting replay.');
    } finally {
      if (seq === this.loadSeq) {
        this.Loading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private denyAccess(reason: string): void {
    this.AccessDenied = true;
    this.ErrorMessage = reason;
    this.ResolvedMeeting = null;
    this.Playlist = [];
    this.ActiveMediaUrl = null;
    this.TranscriptCues = [];
    this.ChatMessages = [];
    this.SavedWhiteboards = [];
    this.CaptionsTrackUrl = null;
    this.resolvedCaptionsFileUrl = null;
    this.transcriptOriginMs = null;
    this.revokeCaptionObjectUrl();
    this.cdr.markForCheck();
  }

  private async resolveMeeting(): Promise<MeetingInfo | null> {
    if (this.Meeting) {
      return this.Meeting;
    }
    const id = this.MeetingID?.trim();
    if (!id) {
      return null;
    }
    const client = this.resolveMeetingClient();
    return client.GetMeeting(id);
  }

  private async loadSegmentsWithUrls(meetingID: string): Promise<MeetingReplaySegment[]> {
    const rawSegments: MeetingReplaySegment[] = this.SegmentsOverride
      ? this.SegmentsOverride.map((s) => ({ ...s }))
      : await this.resolveMeetingClient().MeetingRecordingSegments(meetingID);

    const hydrated: MeetingReplaySegment[] = [];
    for (const seg of rawSegments) {
      if (seg.MediaUrl) {
        hydrated.push(seg);
        continue;
      }
      const mediaUrl = seg.FileID ? await this.resolveMediaUrl(seg.FileID) : null;
      hydrated.push({ ...seg, MediaUrl: mediaUrl });
    }
    return hydrated;
  }

  private async loadTranscriptCues(
    meeting: MeetingInfo,
  ): Promise<{ Cues: MeetingReplayTranscriptCue[]; OriginMs: number | null }> {
    const overrideOriginMs = this.parseIsoMs(this.TranscriptOriginOverride) ?? this.parseIsoMs(meeting.StartedAt);
    if (this.TranscriptCuesOverride) {
      return {
        Cues: this.TranscriptCuesOverride.slice().sort((a, b) => a.StartMs - b.StartMs),
        OriginMs: overrideOriginMs,
      };
    }
    if (!meeting.TranscriptID || !this.ProviderToUse) {
      return { Cues: [], OriginMs: overrideOriginMs };
    }
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const [segRes, transcriptRes] = await Promise.all([
      rv.RunView<TranscriptSegmentRow>(
        {
          EntityName: 'MJ: Transcript Segments',
          ExtraFilter: `TranscriptID='${EscapeSQLString(meeting.TranscriptID)}'`,
          Fields: ['ID', 'Sequence', 'StartMs', 'EndMs', 'SpeakerLabel', 'SpeakerKey', 'Text'],
          OrderBy: 'Sequence ASC, StartMs ASC',
          ResultType: 'simple',
        },
        this.ProviderToUse.CurrentUser,
      ),
      rv.RunView<{ __mj_CreatedAt?: string | Date | null }>(
        {
          EntityName: 'MJ: Transcripts',
          ExtraFilter: `ID='${EscapeSQLString(meeting.TranscriptID)}'`,
          Fields: ['__mj_CreatedAt'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        this.ProviderToUse.CurrentUser,
      ),
    ]);
    const transcriptCreatedIso =
      transcriptRes.Success && transcriptRes.Results && transcriptRes.Results.length > 0
        ? transcriptRes.Results[0].__mj_CreatedAt
        : null;
    const originMs = this.parseIsoMs(transcriptCreatedIso) ?? overrideOriginMs;
    if (!segRes.Success || !segRes.Results) {
      return { Cues: [], OriginMs: originMs };
    }
    return {
      Cues: segRes.Results.map((row) => ({
        ID: row.ID,
        Sequence: Number(row.Sequence ?? 0),
        StartMs: Number(row.StartMs ?? 0),
        EndMs: Number(row.EndMs ?? 0),
        SpeakerLabel: row.SpeakerLabel?.trim() || row.SpeakerKey?.trim() || 'Speaker',
        Text: row.Text ?? '',
      })),
      OriginMs: originMs,
    };
  }

  private parseIsoMs(value?: string | Date | null): number | null {
    if (!value) {
      return null;
    }
    const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private async loadChatArchive(meetingID: string): Promise<MeetingReplayChatItem[]> {
    if (this.ChatMessagesOverride) {
      return this.ChatMessagesOverride.slice();
    }
    const client = this.resolveMeetingClient();
    const msgs = await client.MeetingChatMessages(meetingID);
    return msgs
      .filter((m) => !m.IsDeleted)
      .map((m) => ({
        ID: m.ID,
        SenderDisplayName: m.SenderDisplayName,
        Body: m.Body,
        SentAt: m.SentAt,
        Scope: m.Scope,
      }));
  }

  private async loadSavedWhiteboards(meeting: MeetingInfo): Promise<MeetingReplayWhiteboardItem[]> {
    if (this.SavedWhiteboardsOverride) {
      return this.SavedWhiteboardsOverride.slice();
    }
    if (!meeting.RoomName || !this.ProviderToUse) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const res = await rv.RunView<WhiteboardArtifactRow>(
      {
        EntityName: 'MJ: Artifacts',
        ExtraFilter: `TypeID='${EscapeSQLString(MJ_WHITEBOARD_ARTIFACT_TYPE_ID)}' AND Description LIKE '%${EscapeSQLString(meeting.RoomName)}%'`,
        Fields: ['ID', 'Name', 'Description', '__mj_CreatedAt'],
        OrderBy: '__mj_CreatedAt DESC',
        ResultType: 'simple',
      },
      this.ProviderToUse.CurrentUser,
    );
    if (!res.Success || !res.Results) {
      return [];
    }
    return res.Results.map((row) => ({
      ArtifactID: row.ID,
      Name: row.Name,
      Description: row.Description,
      CreatedAt: row.__mj_CreatedAt ?? null,
    }));
  }

  private async resolveCaptionsTrack(
    meeting: MeetingInfo,
    cues: readonly MeetingReplayTranscriptCue[],
    seq: number,
  ): Promise<void> {
    this.revokeCaptionObjectUrl();
    if (this.CaptionsVttOverride) {
      if (seq !== this.loadSeq) {
        return;
      }
      this.CaptionsTrackUrl = this.buildSafeVttUrl(this.CaptionsVttOverride);
      return;
    }

    // When transcript cues and a playlist exist, prefer per-segment shifted WebVTT so captions align
    // accurately to 00:00:00.000 on Segment 1, Segment 2, ..., Segment N (accounting for pauses & lead-in).
    if (cues.length > 0 && this.ActiveEntry) {
      if (seq !== this.loadSeq) {
        return;
      }
      this.rebuildActiveSegmentCaptionsTrack();
      return;
    }

    if (meeting.CaptionsFileID) {
      const url = await this.resolveMediaUrl(meeting.CaptionsFileID);
      if (seq !== this.loadSeq) {
        return;
      }
      if (url) {
        this.resolvedCaptionsFileUrl = url;
        this.CaptionsTrackUrl = this.sanitizer.bypassSecurityTrustResourceUrl(url);
        return;
      }
    }

    if (seq !== this.loadSeq) {
      return;
    }
    if (cues.length > 0) {
      const vtt = BuildWebVttFromTranscriptCues(cues);
      this.CaptionsTrackUrl = this.buildSafeVttUrl(vtt);
    } else {
      this.CaptionsTrackUrl = null;
    }
  }

  /** Rebuilds the WebVTT track URL aligned to the currently active segment's 00:00:00.000 origin. */
  private rebuildActiveSegmentCaptionsTrack(): void {
    if (this.CaptionsVttOverride) {
      return;
    }
    const entry = this.ActiveEntry;
    if (this.TranscriptCues.length > 0 && entry) {
      const vtt = BuildWebVttForSegment(
        this.TranscriptCues,
        entry,
        this.transcriptOriginMs,
        this.Playlist[0]?.StartedAtMs ?? null,
      );
      this.CaptionsTrackUrl = this.buildSafeVttUrl(vtt);
      return;
    }
    if (this.resolvedCaptionsFileUrl) {
      this.revokeCaptionObjectUrl();
      this.CaptionsTrackUrl = this.sanitizer.bypassSecurityTrustResourceUrl(this.resolvedCaptionsFileUrl);
    }
  }

  private buildSafeVttUrl(vttText: string): SafeResourceUrl {
    this.revokeCaptionObjectUrl();
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
      const blob = new Blob([vttText], { type: 'text/vtt' });
      const objectUrl = URL.createObjectURL(blob);
      this.generatedCaptionObjectUrl = objectUrl;
      return this.sanitizer.bypassSecurityTrustResourceUrl(objectUrl);
    }
    const encoded = `data:text/vtt;charset=utf-8,${encodeURIComponent(vttText)}`;
    return this.sanitizer.bypassSecurityTrustResourceUrl(encoded);
  }

  private revokeCaptionObjectUrl(): void {
    if (this.generatedCaptionObjectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(this.generatedCaptionObjectUrl);
    }
    this.generatedCaptionObjectUrl = null;
  }

  private applyCaptionTrackMode(): void {
    const media = this.MediaElementRef?.nativeElement;
    if (!media?.textTracks) {
      return;
    }
    for (let i = 0; i < media.textTracks.length; i++) {
      media.textTracks[i].mode = this.CaptionsVisible ? 'showing' : 'hidden';
    }
  }

  private async resolveMediaUrl(fileID: string): Promise<string | null> {
    if (this.ResolveMediaUrlOverride) {
      return this.ResolveMediaUrlOverride(fileID);
    }
    if (!this.ProviderToUse) {
      return null;
    }
    const minted = await MintMediaAccessUrl(this.ProviderToUse, fileID);
    return minted?.Success && minted.Url ? minted.Url : null;
  }

  private resolveMeetingClient(): GraphQLMeetingClient {
    if (this.MeetingClientOverride) {
      return this.MeetingClientOverride;
    }
    const provider = (this.ProviderToUse as unknown as GraphQLDataProvider) || GraphQLDataProvider.Instance;
    return new GraphQLMeetingClient(provider);
  }
}
