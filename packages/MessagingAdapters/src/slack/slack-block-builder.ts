/**
 * @module @memberjunction/messaging-adapters
 * @description Rich Slack Block Kit builder functions for agent responses.
 *
 * Composes structured Block Kit layouts from agent execution results,
 * including agent identity headers, artifact cards, action buttons,
 * media blocks, and metadata footers.
 *
 * @see https://api.slack.com/reference/block-kit
 */

import { ExecuteAgentResult, MJAIAgentEntityExtended, ActionableCommand, OpenResourceCommand, ComposeEmailCommand, AutomaticCommand, AgentResponseForm, FormQuestion, MediaOutput } from '@memberjunction/ai-core-plus';
import { parseBase64DataUrl } from '@memberjunction/ai';
import { LogStatus } from '@memberjunction/core';
import { MarkdownToBlocks } from './slack-formatter.js';
import { BuildExplorerDeepLink, IsOpenableURI, RemoveLinkedArtifactCommands } from '../base/message-formatter.js';
import { TrimTrailingSlashes } from '@memberjunction/global';
import { ArtifactPreview, DataPreview, PicturePreview, ReportSummary, SummaryPreview, TextPreview } from '../base/types.js';
import { DescribeDataPreviewLimits, DescribeRowCount } from '../base/artifact-preview.js';

/** Slack enforces a hard 50-block limit per message. */
const SLACK_MAX_BLOCKS = 50;

/** Slack allows 20 cells in one table row. */
const SLACK_TABLE_MAX_COLUMNS = 20;

/** Slack allows 10,000 characters across all table cells in one message. */
const SLACK_TABLE_MAX_CHARACTERS = 10_000;

/** A section holds 3,000 characters of text. The code fence and the "…" use the rest. */
const SLACK_SQL_MAX_CHARS = 2_900;

/** Slack allows 3,000 characters in the text of one section block. */
const SLACK_SECTION_MAX_CHARS = 3_000;

/** Blocks a Markdown text preview uses, the same as an artifact card preview, so the reply stays far below the 50-block limit. */
const TEXT_PREVIEW_MAX_BLOCKS = 10;

/**
 * Approximate max payload size in bytes. Slack's actual limit is ~50KB,
 * but we leave headroom for the API envelope (metadata, token, etc.).
 */
const SLACK_MAX_PAYLOAD_BYTES = 38_000;

// ─── Full Response Text Store ─────────────────────────────────────────────
// Stores full response text for retrieval by the "View Full" modal.
// This prevents content loss when blocks are truncated for payload size.

/** In-memory store for full response text, keyed by unique ID. Entries expire after 30 min. */
const fullResponseStore = new Map<string, { text: string; timestamp: number }>();
const FULL_RESPONSE_TTL_MS = 30 * 60 * 1000;
let fullResponseCounter = 0;

/**
 * Store full response text and return a retrieval key.
 */
function storeFullResponseText(text: string): string {
  const key = `fr_${Date.now()}_${++fullResponseCounter}`;
  fullResponseStore.set(key, { text, timestamp: Date.now() });
  // Cleanup expired entries
  for (const [k, v] of fullResponseStore) {
    if (Date.now() - v.timestamp > FULL_RESPONSE_TTL_MS) {
      fullResponseStore.delete(k);
    }
  }
  return key;
}

/**
 * Retrieve full response text by store key.
 * Returns null if expired or not found.
 */
export function GetFullResponseText(key: string): string | null {
  const entry = fullResponseStore.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > FULL_RESPONSE_TTL_MS) {
    fullResponseStore.delete(key);
    return null;
  }
  return entry.text;
}

/** @deprecated Use {@link GetFullResponseText}. */
export function getFullResponseText(key: string): string | null {
  return GetFullResponseText(key);
}

/**
 * Structured payload detected in an agent result.
 * Used for rendering rich artifact cards.
 */
export interface ArtifactPayload {
  Title?: string;
  Summary?: string;
  Sections?: ArtifactSection[];
  Sources?: ArtifactSource[];
  URL?: string;
}

export interface ArtifactSection {
  Heading: string;
  Content: string;
}

export interface ArtifactSource {
  Title: string;
  URL: string;
}

/**
 * Options for building a rich response layout.
 */
export interface BuildRichResponseOptions {
  /** Base URL of MJ Explorer for deep-linking `open:resource` commands. */
  explorerBaseURL?: string;
  /** MJ Conversation Artifact ID — when provided, the Explorer link points to the artifact viewer. */
  artifactId?: string;
  /** MJ Conversation ID — when no artifact exists, links to the conversation in MJ Explorer. */
  conversationId?: string;
  /** Set when the artifact is a report: the reply names it and the link opens it. */
  report?: ReportSummary;
  /**
   * Set when the artifact has a preview. For data, the reply shows its first rows and its SQL. For a
   * picture, the reply names it, and the picture goes in a separate message.
   */
  preview?: ArtifactPreview;
}

/**
 * Build the complete Block Kit layout for an agent response.
 *
 * Layout:
 * ```
 * [Agent Context Header]     — agent avatar + name
 * [Divider]
 * [Text Content Blocks]      — markdown → mrkdwn sections
 * [Artifact Card]            — if structured payload detected
 * [Media Blocks]             — if mediaOutputs present
 * [Notification Blocks]      — if automatic notification commands present
 * [Divider]
 * [Action Buttons]           — if actionableCommands present
 * [Metadata Footer]          — timing and token info
 * ```
 *
 * Enforces Slack's 50-block limit. If exceeded, truncates text blocks
 * and adds a truncation notice.
 */
export function BuildRichResponse(
  result: ExecuteAgentResult | null,
  agent: MJAIAgentEntityExtended,
  responseText: string,
  options?: BuildRichResponseOptions
): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];

  // Agent context header
  blocks.push(BuildAgentContextBlock(agent));
  blocks.push(BuildDivider());

  // Mirror MJ Explorer: show the user-facing Message text (responseText) and let
  // the Explorer deep-link provide access to the full payload/artifact. We do NOT
  // mine agent payloads for content — that requires hardcoding agent-specific payload
  // shapes and inevitably leaks internal LLM state (research plans, orchestration
  // metadata, etc.) to the user. The data model itself tells us what's user-facing:
  // agentRun.Message is the text, the artifact is the structured content.
  blocks.push(...BuildTextBlocks(responseText));

  if (options?.report) {
    blocks.push(BuildReportSummaryBlock(options.report));
  }

  if (options?.preview) {
    blocks.push(...BuildArtifactPreviewBlocks(options.preview));
  }

  // Media blocks (images from agent)
  if (result?.mediaOutputs && result.mediaOutputs.length > 0) {
    blocks.push(...BuildMediaBlocks(result.mediaOutputs.map((m) => mediaOutputToRecord(m))));
  }

  // Notification blocks from automatic commands
  const notificationBlocks = BuildNotificationBlocks(result?.automaticCommands);
  if (notificationBlocks.length > 0) {
    blocks.push(...notificationBlocks);
  }

  // Action buttons (if actionableCommands present)
  const linkedArtifactId = options?.explorerBaseURL ? options.artifactId : undefined;
  const commands = RemoveLinkedArtifactCommands(result?.actionableCommands ?? [], linkedArtifactId);
  if (commands.length > 0) {
    blocks.push(BuildDivider());
    blocks.push(...BuildActionButtons(commands, options?.explorerBaseURL));
  }

  // Response form (choice buttons for structured input)
  if (result?.responseForm?.questions && result.responseForm.questions.length > 0) {
    blocks.push(...BuildResponseForm(result.responseForm));
  }

  // "Open in MJ Explorer" link — shown for all successful agent runs when ExplorerBaseURL is configured
  const explorerLink = buildExplorerArtifactLink(result, options?.explorerBaseURL, options?.artifactId, options?.conversationId, !!options?.report);
  if (explorerLink) {
    blocks.push(...explorerLink);
  }

  // Metadata footer
  if (result?.agentRun) {
    blocks.push(BuildDivider());
    blocks.push(BuildMetadataFooter(result));
  }

  // Enforce 50-block limit (adds "View Full" button when truncating)
  return enforceBlockLimit(blocks, responseText);
}

/** @deprecated Use {@link BuildRichResponse}. */
export function buildRichResponse(
  result: ExecuteAgentResult | null,
  agent: MJAIAgentEntityExtended,
  responseText: string,
  options?: BuildRichResponseOptions
): Record<string, unknown>[] {
  return BuildRichResponse(result, agent, responseText, options);
}

/**
 * Build a context block showing the agent's avatar and name.
 */
export function BuildAgentContextBlock(agent: MJAIAgentEntityExtended): Record<string, unknown> {
  const elements: Record<string, unknown>[] = [];
  const agentName = agent.Name ?? 'Agent';

  const logoURL = agent.LogoURL;
  if (logoURL && typeof logoURL === 'string' && logoURL.startsWith('https://')) {
    elements.push({
      type: 'image',
      image_url: logoURL,
      alt_text: agentName,
    });
  }

  elements.push({
    type: 'mrkdwn',
    text: `*${agentName}*`,
  });

  return {
    type: 'context',
    elements,
  };
}

/** @deprecated Use {@link BuildAgentContextBlock}. */
export function buildAgentContextBlock(agent: MJAIAgentEntityExtended): Record<string, unknown> {
  return BuildAgentContextBlock(agent);
}

/**
 * Convert markdown response text to Block Kit text sections.
 * Reuses the existing `markdownToBlocks` logic from `slack-formatter.ts`.
 */
export function BuildTextBlocks(markdown: string): Record<string, unknown>[] {
  return MarkdownToBlocks(markdown);
}

/** @deprecated Use {@link BuildTextBlocks}. */
export function buildTextBlocks(markdown: string): Record<string, unknown>[] {
  return BuildTextBlocks(markdown);
}

/**
 * Build a rich artifact card from a structured payload.
 * Renders title, summary, source links, and an optional "View Full" button.
 */
export function BuildArtifactCard(artifact: ArtifactPayload): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];

  // Title section
  if (artifact.Title) {
    blocks.push({
      type: 'header',
      text: {
        type: 'plain_text',
        text: truncateToLength(artifact.Title, 150),
        emoji: true,
      },
    });
  }

  // Summary / Body content — render as inline preview with "View Full" for long content
  if (artifact.Summary) {
    const PREVIEW_LIMIT = 1500;
    const needsModal = artifact.Summary.length > PREVIEW_LIMIT;
    const preview = needsModal
      ? artifact.Summary.substring(0, PREVIEW_LIMIT) + '\n\n_... content continues ..._'
      : artifact.Summary;

    // Render preview as markdown blocks
    const previewBlocks = MarkdownToBlocks(preview);
    blocks.push(...previewBlocks.slice(0, 10));

    // "View Full Content" button for long content
    if (needsModal) {
      const storeKey = storeFullResponseText(artifact.Summary);
      blocks.push({
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: 'View Full Content', emoji: true },
            action_id: 'mj:view_full:artifact',
            value: storeKey,
          },
        ],
      });
    }
  }

  // Sections
  if (artifact.Sections && artifact.Sections.length > 0) {
    for (const section of artifact.Sections.slice(0, 5)) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${section.Heading}*\n${truncateToLength(section.Content, 2900)}`,
        },
      });
    }
  }

  // Sources
  if (artifact.Sources && artifact.Sources.length > 0) {
    const sourceLinks = artifact.Sources.slice(0, 10)
      .map((s) => `<${s.URL}|${s.Title}>`)
      .join(' · ');
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `📎 Sources: ${sourceLinks}`,
        },
      ],
    });
  }

  // "View Full" button if URL is available. A non-public URL here fails the entire message
  // (see isButtonSafeURL), so anything not button-safe degrades to a mrkdwn link.
  if (artifact.URL && !isButtonSafeURL(artifact.URL) && IsOpenableURI(artifact.URL)) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `<${artifact.URL}|View Full Report>` }],
    });
  } else if (artifact.URL && !isButtonSafeURL(artifact.URL)) {
    // Neither postable as a button nor openable as a link (a `data:` or `file:` artifact URL).
    // Say so rather than rendering nothing at all, which read as the report having no link.
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: '_Full report is not linkable from Slack._' }],
    });
  } else if (artifact.URL) {
    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'View Full Report', emoji: true },
          url: artifact.URL,
          action_id: 'mj:view_artifact',
        },
      ],
    });
  }

  return blocks;
}

/** @deprecated Use {@link BuildArtifactCard}. */
export function buildArtifactCard(artifact: ArtifactPayload): Record<string, unknown>[] {
  return BuildArtifactCard(artifact);
}

/**
 * Is this URL valid inside a Slack **block element**?
 *
 * Slack rejects the ENTIRE message with `invalid_blocks: invalid url` when a button's `url` is not
 * a public http(s) address — so a localhost `ExplorerBaseURL` (the normal local-dev value) meant a
 * reply carrying any resource command never posted: the agent's work completed, the artifact was
 * created, and the user saw nothing. Note mrkdwn `<url|text>` links accept localhost, which is why
 * context deep-links worked while buttons silently killed the message.
 */
function isButtonSafeURL(url: unknown): boolean {
  if (typeof url !== 'string' || !IsOpenableURI(url)) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '0.0.0.0'
      && !host.endsWith('.localhost');
  } catch {
    return false;
  }
}

/**
 * Build action buttons from agent actionable commands.
 *
 * Handles:
 * - `open:url` → Slack URL button (opens external link)
 * - `compose:email` → context note (a mailto: URL is not button-safe on Slack)
 * - `open:resource` → Deep-link button to MJ Explorer if `explorerBaseURL` is configured,
 *   otherwise rendered as an informational context block showing entity/resource info
 *
 * Returns an array of blocks (may include both action and context blocks).
 */
export function BuildActionButtons(commands: ActionableCommand[], explorerBaseURL?: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  const buttons: Record<string, unknown>[] = [];
  const resourceInfoItems: string[] = [];

  for (const cmd of commands.slice(0, 5)) {
    if (cmd.type === 'open:url' && 'url' in cmd) {
      if (!IsOpenableURI(cmd.url)) {
        // Only PROMISE an attachment when one will actually be harvested. The drop-guard fires on
        // any non-http(s) scheme, but only a base64 `data:` URI yields bytes — a `blob:`, `file:`
        // or unparseable `data:` would otherwise render "attached to this reply" beside nothing.
        // Matches BaseMessagingAdapter.collectInlineFileAttachments, which parses the same shape.
        resourceInfoItems.push(
          isHarvestableFileURI(cmd.url)
            ? `📄 _${escapeMrkdwn(cmd.label) || 'Generated file'} — attached to this reply._`
            : `📄 _${escapeMrkdwn(cmd.label) || 'Generated file'} — not linkable from Slack._`
        );
      } else if (isButtonSafeURL(cmd.url)) {
        buttons.push(buildURLButton(cmd.label, cmd.url, buttons.length));
      } else {
        resourceInfoItems.push(`<${cmd.url}|${escapeMrkdwn(cmd.label) || 'Open link'}>`);
      }
    } else if (cmd.type === 'compose:email') {
      // A mailto: URL fails isOpenableURI (http/https only), so Slack would silently drop a button
      // built from one — and without an explicit branch the command renders as NOTHING AT ALL.
      // Degrade to a note naming the draft and pointing back at Explorer, where the Email Draft
      // artifact carries the full text. The note carries NO recipient or subject — see the helper.
      resourceInfoItems.push(formatComposeEmailInfo(cmd));
    } else if (cmd.type === 'open:resource') {
      const resourceCmd = cmd as OpenResourceCommand;
      const deepLink = BuildExplorerDeepLink(resourceCmd, explorerBaseURL);
      if (deepLink && isButtonSafeURL(deepLink)) {
        buttons.push(buildURLButton(cmd.label, deepLink, buttons.length));
      } else if (deepLink) {
        // Not button-safe (a localhost Explorer, typical in local dev) — a mrkdwn link is
        // accepted where a button URL is not, and still resolves for whoever can reach it.
        resourceInfoItems.push(`<${deepLink}|${escapeMrkdwn(cmd.label) || 'Open resource'}>`);
      } else {
        resourceInfoItems.push(formatResourceInfo(resourceCmd));
      }
    }
  }

  // Add clickable buttons
  if (buttons.length > 0) {
    blocks.push({ type: 'actions', elements: buttons });
  }

  // Add resource info context for open:resource without deep-link
  if (resourceInfoItems.length > 0) {
    blocks.push({
      type: 'context',
      elements: resourceInfoItems.map(text => ({
        type: 'mrkdwn',
        text
      }))
    });
  }

  return blocks;
}

/** @deprecated Use {@link BuildActionButtons}. */
export function buildActionButtons(commands: ActionableCommand[], explorerBaseURL?: string): Record<string, unknown>[] {
  return BuildActionButtons(commands, explorerBaseURL);
}

/**
 * Describe a `compose:email` command as text for a context block.
 *
 * Slack cannot open a `mailto:` link from a button (its URL check accepts http/https only), so the
 * draft is described rather than offered. DELIBERATELY WITHOUT the recipient or subject: a Slack
 * channel is a shared, retained, exportable surface, and "safe to show the person who will open the
 * draft" is not "safe to show everyone in the channel". The reader gets the label and the route
 * back to Explorer, where the Email Draft artifact — and its recipients — are shown to the signed-in
 * user only. Recipient/subject would need an explicit private-context signal from the adapter to
 * come back here, and none exists today.
 */
function formatComposeEmailInfo(cmd: ComposeEmailCommand): string {
  // Not wrapped in its own `_..._`: the whole note is one italic span, and Slack pairs underscores
  // left-to-right, so a nested pair would close the outer italic early. escapeMrkdwn does not
  // escape `_`, so the label stays plain inside the span for the same reason.
  return `✉️ _${escapeMrkdwn(cmd.label) || 'Email draft'} — email draft available; open it in MJ Explorer to review and send._`;
}

/**
 * Build a single Slack URL button.
 */
function buildURLButton(label: string | undefined, url: string, index: number): Record<string, unknown> {
  return {
    type: 'button',
    text: { type: 'plain_text', text: truncateToLength(label ?? `Link ${index + 1}`, SLACK_BUTTON_TEXT_MAX_LENGTH), emoji: true },
    action_id: `mj:action_${index}`,
    url
  };
}


/**
 * Format an `open:resource` command as descriptive text for a context block.
 * Used when no MJ Explorer URL is configured for deep-linking.
 */
function formatResourceInfo(cmd: OpenResourceCommand): string {
  const label = cmd.label ?? 'Resource';
  const typeIcon = RESOURCE_TYPE_ICONS[cmd.resourceType] ?? '';
  const entityNote = cmd.entityName ? ` (${cmd.entityName})` : '';
  return `${typeIcon} ${label}${entityNote} — _open in MJ Explorer_`;
}

/** Icons for resource types in context blocks. */
const RESOURCE_TYPE_ICONS: Record<string, string> = {
  Record: ':page_facing_up:',
  Dashboard: ':bar_chart:',
  Report: ':clipboard:',
  Form: ':pencil:',
  View: ':mag:',
};

/**
 * Build MJ Explorer deep-link context blocks.
 *
 * - No artifact: single "Open conversation in MJ Explorer" link
 * - With artifact: two links — conversation + artifact ("Open report" when the artifact is a report)
 * - Neither ID present: returns `null`
 */
function buildExplorerArtifactLink(
  _result: ExecuteAgentResult | null,
  explorerBaseURL: string | undefined,
  artifactId?: string,
  conversationId?: string,
  isReport = false,
): Record<string, unknown>[] | null {
  if (!explorerBaseURL) return null;
  if (!conversationId && !artifactId) return null;

  const base = TrimTrailingSlashes(explorerBaseURL);
  const links: string[] = [];

  if (conversationId) {
    const convoLink = `${base}/app/Chat/Conversations?conversationId=${encodeURIComponent(conversationId)}`;
    links.push(`:speech_balloon: <${convoLink}|Open conversation in MJ Explorer>`);
  }

  if (artifactId) {
    const artifactLink = `${base}/resource/artifact/${encodeURIComponent(artifactId)}`;
    links.push(isReport
      ? `:bar_chart: <${artifactLink}|Open report in MJ Explorer>`
      : `:desktop_computer: <${artifactLink}|View full artifact in MJ Explorer>`);
  }

  return [
    {
      type: 'context',
      elements: links.map(text => ({ type: 'mrkdwn', text }))
    }
  ];
}

/**
 * Build a section that names a report and gives its description. The report itself runs only in
 * MJ Explorer, so the reply shows this summary instead.
 */
export function BuildReportSummaryBlock(report: ReportSummary): Record<string, unknown> {
  const description = report.Description ? `\n${escapeMrkdwn(report.Description)}` : '';
  return {
    type: 'section',
    text: { type: 'mrkdwn', text: `:bar_chart: *${escapeMrkdwn(report.Title)}*${description}` },
  };
}

/**
 * Build a data preview: the title and row count, the first rows in a table block, a note that
 * tells what the reply leaves out, and the SQL in a code block.
 */
export function BuildDataPreviewBlocks(preview: DataPreview): Record<string, unknown>[] {
  const columnCount = Math.min(preview.Columns.length, SLACK_TABLE_MAX_COLUMNS);
  const rowCount = columnCount > 0 ? fittingTableRowCount(preview, columnCount) : 0;
  const blocks: Record<string, unknown>[] = [{
    type: 'section',
    text: { type: 'mrkdwn', text: `:clipboard: *${escapeMrkdwn(preview.Title)}* · ${DescribeRowCount(preview.TotalRowCount)}` },
  }];
  if (rowCount > 0) {
    const tableRows = [preview.Columns, ...preview.Rows.slice(0, rowCount)];
    blocks.push({ type: 'table', rows: tableRows.map((row) => row.slice(0, columnCount).map(tableCell)) });
  }
  const limits = DescribeDataPreviewLimits(preview, rowCount, columnCount);
  if (limits) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: limits }] });
  }
  if (preview.SQL) {
    const sql = preview.SQL.length > SLACK_SQL_MAX_CHARS ? `${preview.SQL.slice(0, SLACK_SQL_MAX_CHARS)}\n…` : preview.SQL;
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: '```\n' + escapeSlackEntities(sql) + '\n```' } });
  }
  return blocks;
}

/** Build the blocks for an artifact preview of any kind. */
export function BuildArtifactPreviewBlocks(preview: ArtifactPreview): Record<string, unknown>[] {
  switch (preview.Kind) {
    case 'data':
      return BuildDataPreviewBlocks(preview);
    case 'text':
      return BuildTextPreviewBlocks(preview);
    case 'summary':
      return BuildSummaryPreviewBlocks(preview);
    case 'picture':
      return BuildPicturePreviewBlocks(preview);
  }
}

/**
 * Build a text preview: the title, then the text as formatted Markdown, as code in a code block,
 * or as plain text, then the note on what the preview leaves out.
 */
export function BuildTextPreviewBlocks(preview: TextPreview): Record<string, unknown>[] {
  const icon = preview.Format === 'code' ? ':computer:' : ':page_facing_up:';
  return [
    previewSection(`${icon} *${escapeMrkdwn(preview.Title)}*`),
    ...textPreviewBody(preview),
    ...previewNote(preview.Note),
  ];
}

/** Build a summary preview: the title and facts, the items as a list, then the note. */
export function BuildSummaryPreviewBlocks(preview: SummaryPreview): Record<string, unknown>[] {
  const blocks = [previewSection(previewHeading(':paperclip:', preview.Title, preview.Facts))];
  if (preview.Items.length > 0) {
    blocks.push(previewSection(clipEscaped(preview.Items.map((item) => `• ${escapeMrkdwn(item)}`).join('\n'), SLACK_SECTION_MAX_CHARS)));
  }
  return [...blocks, ...previewNote(preview.Note)];
}

/** Build a picture preview: the title and facts. The picture itself goes in a separate message. */
export function BuildPicturePreviewBlocks(preview: PicturePreview): Record<string, unknown>[] {
  return [previewSection(previewHeading(':frame_with_picture:', preview.Title, preview.Facts))];
}

/** The bold title, with the facts on the next line when there are any. */
function previewHeading(icon: string, title: string, facts: string[]): string {
  const factLine = facts.length > 0 ? `\n${facts.map(escapeMrkdwn).join(' · ')}` : '';
  return clipEscaped(`${icon} *${escapeMrkdwn(title)}*${factLine}`, SLACK_SECTION_MAX_CHARS);
}

/** A section with mrkdwn text. */
function previewSection(text: string): Record<string, unknown> {
  return { type: 'section', text: { type: 'mrkdwn', text } };
}

/** The note on what a preview leaves out, in a context block, or nothing. */
function previewNote(note: string | null): Record<string, unknown>[] {
  return note ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: escapeMrkdwn(note) }] }] : [];
}

/** The blocks that show the text of a text preview in its format. */
function textPreviewBody(preview: TextPreview): Record<string, unknown>[] {
  switch (preview.Format) {
    case 'markdown':
      return MarkdownToBlocks(preview.Text).slice(0, TEXT_PREVIEW_MAX_BLOCKS);
    case 'code':
      return [previewSection('```\n' + clipEscaped(escapeSlackEntities(preview.Text), SLACK_SQL_MAX_CHARS) + '\n```')];
    case 'plain':
      return [{ type: 'section', text: { type: 'plain_text', text: clip(preview.Text, SLACK_SECTION_MAX_CHARS), emoji: false } }];
  }
}

/** The text, cut to `maxChars` characters with "…" at the end when it is longer. */
function clip(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** Escaped text, cut like {@link clip}, without a part of an entity such as `&lt;` at the cut. */
function clipEscaped(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).replace(/&[#a-z0-9]*$/i, '')}…` : text;
}

/** Rows that fit in Slack's table character limit, with the header row. */
function fittingTableRowCount(preview: DataPreview, columnCount: number): number {
  const rowCharacters = (row: string[]): number => row.slice(0, columnCount).reduce((sum, value) => sum + tableCell(value).text.length, 0);
  let characters = rowCharacters(preview.Columns);
  let rowCount = 0;
  for (const row of preview.Rows) {
    characters += rowCharacters(row);
    if (characters > SLACK_TABLE_MAX_CHARACTERS) {
      break;
    }
    rowCount++;
  }
  return rowCount;
}

/** A table cell. A Slack text field needs at least one character, so an empty value shows as a dash. */
function tableCell(value: string): { type: 'raw_text'; text: string } {
  return { type: 'raw_text', text: value || '-' };
}

/** Escapes the three characters Slack reads as control characters in message text. */
function escapeSlackEntities(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Build notification blocks from automatic commands.
 *
 * Only handles `notification` type automatic commands — other types
 * (like `refresh:data`) have no meaningful Slack representation.
 *
 * Renders notifications as styled context blocks with severity icons.
 */
export function BuildNotificationBlocks(commands: AutomaticCommand[] | undefined): Record<string, unknown>[] {
  if (!commands || commands.length === 0) return [];

  const blocks: Record<string, unknown>[] = [];

  for (const cmd of commands) {
    if (cmd.type !== 'notification') continue;
    const icon = NOTIFICATION_ICONS[cmd.severity ?? 'info'];
    blocks.push({
      type: 'context',
      elements: [{
        type: 'mrkdwn',
        text: `${icon} ${cmd.message}`
      }]
    });
  }

  return blocks;
}

/** @deprecated Use {@link BuildNotificationBlocks}. */
export function buildNotificationBlocks(commands: AutomaticCommand[] | undefined): Record<string, unknown>[] {
  return BuildNotificationBlocks(commands);
}

/** Severity icons for notification automatic commands. */
const NOTIFICATION_ICONS: Record<string, string> = {
  success: ':white_check_mark:',
  info: ':information_source:',
  warning: ':warning:',
  error: ':x:',
};

/**
 * Build image blocks from media outputs.
 */
export function BuildMediaBlocks(mediaOutputs: Record<string, unknown>[]): Record<string, unknown>[] {
  return mediaOutputs
    .filter((m) => typeof m.url === 'string' && (m.url as string).startsWith('https://'))
    .slice(0, 5)
    .map((m) => ({
      type: 'image',
      image_url: m.url,
      alt_text: (m.title as string) ?? (m.alt as string) ?? 'Agent output',
      title: m.title ? { type: 'plain_text', text: truncateToLength(m.title as string, 200) } : undefined,
    }));
}

/** @deprecated Use {@link BuildMediaBlocks}. */
export function buildMediaBlocks(mediaOutputs: Record<string, unknown>[]): Record<string, unknown>[] {
  return BuildMediaBlocks(mediaOutputs);
}

/**
 * Build a warning-styled error display block.
 */
export function BuildErrorBlocks(errorMessage: string): Record<string, unknown>[] {
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `⚠️ ${errorMessage}`,
      },
    },
  ];
}

/** @deprecated Use {@link BuildErrorBlocks}. */
export function buildErrorBlocks(errorMessage: string): Record<string, unknown>[] {
  return BuildErrorBlocks(errorMessage);
}

/**
 * Build a metadata footer with timing and token information.
 */
export function BuildMetadataFooter(result: ExecuteAgentResult): Record<string, unknown> {
  const parts: string[] = [];

  // Timing
  const agentRun = result.agentRun;
  if (agentRun) {
    const startTime = agentRun.StartedAt;
    const endTime = agentRun.CompletedAt;
    if (startTime && endTime) {
      const durationMs = new Date(endTime).getTime() - new Date(startTime).getTime();
      const durationSec = (durationMs / 1000).toFixed(1);
      parts.push(`Completed in ${durationSec}s`);
    }

    // Steps count
    const stepCount = agentRun.Steps?.length ?? 0;
    if (stepCount > 0) {
      parts.push(`${stepCount} step${stepCount === 1 ? '' : 's'}`);
    }

    // Token usage
    const tokens = agentRun.TotalTokensUsed;
    if (tokens != null && tokens > 0) {
      parts.push(`${tokens.toLocaleString()} tokens`);
    }

    // Cost (prefer rollup which includes sub-agents)
    const cost = agentRun.TotalCostRollup ?? agentRun.TotalCost;
    if (cost != null && cost > 0) {
      parts.push(`$${cost.toFixed(cost < 0.01 ? 4 : 2)}`);
    }
  }

  return {
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: parts.length > 0 ? parts.join(' · ') : 'Completed',
      },
    ],
  };
}

/** @deprecated Use {@link BuildMetadataFooter}. */
export function buildMetadataFooter(result: ExecuteAgentResult): Record<string, unknown> {
  return BuildMetadataFooter(result);
}

/**
 * Build a divider block.
 */
export function BuildDivider(): Record<string, unknown> {
  return { type: 'divider' };
}

/** @deprecated Use {@link BuildDivider}. */
export function buildDivider(): Record<string, unknown> {
  return BuildDivider();
}

/**
 * Convert a strongly-typed MediaOutput to a plain record for buildMediaBlocks.
 */
function mediaOutputToRecord(m: MediaOutput): Record<string, unknown> {
  return {
    url: m.url,
    title: m.label ?? m.description,
    alt: m.description ?? m.label ?? 'Agent output',
  };
}

/**
 * Build response form blocks from an AgentResponseForm.
 *
 * All forms render as a summary + a single green button that opens a Slack modal.
 * This is agent-agnostic and avoids partial submissions — the user fills out
 * everything in the modal and submits once.
 */
export function BuildResponseForm(form: AgentResponseForm): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];

  // Form title
  if (form.title) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*${form.title}*` },
    });
  }
  if (form.description) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: form.description }],
    });
  }

  // Compact summary of fields
  const fieldNames = form.questions.map((q) => q.label).join(', ');
  blocks.push({
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `_Fields: ${truncateToLength(fieldNames, 280)}_` }],
  });

  // Single green button opens the full modal
  const formJson = JSON.stringify(form);
  blocks.push({
    type: 'actions',
    elements: [
      {
        type: 'button',
        text: { type: 'plain_text', text: truncateToLength(form.submitLabel ?? 'Fill Out Form', SLACK_BUTTON_TEXT_MAX_LENGTH), emoji: true },
        action_id: 'mj:form_modal:open',
        value: formJson.length <= 2000 ? formJson : 'too_large',
        style: 'primary',
      },
    ],
  });

  return blocks;
}

/** @deprecated Use {@link BuildResponseForm}. */
export function buildResponseForm(form: AgentResponseForm): Record<string, unknown>[] {
  return BuildResponseForm(form);
}

/**
 * Build a Slack modal view definition from an AgentResponseForm.
 * Used when the form contains non-choice questions that need input fields.
 *
 * Slack modals support: plain_text_input, number_input, datepicker, checkboxes,
 * radio_buttons, static_select, and multi_static_select.
 */
export function BuildFormModal(form: AgentResponseForm): Record<string, unknown> {
  const modalBlocks: Record<string, unknown>[] = [];

  for (const question of form.questions) {
    const element = buildModalInputElement(question);
    if (element) {
      modalBlocks.push({
        type: 'input',
        block_id: `mj_form_${question.id}`,
        label: { type: 'plain_text', text: truncateToLength(question.label, 2000) },
        element,
        optional: !question.required,
      });
    }
  }

  return {
    type: 'modal',
    callback_id: 'mj:form_modal:submit',
    title: { type: 'plain_text', text: truncateToLength(form.title ?? 'Form', 24) },
    submit: { type: 'plain_text', text: truncateToLength(form.submitLabel ?? 'Submit', SLACK_MODAL_SUBMIT_MAX_LENGTH) },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: modalBlocks,
  };
}

/** @deprecated Use {@link BuildFormModal}. */
export function buildFormModal(form: AgentResponseForm): Record<string, unknown> {
  return BuildFormModal(form);
}

/**
 * Build the appropriate Slack input element for a form question type.
 */
function buildModalInputElement(question: FormQuestion): Record<string, unknown> | null {
  const qType = question.type;

  switch (qType.type) {
    case 'text':
    case 'textarea':
    case 'email': {
      const textType = qType as { type: string; placeholder?: string; maxLength?: number };
      return {
        type: 'plain_text_input',
        action_id: `mj:form_field:${question.id}`,
        multiline: textType.type === 'textarea',
        ...(textType.placeholder
          ? { placeholder: { type: 'plain_text', text: truncateToLength(textType.placeholder, SLACK_PLACEHOLDER_MAX_LENGTH) } }
          : {}),
        ...(textType.maxLength ? { max_length: textType.maxLength } : {}),
      };
    }

    case 'number':
    case 'currency':
      return {
        type: 'number_input',
        action_id: `mj:form_field:${question.id}`,
        is_decimal_allowed: qType.type === 'currency',
        ...(qType.min != null ? { min_value: String(qType.min) } : {}),
        ...(qType.max != null ? { max_value: String(qType.max) } : {}),
      };

    case 'date':
    case 'datetime':
      return {
        type: 'datepicker',
        action_id: `mj:form_field:${question.id}`,
      };

    case 'buttongroup':
    case 'radio': {
      const opts = (qType as { options: Array<{ value: string | number | boolean; label: string }> }).options;
      return {
        type: 'radio_buttons',
        action_id: `mj:form_field:${question.id}`,
        options: opts.slice(0, 10).map((opt) => ({
          text: { type: 'plain_text', text: truncateToLength(String(opt.label), SLACK_BUTTON_TEXT_MAX_LENGTH) },
          value: String(opt.value),
        })),
      };
    }

    case 'dropdown': {
      const opts = (qType as { options: Array<{ value: string | number | boolean; label: string }> }).options;
      return {
        type: 'static_select',
        action_id: `mj:form_field:${question.id}`,
        options: opts.slice(0, 100).map((opt) => ({
          text: { type: 'plain_text', text: truncateToLength(String(opt.label), SLACK_BUTTON_TEXT_MAX_LENGTH) },
          value: String(opt.value),
        })),
      };
    }

    case 'checkbox': {
      const opts = (qType as { options: Array<{ value: string | number | boolean; label: string }> }).options;
      return {
        type: 'checkboxes',
        action_id: `mj:form_field:${question.id}`,
        options: opts.slice(0, 10).map((opt) => ({
          text: { type: 'plain_text', text: truncateToLength(String(opt.label), SLACK_BUTTON_TEXT_MAX_LENGTH) },
          value: String(opt.value),
        })),
      };
    }

    default:
      // Fallback for slider, time, date_range, etc. — use text input
      return {
        type: 'plain_text_input',
        action_id: `mj:form_field:${question.id}`,
        placeholder: { type: 'plain_text', text: truncateToLength(`Enter ${question.label}`, SLACK_PLACEHOLDER_MAX_LENGTH) },
      };
  }
}

/**
 * Enforce Slack's block count (≤ 50) AND payload byte size (~38KB) limits.
 *
 * Strategy when over budget:
 * 1. Trim block count to ≤ 50
 * 2. If still over byte budget, progressively truncate long section text
 * 3. If still over, remove tail blocks
 * 4. Always reserve last 2 slots for truncation notice + "View Full" button
 *
 * @param blocks - The full set of blocks to potentially truncate.
 * @param fullText - The full response text, stored for retrieval in the "View Full" modal.
 */
function enforceBlockLimit(blocks: Record<string, unknown>[], fullText?: string): Record<string, unknown>[] {
  // Store full text for later retrieval by the "View Full" modal
  const storeKey = fullText ? storeFullResponseText(fullText) : undefined;

  // Phase 1: block count enforcement
  let result = blocks.length > SLACK_MAX_BLOCKS
    ? blocks.slice(0, SLACK_MAX_BLOCKS - 2)
    : blocks;

  // Phase 2: byte size enforcement
  result = trimBlocksForPayloadSize(result, SLACK_MAX_PAYLOAD_BYTES);

  // If we trimmed anything (block count or byte size), add notice + button
  if (result.length < blocks.length || result !== blocks) {
    // Check if we already added truncation elements (trimBlocksForPayloadSize may have)
    const lastBlock = result[result.length - 1];
    const hasNotice = lastBlock && (lastBlock as Record<string, unknown>).type === 'actions' &&
      Array.isArray((lastBlock as Record<string, unknown>).elements) &&
      ((lastBlock as Record<string, unknown>).elements as Record<string, unknown>[]).some(
        (e) => (e as Record<string, unknown>).action_id === 'mj:view_full:response'
      );

    if (!hasNotice) {
      result = appendTruncationNotice(result, storeKey);
    }
  }

  return result;
}

/**
 * Progressively trim blocks to fit within the byte budget.
 * First truncates long text fields, then removes tail blocks.
 */
function trimBlocksForPayloadSize(blocks: Record<string, unknown>[], maxBytes: number): Record<string, unknown>[] {
  let serialized = JSON.stringify(blocks);
  if (serialized.length <= maxBytes) return blocks;

  // Pass 1: truncate section text to 500 chars
  let trimmed = truncateBlockTexts(blocks, 500);
  serialized = JSON.stringify(trimmed);
  if (serialized.length <= maxBytes) return trimmed;

  // Pass 2: truncate section text to 200 chars
  trimmed = truncateBlockTexts(blocks, 200);
  serialized = JSON.stringify(trimmed);
  if (serialized.length <= maxBytes) return trimmed;

  // Pass 3: remove blocks from the tail until under budget (reserve 2 for notice)
  const reduced = [...trimmed];
  while (reduced.length > 2 && JSON.stringify(reduced).length > maxBytes) {
    reduced.splice(reduced.length - 1, 1);
  }

  return reduced;
}

/**
 * Clone blocks with section text fields truncated to maxChars.
 */
function truncateBlockTexts(blocks: Record<string, unknown>[], maxChars: number): Record<string, unknown>[] {
  return blocks.map((block) => {
    if (block.type !== 'section') return block;
    const textObj = block.text as Record<string, unknown> | undefined;
    if (!textObj || typeof textObj.text !== 'string') return block;
    if ((textObj.text as string).length <= maxChars) return block;
    return {
      ...block,
      text: {
        ...textObj,
        text: (textObj.text as string).substring(0, maxChars) + '...',
      },
    };
  });
}

/**
 * Append truncation notice and "View Full Response" button to a block array.
 */
function appendTruncationNotice(blocks: Record<string, unknown>[], storeKey?: string): Record<string, unknown>[] {
  // Ensure room for 2 extra blocks
  const trimmed = blocks.length > SLACK_MAX_BLOCKS - 2
    ? blocks.slice(0, SLACK_MAX_BLOCKS - 2)
    : [...blocks];

  trimmed.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: '⋯ _Response truncated due to length._',
      },
    ],
  });

  const buttonValue = storeKey ?? 'no_stored_text';
  trimmed.push({
    type: 'actions',
    elements: [
      {
        type: 'button',
        text: { type: 'plain_text', text: 'View Full Response', emoji: true },
        action_id: 'mj:view_full:response',
        value: buttonValue,
      },
    ],
  });

  return trimmed;
}

/**
 * Slack's maximum length for a modal input's `placeholder` text.
 *
 * Exceeding it fails the whole `views.open` call with `invalid_arguments`
 * (`must be less than 151 characters [json-pointer:/view/blocks/0/element/placeholder/text]`),
 * so the modal never opens and the button appears dead — with the only clue in the server log.
 * A form question's label is free text and easily longer than this.
 */
const SLACK_PLACEHOLDER_MAX_LENGTH = 150;

/**
 * Will `collectInlineFileAttachments` actually get bytes out of this URI?
 */
function isHarvestableFileURI(url: unknown): boolean {
  return typeof url === 'string' && parseBase64DataUrl(url.trim().replace(/^data:/i, 'data:')) !== null;
}

/**
 * Escape the three characters that carry meaning inside Slack mrkdwn.
 *
 * A link is `<url|label>`, so an agent-authored label containing `>` closes the link early and
 * the rest of it leaks out as literal text.
 */
function escapeMrkdwn(text: string | null | undefined): string {
  // `label` is declared required on OpenURLCommand but the value is model-authored JSON, and a
  // throw here propagates all the way out of HandleMessage — the agent runs, and the user sees
  // nothing at all. Every other label site in this file defends the same way.
  if (!text) return '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '&#124;');
}

/**
 * Slack's maximum length for a modal view's `submit` text.
 *
 * Same failure mode as the placeholder above, from the same cause: `submitLabel` is
 * agent-authored free text, and an over-long one fails the whole `views.open`.
 */
const SLACK_MODAL_SUBMIT_MAX_LENGTH = 24;

/**
 * Slack's maximum length for a message button's text.
 *
 * Three times the modal-submit limit — applying 24 here would cut an agent-authored label to 21
 * characters plus an ellipsis for no reason, since a message button is not part of a view.
 */
const SLACK_BUTTON_TEXT_MAX_LENGTH = 75;

/**
 * Truncate a string to a given length with ellipsis.
 */
function truncateToLength(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  // Slack counts UTF-16 units, so the BUDGET is counted in units — but the string is walked by
  // code point so a cut never strands half a surrogate pair. Slicing by code point alone would
  // overshoot the limit (24 code points of emoji is 48 units) and fail `views.open` outright,
  // which is the failure this cap exists to prevent.
  const budget = maxLength - 3;
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > budget) break;
    out += ch;
  }
  return out + '...';
}
