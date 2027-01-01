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
import { RunView, type RunViewParams } from '@memberjunction/core';
import { ProjectHubEngine, type ProjectRecordLinkSummary } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type MeetingInfo,
} from '@memberjunction/graphql-dataprovider';
import {
  ARTIFACT_BADGE_LABELS,
  BuildLegacyWhiteboardArtifactDescription,
  BuildWhiteboardArtifactMeetingMarker,
  FormatMeetingRange,
  IsWhiteboardArtifactForMeeting,
  MJ_WHITEBOARD_ARTIFACT_TYPE_ID,
  FormatMeetingTimestamp,
  ResolveMeetingArtifactReadiness,
  type MeetingArtifactReadiness,
} from '@memberjunction/livekit-room-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MintMediaAccessUrl } from '@memberjunction/ng-media-player';
import { ProjectsModule } from '@memberjunction/ng-projects';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  BuildReplayPlaylist,
  BuildWebVttForSegment,
  BuildWebVttFromTranscriptCues,
  CanUserAccessMeetingReplay,
  DeriveMeetingRecapChapters,
  FindActiveChapterIndex,
  FindActiveCueIndex,
  FormatReplayTimestamp,
  IsPlayableReplaySegment,
  ResolveReplaySegmentMediaKind,
  ResolveSegmentForTimestamp,
  ResolveTranscriptCueSeekTarget,
  ResolveTranscriptMsForPlayback,
  type MeetingRecapChapter,
  type MeetingRecapDecisionItem,
  type MeetingReplayChatItem,
  type MeetingReplaySegment,
  type MeetingReplayTranscriptCue,
  type MeetingReplayWhiteboardItem,
  type ReplayPlaylistEntry,
} from './meeting-replay-utils';

/** Payload of {@link MJMeetingReplayComponent.AskAgentRequested}. */
export interface MeetingRecapAskAgentRequest {
  MeetingID: string;
  Question: string;
}

/** Active tab within the companion drawer of `<mj-meeting-replay>`. */
export type MeetingReplayDrawerTab = 'transcript' | 'chat' | 'whiteboards';

/** Result an {@link MJMeetingReplayComponent.AskAgentHandler} acknowledges a recap question with. */
export interface MeetingRecapAskAgentResult {
  /** Whether the question was accepted (answered, or delivered to the agent's conversation). */
  Success: boolean;
  /** The agent's answer, when it answered inline. */
  Answer?: string | null;
  /** Why the question was not accepted. */
  ErrorMessage?: string | null;
}

/** Milliseconds per second conversion factor. */
const MS_PER_SECOND = 1_000; // Time unit conversion: 1s = 1000ms

/** Joins recap artifact labels as prose: `a`, `a and b`, `a, b and c`. */
function joinRecapLabels(labels: readonly string[]): string {
  if (labels.length <= 1) {
    return labels[0] ?? 'notes';
  }
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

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
 * L2 post-call **Recap** workspace (`<mj-meeting-replay>`).
 *
 * Two honest layouts:
 * - **Video recap** (`Playlist.length > 0`): multi-segment player with **AI Chapters** pills synced to playback
 *   (explicit `ChaptersOverride`, else derived from transcript cues; clicking seeks), Executive Summary, saved whiteboard
 *   card (`Inspect Board`), **Decisions & MJ Records Updated**, an **Ask <agent> about this meeting** box, and the
 *   transcript / chat / whiteboards companion drawer.
 * - **Notes-only recap** (no playable recording): NO empty media box — a calm layout promoting the summary, decisions,
 *   transcript, saved whiteboards and Ask, under an honest `Notes only` / `No recording` / `Processing` badge
 *   (`ResolveMeetingArtifactReadiness`).
 *
 * All timestamps render in the viewer's local zone (`FormatMeetingTimestamp` / `FormatMeetingRange`).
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
  imports: [CommonModule, FormsModule, MJButtonDirective, ProjectsModule],
  template: `
    <section class="mj-mr" data-testid="meeting-replay">
      @if (Loading) {
        <div class="mj-mr__state" data-testid="meeting-replay-loading">
          <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
          <span>Loading meeting recap…</span>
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
              @if (HeaderTimeLabel) {
                <span data-testid="replay-meeting-time"><i class="fa-regular fa-clock" aria-hidden="true"></i> {{ HeaderTimeLabel }} (local time)</span>
              }
              <span class="mj-mr__badge mj-mr__badge--{{ ArtifactReadiness.Kind }}" data-testid="replay-artifact-badge">
                <i [class]="ArtifactBadgeIcon" aria-hidden="true"></i> {{ ArtifactBadgeLabel }}
              </span>
              @if (TotalDurationSeconds > 0) {
                <span data-testid="replay-total-duration">
                  <i class="fa-solid fa-film" aria-hidden="true"></i>
                  {{ FormatTime(TotalDurationSeconds) }} total ({{ Playlist.length }} {{ Playlist.length === 1 ? 'segment' : 'segments' }})
                </span>
              }
              @if (LinkedRecordLabel) {
                <span class="mj-mr__badge mj-mr__badge--brand" data-testid="replay-linked-record">
                  <i class="fa-solid fa-link" aria-hidden="true"></i> {{ LinkedRecordLabel }}
                </span>
              }
              @for (pLink of LinkedProjects; track pLink.ProjectID) {
                <mj-project-pill
                  [LinkSummary]="pLink"
                  Size="xs"
                  (OpenHub)="OnOpenProjectPill($event.ID)">
                </mj-project-pill>
              }
            </div>
          </div>
          <div class="mj-mr__header-actions">
            <button
              mjButton
              type="button"
              Size="sm"
              Variant="outline"
              data-testid="replay-save-to-project-btn"
              (click)="OpenSaveToProjectDialog()">
              <i class="fa-solid fa-folder-plus" aria-hidden="true"></i>
              <span>Save recap &amp; action items to Project</span>
            </button>
            @if (HasRecording && HasCaptions) {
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

        @if (RecordingLookupError) {
          <div class="mj-mr__notice mj-mr__notice--error" role="alert" data-testid="replay-recording-lookup-error">
            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
            Couldn't check this meeting's recording ({{ RecordingLookupError }}). The notes below are still available.
          </div>
        } @else if (UnplayableSegmentCount > 0) {
          <div class="mj-mr__notice" role="status" data-testid="replay-recording-unplayable">
            <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
            {{ UnplayableSegmentCount }} recording {{ UnplayableSegmentCount === 1 ? 'segment is' : 'segments are' }} saved but not playable here.
          </div>
        }

        @if (HasRecording) {
          <div class="mj-mr__workspace" data-testid="replay-video-layout">
            <!-- Left pane: player, AI chapters, segments, summary & whiteboard -->
            <div class="mj-mr__player-pane">
              @if (ActiveEntry; as entry) {
                <div class="mj-mr__media-frame" [class.mj-mr__media-frame--audio]="IsAudioEntry(entry)">
                  @if (IsAudioEntry(entry)) {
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
                          <track kind="captions" srclang="en" label="Captions" [src]="CaptionsTrackUrl" [default]="CaptionsVisible" />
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
                        <track kind="captions" srclang="en" label="Captions" [src]="CaptionsTrackUrl" [default]="CaptionsVisible" />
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

                @if (Chapters.length > 0) {
                  <div class="mj-mr__chapters" data-testid="replay-chapters">
                    <div class="mj-mr__chapters-label" data-testid="replay-chapters-label">{{ ChaptersLabel }}</div>
                    <div class="mj-mr__chapter-pills" role="tablist" [attr.aria-label]="ChaptersLabel">
                      @for (chapter of Chapters; track chapter.ID; let idx = $index) {
                        <button
                          mjButton
                          type="button"
                          Size="sm"
                          role="tab"
                          [Variant]="idx === ActiveChapterIndex ? 'primary' : 'outline'"
                          [attr.aria-selected]="idx === ActiveChapterIndex"
                          [attr.data-testid]="'replay-chapter-' + idx"
                          (click)="SeekToChapter(chapter)">
                          <span class="mj-mr__chapter-time">{{ FormatTime(chapter.StartMs / 1000) }}</span>
                          <span>{{ chapter.Label }}</span>
                        </button>
                      }
                    </div>
                  </div>
                }

                <div class="mj-mr__timeline-bar" data-testid="replay-timeline-bar">
                  <span>Now playing: <strong>Segment {{ entry.Segment.SegmentIndex }}</strong></span>
                  <span data-testid="replay-current-time">
                    {{ FormatTime(CumulativeCurrentSeconds) }} / {{ FormatTime(TotalDurationSeconds) }}
                  </span>
                </div>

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
                      <span class="mj-mr__mode-chip">{{ item.Segment.RecordingMode === 'AudioOnly' ? 'Audio Only' : 'Video' }}</span>
                      <span class="mj-mr__duration-chip">{{ FormatTime(item.DurationSeconds) }}</span>
                    </button>
                  }
                </div>
              }

              <ng-container [ngTemplateOutlet]="summaryCard"></ng-container>
              <ng-container [ngTemplateOutlet]="whiteboardCard"></ng-container>
            </div>

            <!-- Right pane: decisions, Ask agent, companion drawer -->
            <aside class="mj-mr__side-pane" aria-label="Meeting recap">
              <ng-container [ngTemplateOutlet]="decisionsCard"></ng-container>
              <ng-container [ngTemplateOutlet]="askCard"></ng-container>
              <ng-container [ngTemplateOutlet]="drawer"></ng-container>
            </aside>
          </div>
        } @else {
          <!-- Notes-only recap: no recording, so no empty media box. -->
          <div class="mj-mr__notes-banner" role="status" data-testid="replay-notes-only">
            <i [class]="ArtifactBadgeIcon" aria-hidden="true"></i>
            <span>{{ NotesOnlyExplanation }}</span>
          </div>
          <div class="mj-mr__workspace mj-mr__workspace--notes" data-testid="replay-notes-layout">
            <div class="mj-mr__player-pane">
              <ng-container [ngTemplateOutlet]="summaryCard"></ng-container>
              <ng-container [ngTemplateOutlet]="decisionsCard"></ng-container>
              @if (TranscriptCues.length > 0) {
                <section class="mj-mr__card" data-testid="recap-notes-transcript">
                  <h3 class="mj-mr__card-title"><i class="fa-solid fa-align-left" aria-hidden="true"></i> Transcript</h3>
                  <ul class="mj-mr__cue-list mj-mr__cue-list--static">
                    @for (cue of TranscriptCues; track cue.ID) {
                      <li class="mj-mr__cue-item mj-mr__cue-item--static" [attr.data-testid]="'replay-cue-' + cue.ID">
                        <span class="mj-mr__cue-time">{{ FormatTime(cue.StartMs / 1000) }}</span>
                        <span class="mj-mr__cue-body">
                          <strong class="mj-mr__cue-speaker">{{ cue.SpeakerLabel }}</strong>
                          <span class="mj-mr__cue-text">{{ cue.Text }}</span>
                        </span>
                      </li>
                    }
                  </ul>
                </section>
              }
            </div>
            <aside class="mj-mr__side-pane" aria-label="Meeting recap">
              <ng-container [ngTemplateOutlet]="askCard"></ng-container>
              <ng-container [ngTemplateOutlet]="whiteboardCard"></ng-container>
              @if (ChatMessages.length > 0) {
                <section class="mj-mr__card" data-testid="recap-notes-chat">
                  <h3 class="mj-mr__card-title"><i class="fa-solid fa-comments" aria-hidden="true"></i> Chat archive</h3>
                  <ul class="mj-mr__chat-list">
                    @for (msg of ChatMessages; track msg.ID) {
                      <li class="mj-mr__chat-item" [attr.data-testid]="'replay-chat-msg-' + msg.ID">
                        <div class="mj-mr__chat-head">
                          <strong class="mj-mr__chat-sender">{{ msg.SenderDisplayName }}</strong>
                          <span class="mj-mr__chat-time">{{ FormatChatTime(msg.SentAt) }}</span>
                        </div>
                        <p class="mj-mr__chat-body">{{ msg.Body }}</p>
                      </li>
                    }
                  </ul>
                </section>
              }
            </aside>
          </div>
        }

        <ng-template #summaryCard>
          <section class="mj-mr__card" data-testid="recap-summary">
            <h3 class="mj-mr__card-title"><i class="fa-solid fa-file-lines" aria-hidden="true"></i> Executive Summary</h3>
            @if (ExecutiveSummary?.trim()) {
              <p class="mj-mr__summary-text" data-testid="recap-summary-text">{{ ExecutiveSummary }}</p>
            } @else {
              <p class="mj-mr__empty-card" data-testid="recap-summary-empty">{{ SummaryEmptyText }}</p>
            }
          </section>
        </ng-template>

        <ng-template #decisionsCard>
          <section class="mj-mr__card" data-testid="recap-decisions">
            <h3 class="mj-mr__card-title"><i class="fa-solid fa-check-double mj-mr__icon-success" aria-hidden="true"></i> Decisions &amp; MJ Records Updated</h3>
            @if (DecisionItems.length === 0) {
              <p class="mj-mr__empty-card" data-testid="recap-decisions-empty">No decisions or MJ record updates were captured for this meeting.</p>
            } @else {
              <ul class="mj-mr__decision-list">
                @for (item of DecisionItems; track item.ID) {
                  <li class="mj-mr__decision" [attr.data-testid]="'recap-decision-' + item.ID">
                    <div class="mj-mr__decision-text">
                      <strong>{{ item.Title }}</strong>
                      @if (item.Detail) {
                        <small>{{ item.Detail }}</small>
                      }
                    </div>
                    @if (item.EntityName && item.RecordID) {
                      <button mjButton type="button" Variant="flat" Size="sm" [attr.data-testid]="'recap-decision-open-' + item.ID" (click)="OpenRecord(item)">
                        <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i> Open
                      </button>
                    }
                  </li>
                }
              </ul>
            }
          </section>
        </ng-template>

        <ng-template #whiteboardCard>
          <section class="mj-mr__card" data-testid="recap-whiteboards">
            <h3 class="mj-mr__card-title"><i class="fa-solid fa-chalkboard" aria-hidden="true"></i> Saved Whiteboard{{ SavedWhiteboards.length === 1 ? '' : 's' }}</h3>
            @if (SavedWhiteboards.length === 0) {
              <p class="mj-mr__empty-card" data-testid="recap-whiteboards-empty">No whiteboards were saved during this meeting.</p>
            } @else {
              <ul class="mj-mr__wb-list">
                @for (wb of SavedWhiteboards; track wb.ArtifactID) {
                  <li class="mj-mr__wb-item mj-mr__wb-item--recap">
                    <div class="mj-mr__wb-info">
                      <strong class="mj-mr__wb-name">{{ wb.Name }}</strong>
                      @if (wb.CreatedAt) {
                        <small class="mj-mr__wb-desc">Saved {{ FormatWhenSaved(wb.CreatedAt) }}</small>
                      }
                    </div>
                    <button mjButton type="button" Variant="secondary" Size="sm" [attr.data-testid]="'recap-wb-inspect-' + wb.ArtifactID" (click)="OpenWhiteboard(wb)">
                      Inspect Board
                    </button>
                  </li>
                }
              </ul>
            }
          </section>
        </ng-template>

        <ng-template #askCard>
          @if (ShowAskAgent) {
            <section class="mj-mr__card mj-mr__card--ask" data-testid="recap-ask-agent">
              <h3 class="mj-mr__card-title"><i class="fa-solid fa-wand-magic-sparkles mj-mr__icon-violet" aria-hidden="true"></i> Ask {{ AgentName }} about this meeting</h3>
              <form class="mj-mr__ask-row" (ngSubmit)="SubmitAskAgent()">
                <label class="mj-mr__sr-only" for="mj-mr-ask">Question for {{ AgentName }}</label>
                <input
                  id="mj-mr-ask"
                  name="AskQuestion"
                  type="text"
                  class="mj-mr__search-input"
                  [placeholder]="AskPlaceholder"
                  data-testid="recap-ask-input"
                  [(ngModel)]="AskQuestion" />
                <button mjButton type="submit" Variant="primary" Size="sm" data-testid="recap-ask-submit"
                  [disabled]="!AskQuestion.trim() || AskingAgent || !AskAgentHandler"
                  [attr.title]="AskAgentHandler ? null : AskUnavailableMessage">{{ AskingAgent ? 'Asking…' : 'Ask' }}</button>
              </form>
              @if (!AskAgentHandler) {
                <p class="mj-mr__ask-note" data-testid="recap-ask-unavailable">{{ AskUnavailableMessage }}</p>
              }
              @if (AskAgentAnswer) {
                <p class="mj-mr__ask-answer" data-testid="recap-ask-answer">{{ AskAgentAnswer }}</p>
              }
              @if (AskAgentNote) {
                <p class="mj-mr__ask-note" role="status" data-testid="recap-ask-note">{{ AskAgentNote }}</p>
              }
            </section>
          }
        </ng-template>

        <ng-template #drawer>
          <div class="mj-mr__drawer" aria-label="Meeting companion archive">
            <div class="mj-mr__tabs" role="tablist" aria-label="Replay companion tabs">
              <button mjButton type="button" Size="sm" [Variant]="ActiveTab === 'transcript' ? 'primary' : 'flat'" role="tab"
                [attr.aria-selected]="ActiveTab === 'transcript'" data-testid="replay-tab-transcript" (click)="SelectTab('transcript')">
                <i class="fa-solid fa-align-left" aria-hidden="true"></i>
                <span>Transcript ({{ TranscriptCues.length }})</span>
              </button>
              <button mjButton type="button" Size="sm" [Variant]="ActiveTab === 'chat' ? 'primary' : 'flat'" role="tab"
                [attr.aria-selected]="ActiveTab === 'chat'" data-testid="replay-tab-chat" (click)="SelectTab('chat')">
                <i class="fa-solid fa-comments" aria-hidden="true"></i>
                <span>Chat Archive ({{ ChatMessages.length }})</span>
              </button>
              <button mjButton type="button" Size="sm" [Variant]="ActiveTab === 'whiteboards' ? 'primary' : 'flat'" role="tab"
                [attr.aria-selected]="ActiveTab === 'whiteboards'" data-testid="replay-tab-whiteboards" (click)="SelectTab('whiteboards')">
                <i class="fa-solid fa-chalkboard" aria-hidden="true"></i>
                <span>Saved Whiteboards ({{ SavedWhiteboards.length }})</span>
              </button>
            </div>

            @if (ActiveTab === 'transcript') {
              <div class="mj-mr__drawer-panel" role="tabpanel" data-testid="replay-panel-transcript">
                <div class="mj-mr__search">
                  <label class="mj-mr__sr-only" for="mj-mr-transcript-search">Search transcript</label>
                  <input id="mj-mr-transcript-search" type="search" class="mj-mr__search-input" placeholder="Search transcript by speaker or text…"
                    data-testid="replay-transcript-search" [(ngModel)]="TranscriptSearchQuery" />
                </div>
                @if (FilteredTranscriptCues.length === 0) {
                  <p class="mj-mr__empty-tab" data-testid="replay-transcript-empty">No matching transcript lines.</p>
                } @else {
                  <ul class="mj-mr__cue-list">
                    @for (cue of FilteredTranscriptCues; track cue.ID) {
                      <li class="mj-mr__cue-item" [class.mj-mr__cue-item--active]="IsActiveCue(cue)" [attr.data-testid]="'replay-cue-' + cue.ID">
                        <button mjButton type="button" Variant="flat" Size="sm" class="mj-mr__cue-btn" [attr.data-testid]="'replay-cue-seek-' + cue.ID" (click)="OnTranscriptCueClick(cue)">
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
                  <input id="mj-mr-chat-search" type="search" class="mj-mr__search-input" placeholder="Search chat archive…"
                    data-testid="replay-chat-search" [(ngModel)]="ChatSearchQuery" />
                </div>
                @if (FilteredChatMessages.length === 0) {
                  <p class="mj-mr__empty-tab" data-testid="replay-chat-empty">No chat messages archived for this meeting.</p>
                } @else {
                  <ul class="mj-mr__chat-list">
                    @for (msg of FilteredChatMessages; track msg.ID) {
                      <li class="mj-mr__chat-item" [attr.data-testid]="'replay-chat-msg-' + msg.ID">
                        <div class="mj-mr__chat-head">
                          <strong class="mj-mr__chat-sender">{{ msg.SenderDisplayName }}</strong>
                          <span class="mj-mr__chat-time">{{ FormatChatTime(msg.SentAt) }}</span>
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
                        <button mjButton type="button" Variant="outline" Size="sm" [attr.data-testid]="'replay-wb-open-' + wb.ArtifactID" (click)="OpenWhiteboard(wb)">
                          <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i>
                          <span>Open</span>
                        </button>
                      </li>
                    }
                  </ul>
                }
              </div>
            }
          </div>
        </ng-template>
      } @else {
        <div class="mj-mr__state" data-testid="meeting-replay-empty">
          <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
          <span>Select a completed meeting to open its recap.</span>
        </div>
      }
      <mj-link-to-project-dialog
        [Visible]="ShowSaveToProjectDialog"
        EntityName="MJ: Meetings"
        [RecordID]="ResolvedMeeting?.ID || ''"
        [DisplayLabel]="ResolvedMeeting?.Title || 'Meeting'"
        DefaultLinkType="Source"
        [Provider]="Provider"
        (VisibleChange)="ShowSaveToProjectDialog = $event"
        (Linked)="OnMeetingLinkedToProject($event)"
        (Unlinked)="OnMeetingUnlinkedFromProject()">
      </mj-link-to-project-dialog>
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
      .mj-mr__badge {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.125rem 0.5rem;
        border-radius: 999px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-secondary);
        font-weight: 600;
      }
      .mj-mr__badge--video_recap,
      .mj-mr__badge--audio_recap {
        background: var(--mj-status-success-bg);
        border-color: var(--mj-status-success-border);
        color: var(--mj-status-success-text);
      }
      .mj-mr__badge--notes_only {
        background: var(--mj-status-info-bg);
        border-color: var(--mj-status-info-border);
        color: var(--mj-status-info-text);
      }
      .mj-mr__badge--processing {
        background: var(--mj-status-warning-bg);
        border-color: var(--mj-status-warning-border);
        color: var(--mj-status-warning-text);
      }
      .mj-mr__badge--brand {
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        border-color: color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
      }
      .mj-mr__side-pane {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        min-width: 0;
      }
      .mj-mr__card {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
        padding: 1rem 1.125rem;
        border-radius: 12px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
      }
      .mj-mr__card--ask {
        border-color: color-mix(in srgb, var(--mj-text-violet) 30%, var(--mj-border-default));
        background: color-mix(in srgb, var(--mj-text-violet) 4%, var(--mj-bg-surface));
      }
      .mj-mr__card-title {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-mr__icon-success {
        color: var(--mj-status-success);
      }
      .mj-mr__icon-violet {
        color: var(--mj-text-violet);
      }
      .mj-mr__summary-text {
        margin: 0;
        font-size: 0.875rem;
        line-height: 1.55;
        color: var(--mj-text-secondary);
        white-space: pre-line;
      }
      .mj-mr__empty-card {
        margin: 0;
        font-size: 0.8125rem;
        color: var(--mj-text-muted);
      }
      .mj-mr__decision-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }
      .mj-mr__decision {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.625rem 0.75rem;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-mr__decision-text {
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
        min-width: 0;
        font-size: 0.875rem;
      }
      .mj-mr__decision-text small {
        font-size: 0.75rem;
        color: var(--mj-text-muted);
      }
      .mj-mr__ask-row {
        display: flex;
        gap: 0.5rem;
      }
      .mj-mr__ask-note {
        margin: 0;
        font-size: 0.75rem;
        color: var(--mj-text-muted);
      }
      .mj-mr__ask-answer {
        margin: 0;
        padding: 0.5rem 0.75rem;
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-primary);
        font-size: 0.8125rem;
        white-space: pre-wrap;
      }
      .mj-mr__notice {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin: 0 0 0.75rem;
        padding: 0.5rem 0.75rem;
        border-radius: var(--mj-radius-md);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        font-size: 0.8125rem;
      }
      .mj-mr__notice--error {
        border-color: var(--mj-status-error-border);
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text);
      }
      .mj-mr__chapters {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
      }
      .mj-mr__chapters-label {
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--mj-text-muted);
      }
      .mj-mr__chapter-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 0.375rem;
      }
      .mj-mr__chapter-time {
        font-family: monospace;
        font-size: 0.75rem;
        opacity: 0.85;
      }
      .mj-mr__notes-banner {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        padding: 0.75rem 1rem;
        border-radius: 12px;
        background: var(--mj-status-info-bg);
        border: 1px solid var(--mj-status-info-border);
        color: var(--mj-status-info-text);
        font-size: 0.875rem;
      }
      .mj-mr__workspace--notes {
        grid-template-columns: minmax(0, 1.35fr) minmax(280px, 1fr);
      }
      .mj-mr__cue-list--static {
        max-height: 420px;
        overflow-y: auto;
      }
      .mj-mr__cue-item--static {
        display: flex;
        gap: 0.625rem;
        padding: 0.5rem 0.625rem;
      }
      .mj-mr__wb-item--recap {
        background: var(--mj-bg-surface-sunken);
      }
      @media (max-width: 767px) {
        .mj-mr__workspace--notes {
          grid-template-columns: minmax(0, 1fr);
        }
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
  /** Executive summary of the meeting (e.g. produced by the AI co-host); an empty state renders when absent. */
  @Input() public ExecutiveSummary: string | null = null;
  /** Decisions, tasks and MJ record updates captured during the meeting; an empty state renders when absent. */
  @Input() public Decisions: MeetingRecapDecisionItem[] | null = null;
  /** Explicit AI chapters; when absent, chapters are derived from the transcript cues. */
  @Input() public ChaptersOverride: MeetingRecapChapter[] | null = null;
  /** Entity display name of the MJ record the meeting is linked to (e.g. `Deals`). */
  @Input() public SourceEntityName: string | null = null;
  /** Human label of the linked MJ record. */
  @Input() public SourceRecordLabel: string | null = null;
  /** Name of the agent the Ask box addresses. */
  @Input() public AgentName = 'Sage';
  /** Whether the `Ask <agent> about this meeting` box renders. */
  @Input() public ShowAskAgent = true;
  /**
   * Answers (or delivers) a recap question and acknowledges it. The draft is cleared and a confirmation shown ONLY when
   * this resolves `{ Success: true }`; on failure the user's text stays. Without one, the Ask box is disabled and says
   * asking is unavailable here — it never pretends a question was sent.
   */
  @Input() public AskAgentHandler: ((request: MeetingRecapAskAgentRequest) => Promise<MeetingRecapAskAgentResult>) | null = null;

  /** Emits when the user clicks Open on a saved whiteboard artifact. */
  @Output() public WhiteboardOpened = new EventEmitter<MeetingReplayWhiteboardItem>();
  /** Emits when active playlist segment changes (click, transcript seek, or auto-advance). */
  @Output() public SegmentChanged = new EventEmitter<{ SegmentIndex: number; Segment: MeetingReplaySegment }>();
  /** Emits when the host requests closing the replay workspace. */
  @Output() public CloseRequested = new EventEmitter<void>();
  /** Emits the question typed into `Ask <agent> about this meeting`; the host routes it to the agent. */
  @Output() public AskAgentRequested = new EventEmitter<MeetingRecapAskAgentRequest>();
  /** Emits when the user opens the MJ record behind a decision / record-update item. */
  @Output() public RecordOpened = new EventEmitter<MeetingRecapDecisionItem>();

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
  /** Text of the `Ask <agent>` box. */
  public AskQuestion = '';
  /** The outcome line under the Ask box (delivered, or why not). */
  public AskAgentNote: string | null = null;
  /** The agent's inline answer to the last question, when the handler returned one. */
  public AskAgentAnswer: string | null = null;
  /** True while a question awaits the handler's acknowledgement. */
  public AskingAgent = false;
  /** Why recording segments could not be looked up (distinct from "no recording"), or `null`. */
  public RecordingLookupError: string | null = null;
  /** Ready segments that have no playable media (no resolvable URL, or a non-audio/video type). */
  public UnplayableSegmentCount = 0;

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);
  private initialized = false;
  private loadSeq = 0;
  /**
   * Ask generation: bumped whenever the recap switches to a different meeting. An Ask still in flight for the previous
   * meeting is then discarded on arrival — it never shows its answer in, or clears the draft of, the new meeting.
   */
  private askGeneration = 0;
  /** The meeting the Ask box currently belongs to. */
  private askMeetingId: string | null = null;
  private pendingSeekOffsetSec: number | null = null;
  /** Play once the next segment's media has loaded (auto-advance), never before Angular swaps the source. */
  private pendingAutoPlay = false;
  private generatedCaptionObjectUrl: string | null = null;
  private transcriptOriginMs: number | null = null;
  private resolvedCaptionsFileUrl: string | null = null;
  private recordingProcessing = false;
  private chapterCache: { Cues: readonly MeetingReplayTranscriptCue[]; Chapters: MeetingRecapChapter[] } | null = null;

  /** Active playlist entry currently loaded in the media player. */
  public get ActiveEntry(): ReplayPlaylistEntry | null {
    return this.Playlist[this.ActivePlaylistIndex] ?? null;
  }

  /** True when the meeting has playable recording media (the video recap layout); otherwise the notes-only recap renders. */
  public get HasRecording(): boolean {
    return this.Playlist.length > 0;
  }

  /** Whether a playlist entry plays as audio (audio-only mode, or an `audio/*` file), else as video. */
  public IsAudioEntry(entry: ReplayPlaylistEntry): boolean {
    return ResolveReplaySegmentMediaKind(entry.Segment) === 'audio';
  }

  /**
   * The timestamp-pill heading: `AI Chapters` only for real chapter metadata the host supplied
   * ({@link ChaptersOverride}); evenly spaced excerpts derived from the transcript are `Transcript Highlights`.
   */
  public get ChaptersLabel(): string {
    return this.ChaptersOverride ? 'AI Chapters' : 'Transcript Highlights';
  }

  /** Honest artifact readiness for the badge (`Video + Recap` / `Notes only` / `Processing` / `No recording`). */
  public get ArtifactReadiness(): MeetingArtifactReadiness {
    return ResolveMeetingArtifactReadiness({
      HasRecording: this.HasRecording,
      RecordingProcessing: !this.HasRecording && this.recordingProcessing,
      RecordingMediaKind: this.Playlist.some((entry) => !this.IsAudioEntry(entry)) ? 'video' : 'audio',
      TranscriptID: this.TranscriptCues.length > 0 ? (this.ResolvedMeeting?.TranscriptID ?? null) : null,
      // Archived chat counts as notes: a meeting with chat but no media is "Notes only", never "No recording".
      HasNotes: this.HasCapturedNotes,
      HasSummary: Boolean(this.ExecutiveSummary?.trim()),
      HasWhiteboard: this.SavedWhiteboards.length > 0,
    });
  }

  /** Badge label for {@link ArtifactReadiness}. */
  public get ArtifactBadgeLabel(): string {
    return ARTIFACT_BADGE_LABELS[this.ArtifactReadiness.Kind];
  }

  /** Font Awesome icon for {@link ArtifactReadiness}. */
  public get ArtifactBadgeIcon(): string {
    switch (this.ArtifactReadiness.Kind) {
      case 'video_recap':
        return 'fa-solid fa-circle-play';
      case 'audio_recap':
        return 'fa-solid fa-headphones';
      case 'processing':
        return 'fa-solid fa-hourglass-half';
      case 'notes_only':
        return 'fa-solid fa-note-sticky';
      default:
        return 'fa-solid fa-video-slash';
    }
  }

  /** Whether the meeting left any text record: transcript, archived chat, or decisions/notes. */
  public get HasCapturedNotes(): boolean {
    return this.TranscriptCues.length > 0 || this.ChatMessages.length > 0 || this.DecisionItems.length > 0;
  }

  /** What the notes-only recap actually holds, in reading order (e.g. `['archived chat', 'notes']`). */
  public get CapturedArtifactLabels(): string[] {
    const labels: string[] = [];
    if (this.TranscriptCues.length > 0) {
      labels.push('the transcript');
    }
    if (this.ChatMessages.length > 0) {
      labels.push('archived chat');
    }
    if (this.DecisionItems.length > 0 || this.ExecutiveSummary?.trim()) {
      labels.push('notes');
    }
    if (this.SavedWhiteboards.length > 0) {
      labels.push('saved whiteboards');
    }
    return labels;
  }

  /**
   * Whether the recording's absence is KNOWN: the lookup succeeded and found no saved-but-unplayable segments. When the
   * lookup failed, or segments exist that this player cannot play, the recap shows that honest notice instead and the
   * notes-only banner must not contradict it by claiming there is no recording.
   */
  public get RecordingConfirmedAbsent(): boolean {
    return !this.RecordingLookupError && this.UnplayableSegmentCount === 0;
  }

  /** Plain, honest explanation for the notes-only layout: names what WAS captured instead of claiming nothing was. */
  public get NotesOnlyExplanation(): string {
    switch (this.ArtifactReadiness.Kind) {
      case 'processing':
        return 'The recording is still processing. Notes, transcript and whiteboards are below; the video appears here once it is ready.';
      case 'notes_only':
        return this.capturedNotesSentence();
      default:
        return this.RecordingConfirmedAbsent
          ? 'No recording — nothing was captured for this meeting yet.'
          : 'No transcript, chat or notes were captured for this meeting.';
    }
  }

  /**
   * "<what was captured> is/are available below", prefixed with "No audio or video recording — " only when the
   * recording is {@link RecordingConfirmedAbsent known to be absent}.
   */
  private capturedNotesSentence(): string {
    const labels = this.CapturedArtifactLabels;
    const verb = labels.length === 1 && !labels[0].endsWith('s') ? 'is' : 'are';
    const captured = `${joinRecapLabels(labels)} ${verb} available below.`;
    if (this.RecordingConfirmedAbsent) {
      return `No audio or video recording — ${captured}`;
    }
    return `${captured.charAt(0).toUpperCase()}${captured.slice(1)}`;
  }

  /**
   * The Executive Summary card's empty state. It never points "below" (Ask lives in the side column) and never promises
   * a transcript that does not exist.
   */
  public get SummaryEmptyText(): string {
    if (!this.HasCapturedNotes) {
      return 'No executive summary or transcript was captured for this meeting.';
    }
    return this.ShowAskAgent
      ? `No executive summary was captured yet. Ask ${this.AgentName} to summarize this meeting.`
      : 'No executive summary was captured yet.';
  }

  /** Meeting window (or end time) in the viewer's local zone. */
  public get HeaderTimeLabel(): string {
    const m = this.ResolvedMeeting;
    if (!m) {
      return '';
    }
    const start = m.StartedAt ?? m.ScheduledStartAt ?? null;
    const end = m.EndedAt ?? m.ScheduledEndAt ?? null;
    return start ? FormatMeetingRange(start, end) : FormatMeetingTimestamp(end);
  }

  /** `Deals: Acme Q4 Renewal`-style label of the linked MJ record, or `null`. */
  public get LinkedRecordLabel(): string | null {
    const entity = this.SourceEntityName?.trim();
    const record = this.SourceRecordLabel?.trim();
    if (entity && record) {
      return `${entity}: ${record}`;
    }
    return record || entity || null;
  }

  /** Decisions & record updates (never `null`). */
  public get DecisionItems(): MeetingRecapDecisionItem[] {
    return this.Decisions ?? [];
  }

  /** AI chapters: explicit when supplied, otherwise derived from the transcript (memoized per cue array). */
  public get Chapters(): MeetingRecapChapter[] {
    if (this.ChaptersOverride) {
      return [...this.ChaptersOverride].sort((a, b) => a.StartMs - b.StartMs);
    }
    if (!this.chapterCache || this.chapterCache.Cues !== this.TranscriptCues) {
      this.chapterCache = { Cues: this.TranscriptCues, Chapters: DeriveMeetingRecapChapters(this.TranscriptCues) };
    }
    return this.chapterCache.Chapters;
  }

  /** Index of the chapter currently playing (synced to the active transcript cue / playback position). */
  public get ActiveChapterIndex(): number {
    const transcriptMs = this.ActiveCue?.StartMs ?? this.currentTranscriptMs();
    return FindActiveChapterIndex(this.Chapters, transcriptMs);
  }

  /** Placeholder for the Ask box. */
  public get AskPlaceholder(): string {
    return `e.g., Draft a follow-up email with the decisions…`;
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

  public LinkedProjects: ProjectRecordLinkSummary[] = [];
  public ShowSaveToProjectDialog = false;

  @Output() public ProjectOpened = new EventEmitter<string>();

  public OpenSaveToProjectDialog(): void {
    if (!this.ResolvedMeeting) {
      return;
    }
    this.ShowSaveToProjectDialog = true;
    this.cdr.markForCheck();
  }

  public OnOpenProjectPill(projectId: string): void {
    this.ProjectOpened.emit(projectId);
  }

  public async OnMeetingLinkedToProject(ev: { ProjectID: string; ProjectName: string }): Promise<void> {
    const meeting = this.ResolvedMeeting;
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    if (meeting && provider && user) {
      for (const wb of this.SavedWhiteboards) {
        await ProjectHubEngine.Instance.LinkRecordToProject(
          {
            ProjectID: ev.ProjectID,
            EntityNameOrID: 'MJ: Artifacts',
            RecordID: wb.ArtifactID,
            DisplayLabel: wb.Name,
            ProjectLinkTypeName: 'Output',
            Notes: `Meeting whiteboard from ${meeting.Title}`,
          },
          user,
          provider,
        ).catch(() => undefined);
      }
      await this.loadMeetingProjects(meeting.ID);
    }
  }

  public OnMeetingUnlinkedFromProject(): void {
    if (this.ResolvedMeeting) {
      void this.loadMeetingProjects(this.ResolvedMeeting.ID);
    }
  }

  private async loadMeetingProjects(meetingId: string): Promise<void> {
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    if (!provider || !user || !meetingId) {
      this.LinkedProjects = [];
      return;
    }
    try {
      const map = await ProjectHubEngine.Instance.GetProjectsForRecords(
        'MJ: Meetings',
        [meetingId],
        user,
        provider,
      );
      this.LinkedProjects = map.Get(meetingId) ?? [];
    } catch {
      this.LinkedProjects = [];
    } finally {
      this.cdr.markForCheck();
    }
  }

  public ngOnDestroy(): void {
    this.revokeCaptionObjectUrl();
  }

  /** Formats a chat message time in the viewer's local zone. */
  public FormatChatTime(sentAt: string | null | undefined): string {
    return FormatMeetingTimestamp(sentAt, { Style: 'time' });
  }

  /** Formats a save timestamp in the viewer's local zone. */
  public FormatWhenSaved(value: string | null | undefined): string {
    return FormatMeetingTimestamp(value);
  }

  /** Seeks playback to an AI chapter. */
  public SeekToChapter(chapter: MeetingRecapChapter): void {
    this.seekTranscriptMs(chapter.StartMs);
  }

  /** The message shown when no {@link AskAgentHandler} is wired. */
  public get AskUnavailableMessage(): string {
    return `Asking ${this.AgentName} about this meeting isn't available here.`;
  }

  /**
   * Sends the Ask-box question through {@link AskAgentHandler} and waits for its acknowledgement. Only an accepted
   * question clears the draft; a failure (or no handler) keeps the text and says why.
   */
  public async SubmitAskAgent(): Promise<void> {
    const question = this.AskQuestion.trim();
    const meetingId = this.ResolvedMeeting?.ID;
    if (!question || !meetingId || this.AskingAgent) {
      return;
    }
    const handler = this.AskAgentHandler;
    if (!handler) {
      this.AskAgentNote = this.AskUnavailableMessage;
      this.cdr.markForCheck();
      return;
    }
    const request: MeetingRecapAskAgentRequest = { MeetingID: meetingId, Question: question };
    this.syncAskTarget(meetingId);
    const generation = this.askGeneration;
    this.AskingAgent = true;
    this.AskAgentNote = null;
    this.cdr.markForCheck();
    try {
      const result = await handler(request);
      if (this.isAskCurrent(generation, meetingId)) {
        this.applyAskResult(result, request);
      }
    } catch (err) {
      if (this.isAskCurrent(generation, meetingId)) {
        this.AskAgentNote = `${this.AgentName} could not take the question: ${err instanceof Error ? err.message : String(err)}`;
      }
    } finally {
      if (generation === this.askGeneration) {
        this.AskingAgent = false;
      }
      this.cdr.markForCheck();
    }
  }

  /** Whether an Ask started under `generation` for `meetingId` still belongs to the recap on screen. */
  private isAskCurrent(generation: number, meetingId: string): boolean {
    return generation === this.askGeneration && UUIDsEqual(this.ResolvedMeeting?.ID ?? meetingId, meetingId);
  }

  /**
   * Points the Ask box at `meetingId`. A different meeting starts a new Ask generation: the previous meeting's pending
   * question, answer and note are dropped (its reply is discarded when it arrives); the draft text is left as typed.
   */
  private syncAskTarget(meetingId: string | null): void {
    if (!meetingId) {
      return;
    }
    if (this.askMeetingId && UUIDsEqual(this.askMeetingId, meetingId)) {
      return;
    }
    const switching = this.askMeetingId !== null;
    this.askMeetingId = meetingId;
    if (switching) {
      this.askGeneration++;
      this.AskingAgent = false;
      this.AskAgentAnswer = null;
      this.AskAgentNote = null;
    }
  }

  private applyAskResult(result: MeetingRecapAskAgentResult, request: MeetingRecapAskAgentRequest): void {
    if (!result?.Success) {
      this.AskAgentNote = result?.ErrorMessage?.trim() || `${this.AgentName} could not take the question. Your question is still here.`;
      return;
    }
    this.AskQuestion = '';
    this.AskAgentAnswer = result.Answer?.trim() || null;
    this.AskAgentNote = this.AskAgentAnswer ? null : `${this.AgentName} has your question.`;
    this.AskAgentRequested.emit(request);
  }

  /** Emits {@link RecordOpened} for a decision that points at an MJ record. */
  public OpenRecord(item: MeetingRecapDecisionItem): void {
    this.RecordOpened.emit(item);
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
    this.seekTranscriptMs(cue.StartMs);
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
    if (this.pendingAutoPlay && media && typeof media.play === 'function') {
      this.pendingAutoPlay = false;
      void Promise.resolve(media.play()).catch(() => undefined);
    }
  }

  /** Seamlessly auto-advances from Segment N to Segment N+1 when a segment finishes playing. */
  public OnMediaEnded(): void {
    const nextIndex = this.ActivePlaylistIndex + 1;
    if (nextIndex < this.Playlist.length) {
      // Play once the NEW source has loaded (loadedmetadata), not on the old element state before Angular swaps it.
      this.pendingAutoPlay = true;
      this.SelectSegment(nextIndex, 0);
    }
  }

  /** Loads meeting metadata, enforces participant/host access, and hydrates playlist + companion tabs. */
  public async LoadReplay(): Promise<void> {
    const seq = ++this.loadSeq;
    this.syncAskTarget(this.Meeting?.ID ?? this.MeetingID ?? null);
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
      void this.loadMeetingProjects(meeting.ID);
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
      const playable = segments.filter((seg) => IsPlayableReplaySegment(seg));
      this.UnplayableSegmentCount = segments.filter((seg) => seg.Status === 'Ready').length - playable.filter((seg) => seg.Status === 'Ready').length;
      this.Playlist = BuildReplayPlaylist(playable);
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

  /** Maps a transcript-timeline offset onto the owning segment & local offset, then seeks. */
  private seekTranscriptMs(transcriptMs: number): void {
    const target = ResolveTranscriptCueSeekTarget(this.Playlist, transcriptMs, this.transcriptOriginMs);
    if (!target) {
      this.SeekToCumulativeSeconds(transcriptMs / MS_PER_SECOND);
      return;
    }
    this.SelectSegment(target.PlaylistIndex, target.OffsetSeconds);
  }

  /** Approximate transcript-timeline position of the playhead (used between cues). */
  private currentTranscriptMs(): number | null {
    if (!this.HasRecording) {
      return null;
    }
    const entry = this.ActiveEntry;
    const localSec = entry ? Math.max(0, this.CumulativeCurrentSeconds - entry.CumulativeStartSeconds) : 0;
    return ResolveTranscriptMsForPlayback(this.Playlist, this.ActivePlaylistIndex, localSec, this.transcriptOriginMs);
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
    this.recordingProcessing = false;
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

  /**
   * Loads the recording segments with resolved media URLs. A lookup failure is recorded in
   * {@link RecordingLookupError} (shown as its own notice, never as "No recording") and the rest of the recap loads.
   */
  private async loadSegmentsWithUrls(meetingID: string): Promise<MeetingReplaySegment[]> {
    this.RecordingLookupError = null;
    let rawSegments: MeetingReplaySegment[];
    try {
      rawSegments = this.SegmentsOverride
        ? this.SegmentsOverride.map((s) => ({ ...s }))
        : await this.resolveMeetingClient().MeetingRecordingSegments(meetingID);
    } catch (err) {
      this.RecordingLookupError = err instanceof Error ? err.message : String(err);
      this.recordingProcessing = false;
      return [];
    }

    this.recordingProcessing = rawSegments.some((s) => s.Status === 'Processing' || s.Status === 'Recording');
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

  /**
   * Loads the meeting's saved whiteboards: artifacts carrying the stable meeting marker
   * (`BuildWhiteboardArtifactMeetingMarker`) plus — for boards saved before the marker existed — the legacy
   * room-name description match, in one batched round trip, unioned and de-duplicated by artifact ID.
   */
  private async loadSavedWhiteboards(meeting: MeetingInfo): Promise<MeetingReplayWhiteboardItem[]> {
    if (this.SavedWhiteboardsOverride) {
      return this.SavedWhiteboardsOverride.slice();
    }
    const params = this.buildWhiteboardQueries(meeting);
    if (params.length === 0 || !this.ProviderToUse) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const results = await rv.RunViews<WhiteboardArtifactRow>(params, this.ProviderToUse.CurrentUser);
    const seen = new UUIDSet();
    const rows: WhiteboardArtifactRow[] = [];
    for (const result of results ?? []) {
      for (const row of result?.Success ? (result.Results ?? []) : []) {
        if (!IsWhiteboardArtifactForMeeting(row.Description, meeting.ID, meeting.RoomName)) {
          continue;
        }
        if (!seen.Has(row.ID)) {
          seen.Add(row.ID);
          rows.push(row);
        }
      }
    }
    rows.sort((a, b) => (Date.parse(b.__mj_CreatedAt ?? '') || 0) - (Date.parse(a.__mj_CreatedAt ?? '') || 0));
    return rows.map((row) => ({
      ArtifactID: row.ID,
      Name: row.Name,
      Description: row.Description,
      CreatedAt: row.__mj_CreatedAt ?? null,
    }));
  }

  /** Marker query first, then the legacy room-name match (escaped `LIKE`: room names can contain `_`). */
  private buildWhiteboardQueries(meeting: MeetingInfo): RunViewParams[] {
    const typeFilter = `TypeID='${EscapeSQLString(MJ_WHITEBOARD_ARTIFACT_TYPE_ID)}'`;
    const base: Omit<RunViewParams, 'ExtraFilter'> = {
      EntityName: 'MJ: Artifacts',
      Fields: ['ID', 'Name', 'Description', '__mj_CreatedAt'],
      OrderBy: '__mj_CreatedAt DESC',
      ResultType: 'simple',
    };
    const params: RunViewParams[] = [];
    const marker = BuildWhiteboardArtifactMeetingMarker(meeting.ID);
    if (marker) {
      // The marker carries no LIKE wildcards (`meet-meeting-id:<lower-case uuid>`), so a plain contains match is literal.
      params.push({ ...base, ExtraFilter: `${typeFilter} AND Description LIKE '%${EscapeSQLString(marker)}%'` });
    }
    // Legacy boards (saved before the marker): the EXACT legacy description only — never a contains match, which
    // would pull in boards from other rooms whose names contain this one.
    const legacy = BuildLegacyWhiteboardArtifactDescription(meeting.RoomName);
    if (legacy) {
      params.push({ ...base, ExtraFilter: `${typeFilter} AND Description = '${EscapeSQLString(legacy)}'` });
    }
    return params;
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
