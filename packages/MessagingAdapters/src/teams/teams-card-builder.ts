/**
 * @module @memberjunction/messaging-adapters
 * @description Rich Adaptive Card builder functions for Teams agent responses.
 *
 * Composes structured Adaptive Card v1.4 layouts from agent execution results,
 * including agent identity headers, text content, action buttons, explorer
 * deep-links, and metadata footers.
 *
 * Mirrors the layout and feature parity of `slack-block-builder.ts` using
 * Microsoft Adaptive Card elements instead of Slack Block Kit.
 *
 * @see https://adaptivecards.io/designer/
 * @see https://learn.microsoft.com/en-us/adaptive-cards/
 */

import { ExecuteAgentResult, MJAIAgentEntityExtended, ActionableCommand, OpenResourceCommand, ComposeEmailCommand, AutomaticCommand, MediaOutput, AgentResponseForm, FormQuestion } from '@memberjunction/ai-core-plus';
import { BuildExplorerDeepLink, IsOpenableURI, RemoveLinkedArtifactCommands, SplitMarkdownIntoSections } from '../base/message-formatter.js';
import { TrimTrailingSlashes } from '@memberjunction/global';
import { ArtifactPreview, DataPreview, PicturePreview, ReportSummary, SummaryPreview, TextPreview } from '../base/types.js';
import { DescribeRowCount } from '../base/artifact-preview.js';
import type { ArtifactFileType } from '../base/artifact-file-exporter.js';
import { BuildFileButtons } from './teams-file-consent.js';

// ─── Constants ───────────────────────────────────────────────────────────────

/**
 * Approximate max payload size in bytes for a Teams Adaptive Card.
 * Teams' actual limit is ~28KB for the card itself; we budget 4KB for the
 * Bot Framework activity envelope, leaving 24KB for card content.
 */
const TEAMS_MAX_PAYLOAD_BYTES = 24_000;

/** Adaptive Card schema URL. */
const ADAPTIVE_CARD_SCHEMA = 'http://adaptivecards.io/schemas/adaptive-card.json';

/** Adaptive Card version used throughout. */
const ADAPTIVE_CARD_VERSION = '1.4';

/** Characters of SQL a data preview shows, so the SQL cannot fill the card size limit. */
const DATA_PREVIEW_MAX_SQL_CHARS = 4_000;

/** ID of the hidden container that holds a data preview's SQL. */
const DATA_PREVIEW_SQL_ID = 'mj-data-preview-sql';

/** Characters of text a text preview shows, so the text cannot fill the card size limit. */
const TEXT_PREVIEW_MAX_CHARS = 4_000;

/** The `language` values the Teams CodeBlock element supports. */
const CODE_BLOCK_LANGUAGES = [
    'Bash', 'C', 'C++', 'C#', 'CSS', 'DOS', 'Go', 'GraphQL', 'HTML', 'Java', 'JavaScript', 'JSON', 'Objective-C',
    'Perl', 'PHP', 'PlainText', 'PowerShell', 'Python', 'SQL', 'TypeScript', 'Visual Basic', 'Verilog', 'VHDL', 'XML',
];

/** The CodeBlock languages, by lower-case name. */
const CODE_BLOCK_LANGUAGE_BY_NAME = new Map(CODE_BLOCK_LANGUAGES.map((language) => [language.toLowerCase(), language]));

// ─── Types ───────────────────────────────────────────────────────────────────

/**
 * Options for building a rich Adaptive Card response.
 */
export interface BuildRichCardOptions {
    /** Base URL of MJ Explorer for deep-linking. */
    explorerBaseURL?: string;
    /** MJ Conversation Artifact ID — links to the artifact viewer. */
    artifactId?: string;
    /** MJ Conversation ID — links to the conversation in MJ Explorer. */
    conversationId?: string;
    /** Set when the artifact is a report: the card names it and the button opens it. */
    report?: ReportSummary;
    /**
     * Set when the artifact has a preview. For data, the card names it and shows its SQL, and the rows
     * go in a separate message. For a picture, the card names it, and the picture goes in a separate message.
     */
    preview?: ArtifactPreview;
    /** The file types of the artifact: the card has a button for each, after "View in MJ Explorer". */
    fileTypes?: ArtifactFileType[];
}

/** Button title for an artifact that is a report. */
const OPEN_REPORT_TITLE = 'Open report';

// ─── Main Composer ───────────────────────────────────────────────────────────

/**
 * Build the complete Adaptive Card for an agent response.
 *
 * Layout:
 * ```
 * ┌─────────────────────────────────┐
 * │ [Avatar] **Agent Name**         │  ← ColumnSet (agent header)
 * │─────────────────────────────────│  ← separator on next element
 * │ Response text (TextBlocks)      │  ← from splitMarkdownIntoSections
 * │                                 │
 * │ ┌─ Artifact link ─────────────┐ │  ← Container (if artifact/conversation)
 * │ │ View in MJ Explorer         │ │
 * │ └─────────────────────────────┘ │
 * │                                 │
 * │ Completed in 4.2s · 1,240 tok  │  ← TextBlock (subtle footer)
 * ├─────────────────────────────────┤
 * │ [Action1] [Action2] [Explorer]  │  ← actions[] array
 * └─────────────────────────────────┘
 * ```
 */
export function BuildRichAdaptiveCard(
    result: ExecuteAgentResult | null,
    agent: MJAIAgentEntityExtended,
    responseText: string,
    options?: BuildRichCardOptions
): Record<string, unknown> {
    const body: Record<string, unknown>[] = [];
    const actions: Record<string, unknown>[] = [];

    // Agent header
    body.push(BuildAgentHeader(agent));

    // Text content (with separator from header)
    const textElements = BuildTextBody(responseText);
    if (textElements.length > 0) {
        // Add separator to first text element
        textElements[0] = { ...textElements[0], separator: true };
    }
    body.push(...textElements);

    if (options?.report) {
        body.push(BuildReportSummary(options.report));
    }

    if (options?.preview) {
        body.push(BuildArtifactPreview(options.preview));
    }

    // Media images
    if (result?.mediaOutputs && result.mediaOutputs.length > 0) {
        body.push(...buildMediaElements(result.mediaOutputs));
    }

    // Notification blocks
    const notifications = buildNotificationElements(result?.automaticCommands);
    if (notifications.length > 0) {
        body.push(...notifications);
    }

    // Response form (structured input from agent)
    if (result?.responseForm?.questions && result.responseForm.questions.length > 0) {
        body.push(...BuildResponseFormElements(result.responseForm, agent?.Name ?? undefined));
    }

    // Notes for file commands Teams cannot open (dropped from actions, not rendered dead)
    if (result?.actionableCommands && result.actionableCommands.length > 0) {
        body.push(...BuildUnopenableResourceNotes(result.actionableCommands));
    }

    // Metadata footer
    if (result?.agentRun) {
        body.push(BuildMetadataFooter(result));
    }

    // Action buttons (go in the card's top-level actions array)
    const linkedArtifactId = options?.explorerBaseURL ? options.artifactId : undefined;
    const commands = RemoveLinkedArtifactCommands(result?.actionableCommands ?? [], linkedArtifactId);
    if (commands.length > 0) {
        actions.push(...BuildActionButtons(commands, options?.explorerBaseURL));
    }

    // "Open in MJ Explorer" action (single action button, no inline body link)
    const explorerAction = BuildExplorerLink(
        options?.explorerBaseURL,
        options?.artifactId,
        options?.conversationId,
        options?.report ? OPEN_REPORT_TITLE : undefined
    );
    if (explorerAction) {
        actions.push(explorerAction);
    }
    if (options?.artifactId && options.fileTypes) {
        actions.push(...BuildFileButtons(options.artifactId, options.fileTypes));
    }

    // Enforce payload size limit
    const card = assembleCard(body, actions);
    return enforcePayloadSize(card, responseText, options);
}

/** @deprecated Use {@link BuildRichAdaptiveCard}. */
export function buildRichAdaptiveCard(
    result: ExecuteAgentResult | null,
    agent: MJAIAgentEntityExtended,
    responseText: string,
    options?: BuildRichCardOptions
): Record<string, unknown> {
    return BuildRichAdaptiveCard(result, agent, responseText, options);
}

/**
 * Build a ColumnSet showing the agent's avatar and name.
 */
export function BuildAgentHeader(agent: MJAIAgentEntityExtended): Record<string, unknown> {
    const agentName = agent.Name ?? 'Agent';
    const columns: Record<string, unknown>[] = [];

    const logoURL = agent.LogoURL;
    if (logoURL && typeof logoURL === 'string' && logoURL.startsWith('https://')) {
        columns.push({
            type: 'Column',
            width: 'auto',
            items: [{
                type: 'Image',
                url: logoURL,
                size: 'Small',
                style: 'Person',
                altText: agentName,
            }],
        });
    }

    columns.push({
        type: 'Column',
        width: 'stretch',
        verticalContentAlignment: 'Center',
        items: [{
            type: 'TextBlock',
            text: `**${agentName}**`,
            wrap: true,
            weight: 'Bolder',
        }],
    });

    return {
        type: 'ColumnSet',
        columns,
    };
}

/** @deprecated Use {@link BuildAgentHeader}. */
export function buildAgentHeader(agent: MJAIAgentEntityExtended): Record<string, unknown> {
    return BuildAgentHeader(agent);
}

/**
 * Convert markdown text to Adaptive Card TextBlock elements.
 * Uses `splitMarkdownIntoSections` from the shared message formatter.
 */
export function BuildTextBody(markdown: string): Record<string, unknown>[] {
    const sections = SplitMarkdownIntoSections(markdown);
    const elements: Record<string, unknown>[] = [];

    for (const section of sections) {
        switch (section.Type) {
            case 'header':
                elements.push({
                    type: 'TextBlock',
                    text: section.Content,
                    size: 'Large',
                    weight: 'Bolder',
                    wrap: true,
                    spacing: 'Medium',
                });
                break;
            case 'code':
                elements.push({
                    type: 'TextBlock',
                    text: '```\n' + section.Content + '\n```',
                    fontType: 'Monospace',
                    wrap: true,
                    spacing: 'Small',
                });
                break;
            case 'text':
                elements.push({
                    type: 'TextBlock',
                    text: section.Content,
                    wrap: true,
                });
                break;
        }
    }

    // Ensure at least one element
    if (elements.length === 0) {
        elements.push({
            type: 'TextBlock',
            text: markdown || '(empty response)',
            wrap: true,
        });
    }

    return elements;
}

/** @deprecated Use {@link BuildTextBody}. */
export function buildTextBody(markdown: string): Record<string, unknown>[] {
    return BuildTextBody(markdown);
}

/**
 * Build an Adaptive Card Container linking to the artifact in MJ Explorer.
 * Returns null if no explorer URL or neither artifact/conversation ID is available.
 */
export function BuildArtifactCard(
    artifactId: string,
    explorerBaseURL: string
): Record<string, unknown> {
    const base = TrimTrailingSlashes(explorerBaseURL);
    const artifactLink = `${base}/resource/artifact/${encodeURIComponent(artifactId)}`;

    return {
        type: 'Container',
        style: 'emphasis',
        spacing: 'Medium',
        items: [
            {
                type: 'TextBlock',
                text: 'View full artifact in MJ Explorer',
                wrap: true,
                weight: 'Bolder',
                size: 'Small',
            },
        ],
        selectAction: {
            type: 'Action.OpenUrl',
            url: artifactLink,
        },
    };
}

/** @deprecated Use {@link BuildArtifactCard}. */
export function buildArtifactCard(
    artifactId: string,
    explorerBaseURL: string
): Record<string, unknown> {
    return BuildArtifactCard(artifactId, explorerBaseURL);
}

/**
 * Body notes for `open:url` commands whose URI Teams cannot open.
 *
 * The button is dropped by {@link buildActionButtons} rather than rendered dead; this names what
 * was produced and points at the artifact link, which is the one route to the bytes from Teams
 * (unlike Slack, there is no file-upload path here).
 */
export function BuildUnopenableResourceNotes(commands: ActionableCommand[]): Record<string, unknown>[] {
    const notes: string[] = [];

    for (const cmd of commands.slice(0, 5)) {
        if (cmd.type === 'open:url' && 'url' in cmd && !IsOpenableURI(cmd.url)) {
            notes.push(`📄 _${cmd.label ?? 'File'} — open it with "View in MJ Explorer" below._`);
        } else if (cmd.type === 'compose:email') {
            // A mailto: URL fails isOpenableURI, so buildActionButtons drops it. Without this note
            // the command would render as nothing at all and the user would never learn a draft
            // exists. Name the draft by its label only — no recipient or subject on a shared surface.
            notes.push(formatComposeEmailNote(cmd));
        }
    }

    if (notes.length === 0) return [];

    return notes.map(text => ({
        type: 'TextBlock',
        text,
        wrap: true,
        isSubtle: true,
        spacing: 'Small',
    }));
}

/** @deprecated Use {@link BuildUnopenableResourceNotes}. */
export function buildUnopenableResourceNotes(commands: ActionableCommand[]): Record<string, unknown>[] {
    return BuildUnopenableResourceNotes(commands);
}

/**
 * Describe a `compose:email` command for a Teams body note.
 *
 * Teams cannot open a `mailto:` from an Action.OpenUrl (its URI check accepts http/https only), so
 * the draft is described and the user is pointed at Explorer, where the Email Draft artifact holds
 * the full text. DELIBERATELY WITHOUT the recipient or subject: a Teams channel or group chat is a
 * shared, retained surface, and correspondence metadata safe for the person who will send the mail
 * is not safe for every participant. Only the label and the route back are shown; recipient and
 * subject would need an explicit private-context signal from the adapter, which does not exist yet.
 */
function formatComposeEmailNote(cmd: ComposeEmailCommand): string {
    return `✉️ _${escapeCardMarkdown(cmd.label || 'Email draft')} — email draft available; open it with "View in MJ Explorer" below to review and send._`;
}

/**
 * Escape the markdown subset an Adaptive Card TextBlock renders.
 *
 * Every field here is AGENT-AUTHORED, and TextBlock renders links. Without this a subject of
 * `Renewal [click here](https://evil.example)` becomes a live hyperlink inside an official MJ
 * card — the same "never hand the user a hostile link" case the adapter guards elsewhere through
 * isOpenableURI. Brackets and parens defuse links; underscores and asterisks stop agent text from
 * breaking out of the surrounding italics.
 */
function escapeCardMarkdown(text: string): string {
    return text.replace(/([\[\]()_*`\\])/g, '\\$1');
}

/**
 * Build Action.OpenUrl buttons from actionable commands.
 * Handles `open:url` and `open:resource` command types. `compose:email` carries a mailto: URL,
 * which Teams will not open from a button — it is surfaced by buildUnopenableResourceNotes instead.
 * Returns at most 5 action buttons.
 */
export function BuildActionButtons(
    commands: ActionableCommand[],
    explorerBaseURL?: string
): Record<string, unknown>[] {
    const actions: Record<string, unknown>[] = [];

    for (const cmd of commands.slice(0, 5)) {
        if (cmd.type === 'open:url' && 'url' in cmd) {
            if (!IsOpenableURI(cmd.url)) continue;
            // A dead button is worse than no button — see isOpenableURI. The dropped command is
            // surfaced as a body note by buildUnopenableResourceNotes.
            actions.push({
                type: 'Action.OpenUrl',
                title: truncateToLength(cmd.label ?? 'Open Link', 40),
                url: cmd.url,
            });
        } else if (cmd.type === 'open:resource') {
            const resourceCmd = cmd as OpenResourceCommand;
            const deepLink = BuildExplorerDeepLink(resourceCmd, explorerBaseURL);
            if (deepLink) {
                actions.push({
                    type: 'Action.OpenUrl',
                    title: truncateToLength(cmd.label ?? 'View in Explorer', 40),
                    url: deepLink,
                });
            }
        }
    }

    return actions;
}

/** @deprecated Use {@link BuildActionButtons}. */
export function buildActionButtons(
    commands: ActionableCommand[],
    explorerBaseURL?: string
): Record<string, unknown>[] {
    return BuildActionButtons(commands, explorerBaseURL);
}

/**
 * Build a block that names a report and gives its description. The report itself runs only in
 * MJ Explorer, so the card shows this summary instead.
 */
export function BuildReportSummary(report: ReportSummary): Record<string, unknown> {
    const items: Record<string, unknown>[] = [
        { type: 'TextBlock', text: `📊 ${escapeCardMarkdown(report.Title)}`, weight: 'Bolder', wrap: true },
    ];
    if (report.Description) {
        items.push({ type: 'TextBlock', text: escapeCardMarkdown(report.Description), wrap: true, isSubtle: true, spacing: 'Small' });
    }
    return { type: 'Container', style: 'emphasis', spacing: 'Medium', items };
}

/**
 * Build a data preview: the title, the row count, and the SQL behind a "Show SQL" button. Teams
 * shows the rows in a separate message, where the reader can scroll the table sideways.
 */
export function BuildDataPreview(preview: DataPreview): Record<string, unknown> {
    const items: Record<string, unknown>[] = [{
        type: 'TextBlock',
        text: `📋 ${escapeCardMarkdown(preview.Title)} · ${DescribeRowCount(preview.TotalRowCount)}`,
        weight: 'Bolder',
        wrap: true,
    }];
    if (preview.SQL) {
        items.push(...buildSqlToggle(preview.SQL));
    }
    return { type: 'Container', spacing: 'Medium', items };
}

/** Build the card section for an artifact preview of any kind. */
export function BuildArtifactPreview(preview: ArtifactPreview): Record<string, unknown> {
    switch (preview.Kind) {
        case 'data':
            return BuildDataPreview(preview);
        case 'text':
            return BuildTextPreview(preview);
        case 'summary':
            return BuildSummaryPreview(preview);
        case 'picture':
            return BuildPicturePreview(preview);
    }
}

/**
 * Build a text preview: the title, then the text as formatted Markdown, as code in a Teams
 * CodeBlock, or as plain text, then the note on what the preview leaves out.
 */
export function BuildTextPreview(preview: TextPreview): Record<string, unknown> {
    const icon = preview.Format === 'code' ? '💻' : '📄';
    const text = preview.Text.length > TEXT_PREVIEW_MAX_CHARS ? `${preview.Text.slice(0, TEXT_PREVIEW_MAX_CHARS)}\n…` : preview.Text;
    return {
        type: 'Container',
        spacing: 'Medium',
        items: [previewTitle(icon, preview.Title), ...textPreviewBody(preview, text), ...previewNote(preview.Note)],
    };
}

/** Build a summary preview: the title, the facts on one line, the items as a list, then the note. */
export function BuildSummaryPreview(preview: SummaryPreview): Record<string, unknown> {
    const items = [previewTitle('📎', preview.Title), ...previewFacts(preview.Facts)];
    if (preview.Items.length > 0) {
        items.push({ type: 'TextBlock', text: preview.Items.map((item) => `- ${escapeCardMarkdown(item)}`).join('\n'), wrap: true, spacing: 'Small' });
    }
    items.push(...previewNote(preview.Note));
    return { type: 'Container', spacing: 'Medium', items };
}

/** Build a picture preview: the title and the facts. The picture itself goes in a separate message. */
export function BuildPicturePreview(preview: PicturePreview): Record<string, unknown> {
    return { type: 'Container', spacing: 'Medium', items: [previewTitle('🖼️', preview.Title), ...previewFacts(preview.Facts)] };
}

/** The bold title line of a preview. */
function previewTitle(icon: string, title: string): Record<string, unknown> {
    return { type: 'TextBlock', text: `${icon} ${escapeCardMarkdown(title)}`, weight: 'Bolder', wrap: true };
}

/** The facts of a preview on one subtle line, or nothing when there are no facts. */
function previewFacts(facts: string[]): Record<string, unknown>[] {
    return facts.length > 0
        ? [{ type: 'TextBlock', text: facts.map(escapeCardMarkdown).join(' · '), wrap: true, isSubtle: true, spacing: 'Small' }]
        : [];
}

/** The note on what a preview leaves out, as a small subtle line, or nothing. */
function previewNote(note: string | null): Record<string, unknown>[] {
    return note ? [{ type: 'TextBlock', text: escapeCardMarkdown(note), wrap: true, isSubtle: true, size: 'Small', spacing: 'Small' }] : [];
}

/** The elements that show the text of a text preview in its format. */
function textPreviewBody(preview: TextPreview, text: string): Record<string, unknown>[] {
    switch (preview.Format) {
        case 'markdown':
            return BuildTextBody(text);
        case 'code':
            return [buildCodeBlock(text, preview.Language)];
        case 'plain':
            return [{ type: 'TextBlock', text: escapeCardMarkdown(text), wrap: true }];
    }
}

/**
 * A Teams CodeBlock. Teams shows it only in the desktop and web clients; other clients show the
 * fallback, the code in a monospace text block.
 */
function buildCodeBlock(code: string, language: string | null): Record<string, unknown> {
    return {
        type: 'CodeBlock',
        codeSnippet: code,
        language: codeBlockLanguage(language),
        startLineNumber: 1,
        fallback: { type: 'TextBlock', text: '```\n' + code + '\n```', fontType: 'Monospace', wrap: true },
    };
}

/** The CodeBlock language with the same name, in any case, or `PlainText`. */
function codeBlockLanguage(language: string | null): string {
    return (language && CODE_BLOCK_LANGUAGE_BY_NAME.get(language.trim().toLowerCase())) || 'PlainText';
}

/** A "Show SQL" button and the hidden container it shows. */
function buildSqlToggle(sql: string): Record<string, unknown>[] {
    const shownSql = sql.length > DATA_PREVIEW_MAX_SQL_CHARS ? `${sql.slice(0, DATA_PREVIEW_MAX_SQL_CHARS)}\n…` : sql;
    return [
        {
            type: 'ActionSet',
            spacing: 'Small',
            actions: [{ type: 'Action.ToggleVisibility', title: 'Show SQL', targetElements: [DATA_PREVIEW_SQL_ID] }],
        },
        {
            type: 'Container',
            id: DATA_PREVIEW_SQL_ID,
            isVisible: false,
            items: [{ type: 'TextBlock', text: '```\n' + shownSql + '\n```', fontType: 'Monospace', wrap: true }],
        },
    ];
}

/**
 * Build an "Open in MJ Explorer" Action.OpenUrl.
 * Prefers artifact link; falls back to conversation link.
 * Returns null if neither ID is available or no explorer URL.
 *
 * @param artifactTitle - Button title for the artifact link.
 */
export function BuildExplorerLink(
    explorerBaseURL?: string,
    artifactId?: string,
    conversationId?: string,
    artifactTitle: string = 'View in MJ Explorer'
): Record<string, unknown> | null {
    if (!explorerBaseURL) return null;
    if (!conversationId && !artifactId) return null;

    const base = TrimTrailingSlashes(explorerBaseURL);

    if (artifactId) {
        return {
            type: 'Action.OpenUrl',
            title: artifactTitle,
            url: `${base}/resource/artifact/${encodeURIComponent(artifactId)}`,
        };
    }

    if (conversationId) {
        return {
            type: 'Action.OpenUrl',
            title: 'Open in MJ Explorer',
            url: `${base}/app/Chat/Conversations?conversationId=${encodeURIComponent(conversationId)}`,
        };
    }

    return null;
}

/** @deprecated Use {@link BuildExplorerLink}. */
export function buildExplorerLink(
    explorerBaseURL?: string,
    artifactId?: string,
    conversationId?: string
): Record<string, unknown> | null {
    return BuildExplorerLink(explorerBaseURL, artifactId, conversationId);
}

/**
 * Build a subtle metadata footer with timing and token info.
 */
export function BuildMetadataFooter(result: ExecuteAgentResult): Record<string, unknown> {
    const parts: string[] = [];

    const agentRun = result.agentRun;
    if (agentRun) {
        const startTime = agentRun.StartedAt;
        const endTime = agentRun.CompletedAt;
        if (startTime && endTime) {
            const durationMs = new Date(endTime).getTime() - new Date(startTime).getTime();
            const durationSec = (durationMs / 1000).toFixed(1);
            parts.push(`Completed in ${durationSec}s`);
        }

        const stepCount = agentRun.Steps?.length ?? 0;
        if (stepCount > 0) {
            parts.push(`${stepCount} step${stepCount === 1 ? '' : 's'}`);
        }

        const tokens = agentRun.TotalTokensUsed;
        if (tokens != null && tokens > 0) {
            parts.push(`${tokens.toLocaleString()} tokens`);
        }

        const cost = agentRun.TotalCostRollup ?? agentRun.TotalCost;
        if (cost != null && cost > 0) {
            parts.push(`$${cost.toFixed(cost < 0.01 ? 4 : 2)}`);
        }
    }

    return {
        type: 'TextBlock',
        text: parts.length > 0 ? parts.join(' · ') : 'Completed',
        size: 'Small',
        isSubtle: true,
        wrap: true,
        spacing: 'Medium',
        separator: true,
    };
}

/** @deprecated Use {@link BuildMetadataFooter}. */
export function buildMetadataFooter(result: ExecuteAgentResult): Record<string, unknown> {
    return BuildMetadataFooter(result);
}

/**
 * Build a full Adaptive Card for an error message.
 */
export function BuildErrorCard(errorMessage: string): Record<string, unknown> {
    return {
        type: 'AdaptiveCard',
        version: ADAPTIVE_CARD_VERSION,
        '$schema': ADAPTIVE_CARD_SCHEMA,
        body: [
            {
                type: 'TextBlock',
                text: `⚠️ ${errorMessage}`,
                wrap: true,
                color: 'Attention',
                weight: 'Bolder',
            },
        ],
    };
}

/** @deprecated Use {@link BuildErrorCard}. */
export function buildErrorCard(errorMessage: string): Record<string, unknown> {
    return BuildErrorCard(errorMessage);
}

// ─── Internal Helpers ────────────────────────────────────────────────────────

/**
 * Build notification elements from automatic commands.
 */
function buildNotificationElements(commands: AutomaticCommand[] | undefined): Record<string, unknown>[] {
    if (!commands || commands.length === 0) return [];

    const elements: Record<string, unknown>[] = [];

    for (const cmd of commands) {
        if (cmd.type !== 'notification') continue;
        const icon = NOTIFICATION_ICONS[cmd.severity ?? 'info'];
        elements.push({
            type: 'TextBlock',
            text: `${icon} ${cmd.message}`,
            wrap: true,
            size: 'Small',
            spacing: 'Small',
        });
    }

    return elements;
}

/** Unicode icons for notification severities (Adaptive Cards don't support Slack emoji syntax). */
const NOTIFICATION_ICONS: Record<string, string> = {
    success: '✅',
    info: 'ℹ️',
    warning: '⚠️',
    error: '❌',
};

/**
 * Build response form elements from an AgentResponseForm.
 *
 * Adaptive Cards support native input elements (Input.Text, Input.Number,
 * Input.Date, Input.Time, Input.ChoiceSet) so we render the form inline
 * in the card body rather than requiring a separate modal.
 *
 * Note: Action.Submit handlers are out of scope — forms are rendered
 * read-only as a summary for now. Full interactivity is follow-up work
 * (requires Task Modules or Action.Submit webhook handling).
 */
export function BuildResponseFormElements(
    form: AgentResponseForm,
    agentName?: string
): Record<string, unknown>[] {
    const elements: Record<string, unknown>[] = [];

    // Form title
    if (form.title) {
        elements.push({
            type: 'TextBlock',
            text: `**${form.title}**`,
            wrap: true,
            size: 'Medium',
            weight: 'Bolder',
            spacing: 'Medium',
            separator: true,
        });
    }

    // Form description
    if (form.description) {
        elements.push({
            type: 'TextBlock',
            text: form.description,
            wrap: true,
            size: 'Small',
            isSubtle: true,
        });
    }

    // Input elements for each question
    for (const question of form.questions) {
        const inputEl = buildFormInputElement(question);
        if (inputEl) {
            elements.push(inputEl);
        }
    }

    // Submit action rendered as an ActionSet in the body
    // (Action.Submit in an ActionSet is the Adaptive Card pattern for inline forms)
    // `mj_agent` carries the ASKING agent's name back with the answer. Teams has no thread
    // history (fetchThreadHistory is a Graph-API TODO returning []), so thread affinity cannot
    // recover it: a submit with no agent on it resolves to the DEFAULT agent, and the reply to
    // "@Query Builder ..." arrived from Betty instead. Not read as a form field —
    // extractFormFields only takes the `mj_form_` prefix.
    elements.push({
        type: 'ActionSet',
        actions: [{
            type: 'Action.Submit',
            title: form.submitLabel ?? 'Submit',
            style: 'positive',
            data: agentName
                ? { action: 'mj:form_submit', mj_agent: agentName }
                : { action: 'mj:form_submit' },
        }],
    });

    return elements;
}

/** @deprecated Use {@link BuildResponseFormElements}. */
export function buildResponseFormElements(
    form: AgentResponseForm,
    agentName?: string
): Record<string, unknown>[] {
    return BuildResponseFormElements(form, agentName);
}

/**
 * Build the appropriate Adaptive Card input element for a form question.
 */
function buildFormInputElement(question: FormQuestion): Record<string, unknown> | null {
    const qType = question.type;
    const baseProps = {
        id: `mj_form_${question.id}`,
        isRequired: question.required ?? false,
        label: question.label,
        errorMessage: question.required ? `${question.label} is required` : undefined,
    };

    switch (qType.type) {
        case 'text':
        case 'email':
            return {
                type: 'Input.Text',
                ...baseProps,
                placeholder: qType.placeholder ?? '',
                maxLength: qType.maxLength,
                style: qType.type === 'email' ? 'Email' : 'Text',
            };

        case 'textarea':
            return {
                type: 'Input.Text',
                ...baseProps,
                placeholder: qType.placeholder ?? '',
                maxLength: qType.maxLength,
                isMultiline: true,
            };

        case 'number':
        case 'currency':
            return {
                type: 'Input.Number',
                ...baseProps,
                min: qType.min,
                max: qType.max,
                placeholder: qType.type === 'currency' ? (qType.prefix ?? '$') + '0.00' : undefined,
            };

        case 'date':
        case 'datetime':
            return {
                type: 'Input.Date',
                ...baseProps,
            };

        case 'time':
            return {
                type: 'Input.Time',
                ...baseProps,
            };

        case 'buttongroup':
        case 'radio':
        case 'dropdown': {
            const opts = qType.options ?? [];
            return {
                type: 'Input.ChoiceSet',
                ...baseProps,
                style: qType.type === 'dropdown' ? 'Compact' : 'Expanded',
                choices: opts.slice(0, 100).map(opt => ({
                    title: String(opt.label),
                    value: String(opt.value),
                })),
            };
        }

        case 'checkbox': {
            const opts = qType.options ?? [];
            return {
                type: 'Input.ChoiceSet',
                ...baseProps,
                isMultiSelect: true,
                style: 'Expanded',
                choices: opts.slice(0, 100).map(opt => ({
                    title: String(opt.label),
                    value: String(opt.value),
                })),
            };
        }

        case 'slider':
            // Adaptive Cards don't have a native slider — use number input with min/max
            return {
                type: 'Input.Number',
                ...baseProps,
                min: qType.min,
                max: qType.max,
                placeholder: `${qType.min} - ${qType.max}${qType.suffix ? ' ' + qType.suffix : ''}`,
            };

        case 'daterange':
            // No native date range — render as two date inputs in a ColumnSet
            return {
                type: 'ColumnSet',
                columns: [
                    {
                        type: 'Column',
                        width: 'stretch',
                        items: [{
                            type: 'Input.Date',
                            id: `mj_form_${question.id}_start`,
                            label: `${question.label} (Start)`,
                            isRequired: question.required ?? false,
                        }],
                    },
                    {
                        type: 'Column',
                        width: 'stretch',
                        items: [{
                            type: 'Input.Date',
                            id: `mj_form_${question.id}_end`,
                            label: `${question.label} (End)`,
                            isRequired: question.required ?? false,
                        }],
                    },
                ],
            };

        default:
            // Fallback to text input
            return {
                type: 'Input.Text',
                ...baseProps,
                placeholder: `Enter ${question.label}`,
            };
    }
}

/**
 * Build image elements from media outputs.
 */
function buildMediaElements(mediaOutputs: MediaOutput[]): Record<string, unknown>[] {
    return mediaOutputs
        .filter(m => typeof m.url === 'string' && m.url.startsWith('https://'))
        .slice(0, 5)
        .map(m => ({
            type: 'Image',
            url: m.url,
            altText: m.description ?? m.label ?? 'Agent output',
            size: 'Large',
            spacing: 'Medium',
        }));
}


/**
 * Assemble the final Adaptive Card JSON structure.
 */
/** An Adaptive Card with the version and schema every MJ card uses. */
export function BuildAdaptiveCard(body: Record<string, unknown>[], actions: Record<string, unknown>[]): Record<string, unknown> {
    return assembleCard(body, actions);
}

function assembleCard(
    body: Record<string, unknown>[],
    actions: Record<string, unknown>[]
): Record<string, unknown> {
    const card: Record<string, unknown> = {
        type: 'AdaptiveCard',
        version: ADAPTIVE_CARD_VERSION,
        '$schema': ADAPTIVE_CARD_SCHEMA,
        body,
    };

    if (actions.length > 0) {
        card.actions = actions;
    }

    return card;
}

/**
 * Enforce the Teams payload size limit via progressive truncation.
 *
 * Strategy:
 * 1. If under budget, return as-is
 * 2. Truncate long TextBlocks to 500 chars
 * 3. Truncate to 200 chars
 * 4. Remove tail body elements
 * 5. Add "View full in MJ Explorer" link if available
 */
function enforcePayloadSize(
    card: Record<string, unknown>,
    fullText: string,
    options?: BuildRichCardOptions
): Record<string, unknown> {
    let serialized = JSON.stringify(card);
    if (serialized.length <= TEAMS_MAX_PAYLOAD_BYTES) return card;

    const body = card.body as Record<string, unknown>[];

    // Pass 1: truncate TextBlocks to 500 chars
    let trimmedBody = truncateTextBlocks(body, 500);
    let trimmedCard = { ...card, body: trimmedBody };
    serialized = JSON.stringify(trimmedCard);
    if (serialized.length <= TEAMS_MAX_PAYLOAD_BYTES) return trimmedCard;

    // Pass 2: truncate TextBlocks to 200 chars
    trimmedBody = truncateTextBlocks(body, 200);
    trimmedCard = { ...card, body: trimmedBody };
    serialized = JSON.stringify(trimmedCard);
    if (serialized.length <= TEAMS_MAX_PAYLOAD_BYTES) return trimmedCard;

    // Pass 3: remove tail body elements (keep header + at least 1 text element)
    const reduced = [...trimmedBody];
    while (reduced.length > 2 && JSON.stringify({ ...card, body: reduced }).length > TEAMS_MAX_PAYLOAD_BYTES) {
        reduced.splice(reduced.length - 1, 1);
    }

    // Add truncation notice
    reduced.push({
        type: 'TextBlock',
        text: '_Response truncated due to length._',
        wrap: true,
        isSubtle: true,
        size: 'Small',
        spacing: 'Medium',
    });

    // Add "View full in MJ Explorer" action if possible
    const explorerLink = BuildExplorerLink(
        options?.explorerBaseURL,
        options?.artifactId,
        options?.conversationId,
        options?.report ? OPEN_REPORT_TITLE : undefined
    );
    const actions = (card.actions as Record<string, unknown>[] | undefined) ?? [];
    const finalActions = explorerLink
        ? [...actions.filter(a => a.title !== explorerLink.title && a.title !== 'Open in MJ Explorer'), explorerLink]
        : actions;

    return {
        ...card,
        body: reduced,
        ...(finalActions.length > 0 ? { actions: finalActions } : {}),
    };
}

/**
 * Clone body elements with TextBlock text fields truncated to maxChars.
 */
function truncateTextBlocks(body: Record<string, unknown>[], maxChars: number): Record<string, unknown>[] {
    return body.map(element => {
        if (element.type !== 'TextBlock') return element;
        const text = element.text;
        if (typeof text !== 'string' || text.length <= maxChars) return element;
        return {
            ...element,
            text: text.substring(0, maxChars) + '...',
        };
    });
}

/**
 * Truncate a string to a given length with ellipsis.
 */
function truncateToLength(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return text.substring(0, maxLength - 3) + '...';
}
