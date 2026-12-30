/**
 * Pure L0 collaboration, document outline, suggestion, anchored comment, and diff types
 * lifted from `@memberjunction/ng-artifacts` into `@memberjunction/artifacts-core`.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

import type { DocumentCodeFence } from '../docs/document-tokenizer.js';
import type { DocumentBlockKind, DocumentBlockSpec } from '../docs/document-blocks.js';

/** Maximum WebSocket reconnect backoff attempts before marking live sync unavailable. */
export const MAX_RECONNECT_ATTEMPTS = 10; // Retry ceiling for exponential-backoff collaboration socket reconnects

/** Server error code returned when collaboration ticket signing secret is not configured. */
export const COLLAB_SECRET_UNCONFIGURED_CODE = 'COLLAB_SECRET_UNCONFIGURED';

/** User-facing warning message displayed when concurrent edits reject incoming agent edit hunks. */
export const MERGE_CONFLICT_WARNING_MESSAGE =
  "Some agent edits weren't applied because you were editing the same text.";

/** Mode for invoking an AI agent inside an anchored comment thread. */
export type CommentAgentMode = 'suggest' | 'edit' | 'comment';

/**
 * Connection status for a collaborative document editing session.
 */
export type CollaborationConnectionStatus =
  | 'connected'
  | 'connecting'
  | 'local'
  | 'readonly'
  | 'revoked'
  | 'disconnected'
  | 'error';

/**
 * Strongly-typed event emitted when the collaboration server rejects one or more incoming
 * agent edit hunks because concurrent live human edits touched the same region.
 */
export interface CollaborationMergeConflictEvent {
  ArtifactID: string;
  VersionID?: string;
  VersionNumber?: number;
  RejectedHunksCount: number;
  Source?: string;
  RoomEpoch?: string;
  Timestamp: string;
  ActorUserID?: string;
  LocalUserID?: string;
}

export type CollaborationRoomKind = 'text' | 'deck' | 'workbook' | 'workflow' | 'diagram';

/**
 * Structural coordinate for live agent presence across Docs, Slides, Sheets, Diagrams, Workflows, Media, and Whiteboards.
 */
export type ArtifactPresenceDomain =
  | 'spreadsheet'
  | 'document'
  | 'slides'
  | 'whiteboard'
  | 'workflow'
  | 'diagram'
  | 'media'
  | 'generic';

export interface CollaboratorAgentLocation {
  Domain: ArtifactPresenceDomain;
  PageID?: string;
  StepID?: string;
  PathID?: string;
  Field?: string;
  SheetID?: string;
  SheetName?: string;
  Range?: string;
  SlideID?: string;
  SlideNumber?: number;
  ElementID?: string;
  SectionHeading?: string;
  BlockID?: string;
  StartLine?: number;
  EndLine?: number;
  BeatID?: string;
  LineID?: string;
  IterationID?: string;
  VariantID?: string;
}

export interface CollaboratorDiagramPreview {
  PageID?: string;
  SelectedIDs?: string[];
  Cursor?: { X: number; Y: number };
  DragPreview?: Array<{ ID: string; Position: { X: number; Y: number } }>;
  ActiveTool?: string;
  TimestampMs?: number;
}

/**
 * Active collaborator presence metadata broadcast via Yjs awareness.
 */
export interface CollaboratorPresence {
  ClientID: number;
  UserID: string;
  Name: string;
  Email?: string;
  Color: string;
  ActiveBlockID?: string;
  CanEdit: boolean;
  IsAgent?: boolean;
  AgentPresenceKey?: string;
  AgentRunID?: string;
  AgentName?: string;
  ActingForUserID?: string;
  ActingForUserName?: string;
  ActingForUserEmail?: string;
  AgentPhase?: 'enter' | 'working' | 'settled' | 'exit';
  ToolName?: string;
  ActionSummary?: string;
  AgentLocation?: CollaboratorAgentLocation;
  DiagramPreview?: CollaboratorDiagramPreview;
  TimestampMs?: number;
}

/**
 * Item in the Left Table of Contents (TOC) & Block Outline rail.
 */
export interface DocumentOutlineItem {
  ID: string;
  Kind: 'heading' | 'block';
  Level: number;
  Title: string;
  StartLine: number;
  BlockType?: DocumentBlockKind;
  BlockMode?: DocumentBlockSpec['Mode'];
}

/**
 * Rendered segment of a collaborative document (either a Markdown block or a `:::mj-block` directive).
 */
export interface DocumentRenderSegment {
  SegmentID: string;
  Kind: 'markdown' | 'mj-block' | 'comment';
  Fence?: DocumentCodeFence;
  BlockKind: 'heading' | 'paragraph' | 'callout' | 'code' | 'table' | 'list' | 'mj-block' | 'comment';
  StartLine: number;
  EndLine: number;
  RawMarkdown: string;
  HeadingLevel?: number;
  HeadingText?: string;
  Descriptor?: DocumentBlockSpec;
}

/**
 * Slash command entry available when typing `/` in the Docs editor.
 */
export interface DocumentSlashCommand {
  Command: string;
  Label: string;
  Description: string;
  Category: 'Structure' | 'Live Data' | 'Embedded Artifact' | 'AI Assistant';
  Icon: string;
  BlockType?: DocumentBlockKind;
  Snippet?: string;
}

/**
 * Tracked suggestion item in Suggest mode or proposed by an `@mention` agent.
 */
export interface DocumentSuggestionItem {
  SuggestionID: string;
  BlockID: string;
  Heading?: string;
  Quote?: string;
  AuthorName: string;
  AuthorUserID?: string;
  CreatedAt: string;
  OriginalMarkdown: string;
  ProposedMarkdown: string;
  Rationale: string;
  Status: 'Pending' | 'Accepted' | 'Rejected';
}

/**
 * Anchored `DocBlock` comment thread (`MJ: Conversations` + `MJ: Conversation Details`).
 */
export interface DocumentAnchoredThread {
  ConversationID: string;
  AnchorKey: string;
  AnchorLabel: string;
  QuotedText: string;
  Status: 'Open' | 'Resolved';
  AgentMode: 'suggest' | 'edit' | 'comment';
  CreatedAt: string;
  Messages: Array<{
    DetailID: string;
    UserName: string;
    Role: 'User' | 'Agent';
    Message: string;
    CreatedAt: string;
    Mentions: string[];
  }>;
}

/**
 * Single line in a side-by-side / unified version diff.
 */
export interface DocumentDiffLine {
  Type: 'same' | 'added' | 'removed';
  OldLineNumber: number | null;
  NewLineNumber: number | null;
  Content: string;
}

/**
 * Summary and line breakdown of a version diff comparison.
 */
export interface DocumentDiffResult {
  AddedLines: number;
  RemovedLines: number;
  UnchangedLines: number;
  Lines: DocumentDiffLine[];
}

/**
 * Contiguous span in a word-level inline redline diff (`equal`, `delete`, or `insert`).
 */
export interface DocumentWordDiffSpan {
  Type: 'equal' | 'delete' | 'insert';
  Text: string;
  HunkID?: string;
}

/**
 * Granular word/phrase-level tracked edit hunk inside a block, supporting independent
 * Accept / Reject just like Word Track Changes and Google Docs Suggesting Mode.
 */
export interface DocumentWordChangeHunk {
  HunkID: string;
  Kind: 'replace' | 'insert' | 'delete';
  DeletedText: string;
  InsertedText: string;
  ContextBefore: string;
  ContextAfter: string;
  /** Resulting block Markdown if ONLY this hunk is accepted on top of OriginalMarkdown */
  AcceptedMarkdown: string;
  /** Resulting ProposedMarkdown if ONLY this hunk is rejected (reverted to Original) */
  RejectedProposedMarkdown: string;
}

/**
 * Complete word-level redline diff and granular change hunks for a block suggestion.
 */
export interface DocumentWordDiffResult {
  Spans: DocumentWordDiffSpan[];
  Hunks: DocumentWordChangeHunk[];
}

/**
 * Local unsent draft captured when a server `'room-reset'` replaces a diverged document,
 * so the editor can present a non-destructive recovery choice without clobbering the reset baseline.
 */
export interface CollaborationResetConflictDraft {
  ArtifactID: string;
  BaseBeforeReset: string;
  LocalDraft: string;
  ResetBaseline: string;
  CapturedAt: string;
  /** Set when live CRDT reconstruction failed before reset and `LocalDraft` fell back to a prior valid local draft or raw CRDT rows. */
  RecoveryFallbackReason?: string;
}
