import { createHash, randomUUID } from 'node:crypto';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseArtifactToolLibrary,
    ArtifactJsonValue,
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolResult,
    ResolveEmbeddedArtifactId,
    ResolveEmbeddedVersionId,
    type ArtifactToolExecutionContext
} from '@memberjunction/ai-core-plus';
import {
    ApplyDocumentDesignConfigToMarkdown,
    ArtifactEmbedMode,
    CompileSafeUserRegex,
    ComputeDocumentStats,
    DOCUMENT_DESIGN_PRESETS,
    DocumentBlockKind,
    DocumentBlockMode,
    DocumentBlockSpec,
    DocumentDesignConfig,
    DocumentLiveBlockEngine,
    ExtractDocumentDesignConfig,
    IsSafeUserRegex,
    IsValidDocumentDesignPresetID,
    ValidateFrozenBlockSnapshot
} from '@memberjunction/core-entities';
import { EnsureNodeVmSafeRegexExecutorRegistered, ExecuteSafeRegexBatchWithRecovery } from './node-vm-safe-regex';
import { ExecuteStructuredLineGrep, UnsearchableLine as UnsearchableDocumentLine } from './grepHelper';
import {
    type ArtifactSuggestionAnchor,
    ExecuteArtifactCommentTool,
    ExecuteListSuggestionsTool,
    ExecuteProposeSuggestionTool,
    ExecuteReviewSuggestionTool,
    GetSharedCommentAndSuggestionToolDefinitions,
    ParseSuggestionAnchor,
    ValidateEmbeddedArtifactAccess
} from './artifact-comment-suggestion-helper';

const TOOL_REGEX_BUDGET_MS = 150;
const BATCH_REGEX_MAX_MS = 40;
const MAX_BATCH_ITEMS = 512;
const MAX_BATCH_CHARS = 262_144;
const MAX_REGEX_INPUT_BYTES = 65_536;
const MAX_SAFE_UTF16_UNITS_FOR_64KB = 21_845;
const MAX_REPORTED_UNSEARCHABLE_BLOCKS = 25;

function exceedsRegexInputBytes(text: string): boolean {
    if (text.length <= MAX_SAFE_UTF16_UNITS_FOR_64KB) {
        return false;
    }
    return Buffer.byteLength(text, 'utf8') > MAX_REGEX_INPUT_BYTES;
}

export interface UnsearchableDocumentBlock {  // case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
    blockId: string;
    startLine: number;
    endLine: number;
    reason: 'exceeds_64kb_regex_limit' | 'regex_timeout';
}

export type { UnsearchableDocumentLine };

/**
 * Logical block parsed from a Markdown Document.
 */
export interface ParsedMarkdownLogicalBlock {  // case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
    /** Stable block identifier (from `<!-- mj-block-id: ... -->`, `BlockSpec.BlockID`, or deterministic `blk-<index>`). */
    blockId: string;
    /** True when the block carried an explicit `<!-- mj-block-id: ... -->` anchor comment in the Markdown (`D6`). */
    hasExplicitId?: boolean;
    /** Block kind (`'heading' | 'paragraph' | 'table' | 'code' | 'callout' | 'list' | 'mj-block'`). */
    kind: 'heading' | 'paragraph' | 'table' | 'code' | 'callout' | 'list' | 'mj-block';
    /** Heading level (1–6) when `kind === 'heading'`. */
    headingLevel?: number;
    /** Heading title text when `kind === 'heading'`. */
    headingText?: string;
    /** 1-based start line in the Markdown document. */
    startLine: number;
    /** 1-based end line in the Markdown document. */
    endLine: number;
    /** Raw Markdown text of this block. */
    rawMarkdown: string;
    /** Parsed embedded MJ block specification when `kind === 'mj-block'`. */
    mjBlockSpec?: DocumentBlockSpec;
}

type ExtendedDocumentBlockSpec = DocumentBlockSpec & {
    CategoryField?: string;
    ValueFields?: string[];
};

const VALID_DISPLAY_MODES = new Set<NonNullable<DocumentBlockSpec['DisplayMode']>>([
    'grid',
    'cards',
    'summary',
    'table',
    'chart',
    'kpi'
]);

const VALID_CHART_TYPES = new Set<NonNullable<DocumentBlockSpec['ChartType']>>([
    'bar',
    'line',
    'pie',
    'area'
]);

function toDisplayMode(value: ArtifactJsonValue | undefined): DocumentBlockSpec['DisplayMode'] | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const normalized = value.trim().toLowerCase() as NonNullable<DocumentBlockSpec['DisplayMode']>;
    return VALID_DISPLAY_MODES.has(normalized) ? normalized : undefined;
}

function toChartType(value: ArtifactJsonValue | undefined): DocumentBlockSpec['ChartType'] | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const normalized = value.trim().toLowerCase() as NonNullable<DocumentBlockSpec['ChartType']>;
    return VALID_CHART_TYPES.has(normalized) ? normalized : undefined;
}

/**
 * Heading outline entry returned by `get_outline`.
 */
export interface DocumentOutlineNode {  // case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
    blockId: string;
    level: number;
    title: string;
    startLine: number;
    endLine: number;
    wordCount: number;
    embeddedBlocks: Array<{ blockId: string; kind: DocumentBlockKind; mode: DocumentBlockMode; title?: string }>;
}

/**
 * Server-side and agent tool library for `Markdown Document` artifacts (`MJ Docs`, § 3.6 & § 4).
 *
 * Provides structured document inspection (`get_outline`, `get_section`, `get_blocks`, `search_blocks`,
 * `grep`, `get_lines`) as well as revision-checked block mutations (`insert_block_after`, `replace_block`,
 * `delete_block`, `move_block`, `duplicate_block`, `upsert_table`, `insert_live_block`, `embed_artifact_block`).
 */
@RegisterClass(BaseArtifactToolLibrary, 'DocumentToolLibrary')
export class DocumentToolLibrary extends BaseArtifactToolLibrary {
    /**
     * Wall-clock budget, in milliseconds, for one regex `search_blocks` or `grep` call.
     * Defaults to {@link TOOL_REGEX_BUDGET_MS}; tests that assert a complete search raise it so
     * a loaded CI runner does not turn a timing margin into a failure.
     */
    public RegexBudgetMs: number = TOOL_REGEX_BUDGET_MS;

    protected override getSubclassToolList(): ArtifactToolDefinition[] {
        return [
            {
                name: 'get_outline',
                description:
                    'Returns the hierarchical heading outline of the Markdown document along with line ranges, word counts, and any embedded MJ live/artifact blocks.',
                inputSchema: {
                    type: 'object',
                    properties: {},
                    required: []
                }
            },
            {
                name: 'get_section',
                description:
                    'Returns the Markdown content of a specific section identified by heading title (case-insensitive substring) or heading blockId.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        heading: { type: 'string', description: 'Heading title or substring to match.' },
                        blockId: { type: 'string', description: 'Optional exact blockId of the heading.' }
                    }
                }
            },
            {
                name: 'get_blocks',
                description:
                    'Parses the document into logical blocks (headings, paragraphs, tables, code fences, callouts, lists, and :::mj-block directives) with blockId and revisionHash.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        kind: {
                            type: 'string',
                            description:
                                'Optional filter by block kind (heading, paragraph, table, code, callout, list, mj-block).'
                        }
                    }
                }
            },
            {
                name: 'search_blocks',
                description:
                    'Searches logical blocks in the document by case-insensitive literal substring (default false for use_regex) or by regular expression when use_regex is true.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        query: {
                            type: 'string',
                            description: 'Plain-text literal substring (default) or case-insensitive regex pattern (when use_regex is true) to find.'
                        },
                        use_regex: {
                            type: 'boolean',
                            description:
                                'Optional (default false): set true to evaluate query as a regular expression; defaults to false for literal substring matching with no 64 KB cap.'
                        },
                        useRegex: {
                            type: 'boolean',
                            description: 'Alias for use_regex (default false).'
                        }
                    },
                    required: ['query']
                }
            },
            {
                name: 'grep',
                description:
                    'Search lines in the document by case-insensitive literal substring (default false for use_regex) or by regular expression when use_regex is true. Returns a stable result object with matching lines and line numbers.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        pattern: {
                            type: 'string',
                            description: 'Literal text substring (default) or regex pattern (when use_regex/useRegex is true) to search for.'
                        },
                        flags: { type: 'string', description: 'Optional regex flags when use_regex is true (e.g., "i" for case-insensitive).' },
                        case_sensitive: {
                            type: 'boolean',
                            description:
                                'Case-sensitive matching. Defaults to false (case-insensitive) for literal search; when use_regex is true, defaults to regex flags (case-sensitive unless flags includes "i", and explicit case_sensitive overrides flags).'
                        },
                        caseSensitive: {
                            type: 'boolean',
                            description: 'Alias for case_sensitive (default false).'
                        },
                        use_regex: {
                            type: 'boolean',
                            description:
                                'Optional (default false): set true to evaluate pattern as a regular expression instead of a literal substring.'
                        },
                        useRegex: {
                            type: 'boolean',
                            description:
                                'Alias for use_regex (default false): set true to evaluate pattern as a regular expression instead of a literal substring.'
                        }
                    },
                    required: ['pattern']
                }
            },
            {
                name: 'get_lines',
                description: 'Return lines from `start` (0-based) for `count` lines.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        start: { type: 'number', description: 'Start line number (0-based).' },
                        count: { type: 'number', description: 'Number of lines to return.' }
                    },
                    required: ['start', 'count']
                }
            },
            {
                name: 'insert_block_after',
                description:
                    'Inserts a new Markdown block after `afterBlockId` (or at the end of the document if `afterBlockId` is omitted). Returns `updatedContent` and the new `revisionHash`.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        afterBlockId: {
                            type: 'string',
                            description: 'Block ID after which to insert. Use "START" to insert at the top.'
                        },
                        markdown: { type: 'string', description: 'Markdown content of the new block.' },
                        newBlockId: { type: 'string', description: 'Optional explicit block ID to stamp on the block.' },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash for optimistic concurrency checking.'
                        }
                    },
                    required: ['markdown']
                }
            },
            {
                name: 'replace_block',
                description:
                    'Replaces the Markdown content of the block identified by `blockId`. Supports optimistic concurrency via `expectedRevisionHash`.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        blockId: { type: 'string', description: 'Target blockId to replace.' },
                        markdown: { type: 'string', description: 'Replacement Markdown content.' },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    },
                    required: ['blockId', 'markdown']
                }
            },
            {
                name: 'delete_block',
                description: 'Deletes the block identified by `blockId` from the document.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        blockId: { type: 'string', description: 'Target blockId to delete.' },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    },
                    required: ['blockId']
                }
            },
            {
                name: 'upsert_table',
                description:
                    'Creates or replaces a GitHub-Flavored Markdown table with `headers` and `rows` at `blockId` or after `afterBlockId`.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        headers: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Column header labels.'
                        },
                        rows: {
                            type: 'array',
                            items: { type: 'array', items: { type: 'string' } },
                            description: '2D array of row cells.'
                        },
                        blockId: { type: 'string', description: 'Existing table blockId to replace.' },
                        afterBlockId: { type: 'string', description: 'BlockId after which to insert a new table.' },
                        alignments: {
                            type: 'array',
                            items: { type: 'string', enum: ['left', 'center', 'right'] },
                            description: 'Optional column alignments ("left", "center", or "right") matching headers.'
                        },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    },
                    required: ['headers', 'rows']
                }
            },
            {
                name: 'insert_live_block',
                description:
                    'Inserts a live MJ block (`EntityView`, `SavedQuery`, `DashboardPart`, or `InteractiveComponent`) serialized as a `:::mj-block` directive.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        blockId: { type: 'string', description: 'Unique ID for the block.' },
                        kind: {
                            type: 'string',
                            enum: ['EntityView', 'SavedQuery', 'DashboardPart', 'InteractiveComponent'],
                            description: 'Kind of MJ live block.'
                        },
                        title: { type: 'string', description: 'Display title for the block.' },
                        entityName: { type: 'string', description: 'Entity name when kind is EntityView.' },
                        viewId: { type: 'string', description: 'Saved UserView ID when kind is EntityView.' },
                        viewName: { type: 'string', description: 'Saved UserView Name when kind is EntityView.' },
                        extraFilter: { type: 'string', description: 'Optional ExtraFilter when kind is EntityView.' },
                        fields: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Field names to display when kind is EntityView.'
                        },
                        maxRows: { type: 'number', description: 'Maximum rows to fetch in live mode.' },
                        displayMode: {
                            type: 'string',
                            enum: ['grid', 'cards', 'summary', 'table', 'chart', 'kpi'],
                            description: 'Presentation mode for EntityView or SavedQuery blocks.'
                        },
                        chartType: {
                            type: 'string',
                            enum: ['bar', 'line', 'pie', 'area'],
                            description: 'Chart visualization type when displayMode is "chart".'
                        },
                        categoryField: {
                            type: 'string',
                            description: 'Category field name when displayMode is "chart".'
                        },
                        valueFields: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Numeric value field names when displayMode is "chart".'
                        },
                        queryId: { type: 'string', description: 'Saved Query ID when kind is SavedQuery.' },
                        queryName: { type: 'string', description: 'Saved Query Name when kind is SavedQuery.' },
                        parameters: {
                            type: 'object',
                            description: 'Query parameters when kind is SavedQuery.'
                        },
                        dashboardId: { type: 'string', description: 'Dashboard ID when kind is DashboardPart.' },
                        componentId: { type: 'string', description: 'Component ID when kind is InteractiveComponent.' },
                        afterBlockId: { type: 'string', description: 'Optional blockId after which to insert.' },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    },
                    required: ['kind']
                }
            },
            {
                name: 'embed_artifact_block',
                description:
                    'Embeds an OLE Artifact block (`Kind = "Artifact"`, e.g. a Whiteboard, Presentation, or Spreadsheet) into the document as a `:::mj-block` directive.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        blockId: { type: 'string', description: 'Optional unique block ID.' },
                        artifactId: {
                            type: 'string',
                            description: 'Target MJ: Artifacts UUID (or session short-ID like "B", "D", which is automatically resolved to its UUID).'
                        },
                        artifactType: {
                            type: 'string',
                            description: 'Artifact type name (e.g., "Whiteboard", "Presentation", "Excel Spreadsheet").'
                        },
                        title: { type: 'string', description: 'Optional caption/title for the embedded artifact.' },
                        embedMode: {
                            type: 'string',
                            enum: ['Inline', 'Link'],
                            description: '"Inline" for delegated child artifacts or "Link" for standalone artifacts.'
                        },
                        versionId: {
                            type: 'string',
                            description: 'Optional pinned MJ: Artifact Versions UUID (or session short ID such as "E"; omit to track latest version).'
                        },
                        sheetId: {
                            type: 'string',
                            description: 'Optional worksheet ID when embedding a Spreadsheet range or chart.'
                        },
                        sheetName: {
                            type: 'string',
                            description: 'Optional worksheet name when embedding a Spreadsheet range or chart.'
                        },
                        range: {
                            type: 'string',
                            description: 'Optional A1 cell range (e.g. "A1:D10") when embedding a Spreadsheet range.'
                        },
                        chartId: {
                            type: 'string',
                            description: 'Optional chart ID when embedding a chart from a Spreadsheet artifact.'
                        },
                        displayMode: {
                            type: 'string',
                            enum: ['grid', 'cards', 'summary', 'table', 'chart', 'kpi'],
                            description: 'Optional presentation layout mode for embedded range/chart previews.'
                        },
                        afterBlockId: { type: 'string', description: 'Optional blockId after which to insert.' },
                        replaceBlockId: {
                            type: 'string',
                            description: 'Optional existing blockId to replace instead of inserting a new block.'
                        },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    },
                    required: ['artifactId']
                }
            },
            {
                name: 'move_block',
                description: 'Moves an existing block (`blockId`) to a new position after `afterBlockId` (or `"START"` / end of document).',
                inputSchema: {
                    type: 'object',
                    properties: {
                        blockId: { type: 'string', description: 'Target blockId to move.' },
                        afterBlockId: {
                            type: 'string',
                            description: 'Block ID after which to move the block, "START" for top, or omit for end.'
                        },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    },
                    required: ['blockId']
                }
            },
            {
                name: 'duplicate_block',
                description: 'Duplicates an existing block (`blockId`) with a fresh unique block ID and inserts the copy.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        blockId: { type: 'string', description: 'Source blockId to duplicate.' },
                        afterBlockId: {
                            type: 'string',
                            description: 'Optional blockId after which to insert the copy (defaults to right after the source block, or "START").'
                        },
                        newBlockId: { type: 'string', description: 'Optional explicit block ID for the duplicated block.' },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    },
                    required: ['blockId']
                }
            },
            {
                name: 'mutate_markdown_table',
                description: 'Performs structured row or column mutations on an existing Markdown table block.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        blockId: { type: 'string', description: 'Target table blockId.' },
                        operation: {
                            type: 'string',
                            enum: ['add_row', 'update_row', 'delete_row', 'add_column', 'rename_column'],
                            description: 'Table mutation operation.'
                        },
                        rowIndex: { type: 'number', description: '0-based data row index for update_row / delete_row.' },
                        row: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Cell values array (in column order) for add_row / update_row.'
                        },
                        columnName: { type: 'string', description: 'Column header name for add_column / rename_column.' },
                        newColumnName: { type: 'string', description: 'Replacement column header name for rename_column.' },
                        defaultValue: { type: 'string', description: 'Default cell value when adding a column.' },
                        expectedRevisionHash: { type: 'string', description: 'Optional SHA-256 revision hash of the document prior to edit.' }
                    },
                    required: ['blockId', 'operation']
                }
            },
            {
                name: 'upsert_frontmatter',
                description: 'Creates or updates YAML frontmatter fields at the top of the Markdown document.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        fields: { type: 'object', description: 'Key/value pairs to set in YAML frontmatter.' },
                        removeKeys: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Optional frontmatter keys to remove.'
                        },
                        expectedRevisionHash: { type: 'string', description: 'Optional SHA-256 revision hash of the document prior to edit.' }
                    },
                    required: ['fields']
                }
            },
            {
                name: 'set_lock',
                description: 'Locks a Markdown heading section via `<!-- mj-lock: owner-only -->`.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        headingLineNumber: { type: 'number', description: '1-based line number of the Markdown heading to lock.' },
                        heading: { type: 'string', description: 'Optional heading text if headingLineNumber is omitted.' },
                        blockId: { type: 'string', description: 'Optional heading blockId if headingLineNumber is omitted.' },
                        expectedRevisionHash: { type: 'string', description: 'Optional SHA-256 revision hash of the document prior to edit.' }
                    }
                }
            },
            {
                name: 'release_lock',
                description: 'Removes a `<!-- mj-lock -->` guard from a Markdown heading section if the actor is authorized.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        headingLineNumber: { type: 'number', description: '1-based line number of the locked Markdown heading.' },
                        heading: { type: 'string', description: 'Optional heading text if headingLineNumber is omitted.' },
                        blockId: { type: 'string', description: 'Optional heading blockId if headingLineNumber is omitted.' },
                        expectedRevisionHash: { type: 'string', description: 'Optional SHA-256 revision hash of the document prior to edit.' }
                    }
                }
            },
            {
                name: 'get_design_options',
                description:
                    'Returns the available Document Design Presets (typography, accent palette, margins, page defaults), the document’s active design configuration from frontmatter, and live document stats (words, estimated reading time, estimated pages).',
                inputSchema: {
                    type: 'object',
                    properties: {},
                    required: []
                }
            },
            {
                name: 'set_design_preset',
                description:
                    'Applies a Document Design Preset and optional page setup (pageSize, orientation, watermark, runningHeader, runningFooter, showPageNumbers) into YAML frontmatter so viewer rendering, .docx export, and PDF print stay in lockstep.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        presetId: {
                            type: 'string',
                            enum: DOCUMENT_DESIGN_PRESETS.map((p) => p.ID),
                            description: 'Canonical preset ID from get_design_options.'
                        },
                        pageSize: {
                            type: 'string',
                            enum: ['letter', 'a4'],
                            description: 'Optional paper size override.'
                        },
                        orientation: {
                            type: 'string',
                            enum: ['portrait', 'landscape'],
                            description: 'Optional page orientation override.'
                        },
                        watermark: {
                            type: 'string',
                            description: 'Optional diagonal watermark text (e.g., "DRAFT", "CONFIDENTIAL"); empty string clears it.'
                        },
                        runningHeader: {
                            type: 'string',
                            description: 'Optional running page header text; empty string clears it.'
                        },
                        runningFooter: {
                            type: 'string',
                            description: 'Optional running page footer text; empty string clears it.'
                        },
                        showPageNumbers: {
                            type: 'boolean',
                            description: 'Optional explicit boolean enabling/disabling page numbers in export.'
                        },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash of the document prior to edit.'
                        }
                    }
                }
            },
            {
                name: 'export_preflight',
                description:
                    'Runs a non-mutating fidelity preflight before .docx or PDF export, checking for broken/untrusted image URLs, unverified frozen :::mj-block snapshots, malformed directives, and wide tables that may clip in portrait orientation.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        strict: {
                            type: 'boolean',
                            description: 'When true, flags strictFailed=true if any error-severity issue is detected.'
                        },
                        orientation: {
                            type: 'string',
                            enum: ['portrait', 'landscape'],
                            description: 'Optional target page orientation (defaults to document frontmatter orientation).'
                        }
                    }
                }
            },
            {
                name: 'batch',
                description:
                    'Executes an ordered sequence of document tool operations (up to 50) against the document in a single atomic turn. Rolls back completely on the first failure unless keepGoing is true. Nested batch calls are rejected.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        operations: {
                            type: 'array',
                            description: 'Ordered list of { tool, args } document tool calls to apply sequentially.',
                            items: {
                                type: 'object',
                                properties: {
                                    tool: { type: 'string', description: 'Document tool name (cannot be "batch").' },
                                    args: { type: 'object', description: 'Arguments object for that tool.' }
                                },
                                required: ['tool']
                            }
                        },
                        keepGoing: {
                            type: 'boolean',
                            description: 'Optional (default false): continue running remaining operations when an individual step fails instead of rolling back.'
                        },
                        expectedRevisionHash: {
                            type: 'string',
                            description: 'Optional SHA-256 revision hash checked once before the first operation runs.'
                        }
                    },
                    required: ['operations']
                }
            },
            ...GetSharedCommentAndSuggestionToolDefinitions('document')
        ];
    }

    protected override async invokeSubclassTool(
        toolName: string,
        input: ArtifactToolArgs,
        artifactContent: string | Buffer,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const contentStr = typeof artifactContent === 'string' ? artifactContent : artifactContent.toString('utf-8');
        const result = await this.dispatchSubclassTool(toolName, contentStr, input, context);
        if (result.success && result.data && typeof result.data === 'object') {
            const updatedContent = (result.data as { updatedContent?: ArtifactJsonValue }).updatedContent;
            if (typeof updatedContent === 'string' && updatedContent !== contentStr) {
                const actorUserId = context?.actorUserId ?? context?.contextUser?.ID;
                const ownerUserId = context?.ownerUserId;
                const isEditor = Boolean(context?.isEditor);
                const lockCheck = DocumentLiveBlockEngine.Instance.ValidateDocumentEditAgainstLocks(
                    contentStr,
                    updatedContent,
                    actorUserId,
                    ownerUserId,
                    isEditor
                );
                if (!lockCheck.Allowed) {
                    return {
                        success: false,
                        data: null,
                        errorMessage:
                            lockCheck.ViolationReason ||
                            'Cannot modify a locked region (<!-- mj-lock: owner-only -->).'
                    };
                }
            }
        }
        return result;
    }

    private async dispatchSubclassTool(
        toolName: string,
        contentStr: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const safeInput: ArtifactToolArgs =
            input && typeof input === 'object' && !Array.isArray(input) ? input : {};

        switch (toolName) {
            case 'get_outline':
                return this.handleGetOutline(contentStr);
            case 'get_section':
                return this.handleGetSection(contentStr, safeInput);
            case 'get_blocks':
                return this.handleGetBlocks(contentStr, safeInput);
            case 'search_blocks':
                return this.handleSearchBlocks(contentStr, safeInput);
            case 'grep':
                return this.handleGrep(contentStr, safeInput);
            case 'get_lines':
                return this.handleGetLines(contentStr, safeInput);
            case 'insert_block_after':
                return this.handleInsertBlockAfter(contentStr, safeInput, context);
            case 'replace_block':
                return this.handleReplaceBlock(contentStr, safeInput, context);
            case 'delete_block':
                return this.handleDeleteBlock(contentStr, safeInput);
            case 'upsert_table':
                return this.handleUpsertTable(contentStr, safeInput, context);
            case 'insert_live_block':
                return this.handleInsertLiveBlock(contentStr, safeInput, context);
            case 'embed_artifact_block':
                return this.handleEmbedArtifactBlock(contentStr, safeInput, context);
            case 'move_block':
                return this.handleMoveBlock(contentStr, safeInput);
            case 'duplicate_block':
                return this.handleDuplicateBlock(contentStr, safeInput);
            case 'mutate_markdown_table':
                return this.handleMutateMarkdownTable(contentStr, safeInput, context);
            case 'upsert_frontmatter':
                return this.handleUpsertFrontmatter(contentStr, safeInput);
            case 'set_lock':
                return this.handleToggleLock(contentStr, safeInput, true, context);
            case 'release_lock':
                return this.handleToggleLock(contentStr, safeInput, false, context);
            case 'get_design_options':
                return this.handleGetDesignOptions(contentStr);
            case 'set_design_preset':
                return this.handleSetDesignPreset(contentStr, safeInput);
            case 'export_preflight':
                return this.handleExportPreflight(contentStr, safeInput);
            case 'batch':
                return this.handleBatch(contentStr, safeInput, context);
            case 'list_comments':
            case 'add_comment':
            case 'reply_comment':
            case 'resolve_comment':
                return ExecuteArtifactCommentTool({
                    toolName,
                    input: safeInput,
                    context,
                    domain: 'document'
                });
            case 'list_suggestions':
                return ExecuteListSuggestionsTool({
                    domain: 'document',
                    artifactContent: contentStr,
                    input: safeInput,
                    context
                });
            case 'propose_suggestion':
                return this.handleProposeSuggestion(contentStr, safeInput, context);
            case 'review_suggestion':
                return this.handleReviewSuggestion(contentStr, safeInput, context);
            default:
                return { success: false, data: null, errorMessage: `Unknown tool: "${toolName}"` };
        }
    }

    /**
     * Computes a deterministic SHA-256 revision hash for optimistic concurrency checking.
     */
    public ComputeRevisionHash(content: string): string {
        return createHash('sha256').update(content ?? '', 'utf8').digest('hex');
    }

    /**
     * Parses a Markdown document into logical blocks (`heading`, `paragraph`, `table`, `code`,
     * `callout`, `list`, `mj-block`) with deterministic IDs.
     */
    public ParseLogicalBlocks(markdown: string): ParsedMarkdownLogicalBlock[] {
        const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(markdown ?? '');
        const blocks: ParsedMarkdownLogicalBlock[] = [];
        let autoCounter = 1;

        for (const seg of segments) {
            if (seg.Type === 'mj-block' && seg.BlockSpec) {
                blocks.push({
                    blockId: seg.BlockSpec.BlockID || `blk-${autoCounter++}`,
                    kind: 'mj-block',
                    startLine: seg.StartLine,
                    endLine: seg.EndLine,
                    rawMarkdown: seg.RawText,
                    mjBlockSpec: seg.BlockSpec
                });
                continue;
            }

            // Parse prose segment into paragraphs, headings, code fences, tables, lists, callouts
            const lines = seg.RawText.split(/\r?\n/);
            let i = 0;
            let pendingBlockId: string | null = null;

            while (i < lines.length) {
                const line = lines[i];
                const trimmed = line.trim();

                if (!trimmed) {
                    i++;
                    continue;
                }

                // Check for explicit block ID comment: <!-- mj-block-id: blk-xyz -->
                const commentMatch = /^<!--\s*mj-block-id:\s*([A-Za-z0-9_-]+)\s*-->$/.exec(trimmed);
                if (commentMatch) {
                    pendingBlockId = commentMatch[1];
                    i++;
                    continue;
                }

                const blockStartOffset = i;
                const assignId = (): { blockId: string; hasExplicitId: boolean } => {
                    if (pendingBlockId) {
                        const id = pendingBlockId;
                        pendingBlockId = null;
                        return { blockId: id, hasExplicitId: true };
                    }
                    return { blockId: `blk-${autoCounter++}`, hasExplicitId: false };
                };

                // 1. Heading (# .. ######)
                const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
                if (headingMatch) {
                    const lineNum = seg.StartLine + i;
                    const assigned = assignId();
                    blocks.push({
                        blockId: assigned.blockId,
                        hasExplicitId: assigned.hasExplicitId,
                        kind: 'heading',
                        headingLevel: headingMatch[1].length,
                        headingText: headingMatch[2].trim(),
                        startLine: lineNum,
                        endLine: lineNum,
                        rawMarkdown: line
                    });
                    i++;
                    continue;
                }

                // 2. Code fence (``` or ~~~)
                if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
                    const fence = trimmed.slice(0, 3);
                    const codeLines: string[] = [line];
                    i++;
                    while (i < lines.length && !lines[i].trim().startsWith(fence)) {
                        codeLines.push(lines[i]);
                        i++;
                    }
                    if (i < lines.length) {
                        codeLines.push(lines[i]);
                        i++;
                    }
                    const assigned = assignId();
                    blocks.push({
                        blockId: assigned.blockId,
                        hasExplicitId: assigned.hasExplicitId,
                        kind: 'code',
                        startLine: seg.StartLine + blockStartOffset,
                        endLine: seg.StartLine + i - 1,
                        rawMarkdown: codeLines.join('\n')
                    });
                    continue;
                }

                // 3. Table (starts with |)
                if (trimmed.startsWith('|')) {
                    const tableLines: string[] = [];
                    while (i < lines.length && lines[i].trim().startsWith('|')) {
                        tableLines.push(lines[i]);
                        i++;
                    }
                    const assigned = assignId();
                    blocks.push({
                        blockId: assigned.blockId,
                        hasExplicitId: assigned.hasExplicitId,
                        kind: 'table',
                        startLine: seg.StartLine + blockStartOffset,
                        endLine: seg.StartLine + i - 1,
                        rawMarkdown: tableLines.join('\n')
                    });
                    continue;
                }

                // 4. Callout / blockquote (starts with >)
                if (trimmed.startsWith('>')) {
                    const quoteLines: string[] = [];
                    while (i < lines.length && lines[i].trim().startsWith('>')) {
                        quoteLines.push(lines[i]);
                        i++;
                    }
                    const assigned = assignId();
                    blocks.push({
                        blockId: assigned.blockId,
                        hasExplicitId: assigned.hasExplicitId,
                        kind: 'callout',
                        startLine: seg.StartLine + blockStartOffset,
                        endLine: seg.StartLine + i - 1,
                        rawMarkdown: quoteLines.join('\n')
                    });
                    continue;
                }

                // 5. Bullet / numbered / task list
                if (/^([-*+]|\d+\.)\s+/.test(trimmed)) {
                    const listLines: string[] = [];
                    while (
                        i < lines.length &&
                        lines[i].trim().length > 0 &&
                        (/^([-*+]|\d+\.)\s+/.test(lines[i].trim()) || /^\s{2,}/.test(lines[i]))
                    ) {
                        listLines.push(lines[i]);
                        i++;
                    }
                    const assigned = assignId();
                    blocks.push({
                        blockId: assigned.blockId,
                        hasExplicitId: assigned.hasExplicitId,
                        kind: 'list',
                        startLine: seg.StartLine + blockStartOffset,
                        endLine: seg.StartLine + i - 1,
                        rawMarkdown: listLines.join('\n')
                    });
                    continue;
                }

                // 6. Standard paragraph
                const paraLines: string[] = [];
                while (
                    i < lines.length &&
                    lines[i].trim().length > 0 &&
                    !/^(#{1,6}\s+|```|~~~|\||>|([-*+]|\d+\.)\s+|<!--\s*mj-(?:block-id|suggestion):)/.test(lines[i].trim())
                ) {
                    paraLines.push(lines[i]);
                    i++;
                }
                const assigned = assignId();
                blocks.push({
                    blockId: assigned.blockId,
                    hasExplicitId: assigned.hasExplicitId,
                    kind: 'paragraph',
                    startLine: seg.StartLine + blockStartOffset,
                    endLine: seg.StartLine + i - 1,
                    rawMarkdown: paraLines.join('\n')
                });
            }
        }

        return blocks;
    }

    private buildOutlineData(content: string): {
        revisionHash: string;
        totalBlocks: number;
        outline: DocumentOutlineNode[];
        parsedBlocks: ParsedMarkdownLogicalBlock[];
    } {
        const blocks = this.ParseLogicalBlocks(content);
        const headings = blocks.filter((b) => b.kind === 'heading');
        const outline: DocumentOutlineNode[] = [];

        for (let idx = 0; idx < headings.length; idx++) {
            const h = headings[idx];
            const nextH = headings.slice(idx + 1).find((candidate) => (candidate.headingLevel ?? 6) <= (h.headingLevel ?? 1));
            const sectionEndLine = nextH ? nextH.startLine - 1 : blocks[blocks.length - 1]?.endLine ?? h.endLine;

            const sectionBlocks = blocks.filter(
                (b) => b.startLine >= h.startLine && b.endLine <= sectionEndLine
            );
            const words = sectionBlocks
                .map((b) => b.rawMarkdown)
                .join(' ')
                .trim()
                .split(/\s+/)
                .filter(Boolean).length;

            const embeddedBlocks = sectionBlocks
                .filter((b) => b.kind === 'mj-block' && b.mjBlockSpec)
                .map((b) => ({
                    blockId: b.mjBlockSpec!.BlockID,
                    kind: b.mjBlockSpec!.Kind,
                    mode: b.mjBlockSpec!.Mode,
                    title: b.mjBlockSpec!.Title
                }));

            outline.push({
                blockId: h.blockId,
                level: h.headingLevel ?? 1,
                title: h.headingText ?? '',
                startLine: h.startLine,
                endLine: sectionEndLine,
                wordCount: words,
                embeddedBlocks
            });
        }

        return {
            revisionHash: this.ComputeRevisionHash(content),
            totalBlocks: blocks.length,
            outline,
            parsedBlocks: blocks
        };
    }

    /**
     * Returns an error result enriched with the current document outline and compact block list
     * whenever a document tool fails due to a missing or unknown block/section ID, sparing the
     * caller an extra `get_outline` / `get_blocks` round trip.
     */
    private buildMissingBlockWithOutlineResult(
        content: string,
        message: string,
        missingBlockId?: string
    ): ArtifactToolResult {
        const { revisionHash, totalBlocks, outline, parsedBlocks } = this.buildOutlineData(content);
        const blocks = parsedBlocks.map((b) => ({
            blockId: b.blockId,
            kind: b.kind,
            ...(b.headingText ? { headingText: b.headingText } : {}),
            startLine: b.startLine,
            endLine: b.endLine,
            preview: b.rawMarkdown.replace(/\s+/g, ' ').slice(0, 80)
        }));
        return {
            success: false,
            data: {
                ...(missingBlockId ? { missingBlockId } : {}),
                revisionHash,
                totalBlocks,
                outline,
                blocks
            },
            errorMessage: `${message} Current document outline and block IDs are included in data.outline and data.blocks.`
        };
    }

    private handleGetOutline(content: string): ArtifactToolResult {
        const { revisionHash, totalBlocks, outline } = this.buildOutlineData(content);
        return {
            success: true,
            data: {
                revisionHash,
                totalBlocks,
                outline
            }
        };
    }

    private handleGetSection(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const blocks = this.ParseLogicalBlocks(content);
        const targetBlockId = typeof input.blockId === 'string' ? input.blockId.trim() : '';
        const headingQuery = typeof input.heading === 'string' ? input.heading.trim().toLowerCase() : '';

        const headingIdx = blocks.findIndex(
            (b) =>
                b.kind === 'heading' &&
                ((targetBlockId && b.blockId === targetBlockId) ||
                    (headingQuery && (b.headingText ?? '').toLowerCase().includes(headingQuery)))
        );

        if (headingIdx < 0) {
            return this.buildMissingBlockWithOutlineResult(
                content,
                `Section heading '${targetBlockId || headingQuery}' not found.`,
                targetBlockId || undefined
            );
        }

        const startHeading = blocks[headingIdx];
        const startLevel = startHeading.headingLevel ?? 1;
        const sectionBlocks: ParsedMarkdownLogicalBlock[] = [startHeading];

        for (let i = headingIdx + 1; i < blocks.length; i++) {
            const b = blocks[i];
            if (b.kind === 'heading' && (b.headingLevel ?? 6) <= startLevel) {
                break;
            }
            sectionBlocks.push(b);
        }

        return {
            success: true,
            data: {
                headingBlockId: startHeading.blockId,
                title: startHeading.headingText,
                level: startLevel,
                markdown: sectionBlocks.map((b) => b.rawMarkdown).join('\n\n'),
                blocks: sectionBlocks
            }
        };
    }

    private handleGetBlocks(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const kindFilter = typeof input.kind === 'string' ? input.kind.trim().toLowerCase() : '';
        const allBlocks = this.ParseLogicalBlocks(content);
        const filtered = kindFilter ? allBlocks.filter((b) => b.kind.toLowerCase() === kindFilter) : allBlocks;
        return {
            success: true,
            data: {
                revisionHash: this.ComputeRevisionHash(content),
                blocks: filtered
            }
        };
    }

    private handleSearchBlocks(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        EnsureNodeVmSafeRegexExecutorRegistered();
        const query = String(input.query ?? '').trim();
        if (!query) {
            return { success: false, data: null, errorMessage: 'search_blocks requires a non-empty query.' };
        }
        const explicitRegex = input.use_regex === true || input.useRegex === true;
        const blocks = this.ParseLogicalBlocks(content);

        if (!explicitRegex) {
            const needle = query.toLowerCase();
            const literalMatches = blocks.filter((b) => b.rawMarkdown.toLowerCase().includes(needle));
            return {
                success: true,
                data: {
                    revisionHash: this.ComputeRevisionHash(content),
                    matchCount: literalMatches.length,
                    matches: literalMatches,
                    partial: false,
                    timedOut: false,
                    unsearchableCount: 0,
                    unsearchableBlocks: [],
                    warnings: []
                }
            };
        }

        if (query.length > 256) {
            return {
                success: false,
                data: null,
                errorMessage: 'Unsafe or overly complex regular expression rejected'
            };
        }

        try {
            new RegExp(query, 'i');
        } catch (err) {
            return {
                success: false,
                data: null,
                errorMessage: `Invalid regular expression: ${err instanceof Error ? err.message : String(err)}`
            };
        }

        const activeRegex = CompileSafeUserRegex(query, 'i');
        if (!activeRegex || !IsSafeUserRegex(query, 'i')) {
            return {
                success: false,
                data: null,
                errorMessage: 'Unsafe or overly complex regular expression rejected'
            };
        }

        const matches: ParsedMarkdownLogicalBlock[] = [];
        const unsearchableBlocks: UnsearchableDocumentBlock[] = [];
        let tooLongCount = 0;
        let timeoutCount = 0;
        let budgetExpired = false;
        const budgetMs = this.RegexBudgetMs;
        const regexDeadline = performance.now() + budgetMs;

        const recordUnsearchableBlock = (
            block: ParsedMarkdownLogicalBlock,
            reason: UnsearchableDocumentBlock['reason']
        ): void => {
            if (reason === 'exceeds_64kb_regex_limit') {
                tooLongCount++;
            } else {
                timeoutCount++;
            }
            if (unsearchableBlocks.length < MAX_REPORTED_UNSEARCHABLE_BLOCKS) {
                unsearchableBlocks.push({
                    blockId: block.blockId,
                    startLine: block.startLine,
                    endLine: block.endLine,
                    reason
                });
            }
        };

        let pendingBlocks: ParsedMarkdownLogicalBlock[] = [];
        let pendingTexts: string[] = [];
        let pendingChars = 0;

        const flushBlockBatch = (): void => {
            if (pendingBlocks.length === 0) return;
            if (budgetExpired) {
                for (const b of pendingBlocks) {
                    recordUnsearchableBlock(b, 'regex_timeout');
                }
                pendingBlocks = [];
                pendingTexts = [];
                pendingChars = 0;
                return;
            }

            const recRes = ExecuteSafeRegexBatchWithRecovery(
                activeRegex,
                pendingTexts,
                regexDeadline,
                BATCH_REGEX_MAX_MS,
                MAX_REGEX_INPUT_BYTES
            );
            if (recRes.BudgetExpired) {
                budgetExpired = true;
            }
            for (let k = 0; k < pendingBlocks.length; k++) {
                if (recRes.Matches[k]) {
                    matches.push(pendingBlocks[k]);
                } else if (recRes.TimedOut[k] || recRes.BudgetSkipped[k]) {
                    recordUnsearchableBlock(pendingBlocks[k], 'regex_timeout');
                } else if (recRes.InputTooLong[k]) {
                    recordUnsearchableBlock(pendingBlocks[k], 'exceeds_64kb_regex_limit');
                }
            }
            pendingBlocks = [];
            pendingTexts = [];
            pendingChars = 0;
        };

        for (const block of blocks) {
            if (exceedsRegexInputBytes(block.rawMarkdown)) {
                flushBlockBatch();
                recordUnsearchableBlock(block, 'exceeds_64kb_regex_limit');
                continue;
            }
            if (budgetExpired) {
                recordUnsearchableBlock(block, 'regex_timeout');
                continue;
            }
            pendingBlocks.push(block);
            pendingTexts.push(block.rawMarkdown);
            pendingChars += block.rawMarkdown.length;
            if (pendingBlocks.length >= MAX_BATCH_ITEMS || pendingChars >= MAX_BATCH_CHARS) {
                flushBlockBatch();
            }
        }
        flushBlockBatch();

        const unsearchableCount = tooLongCount + timeoutCount;
        const warnings: string[] = [];
        if (tooLongCount > 0) {
            warnings.push(
                `${tooLongCount} block(s) exceeded the 64 KB regex limit and were not searched. Retry with use_regex: false for plain-text search across arbitrarily large blocks.`
            );
        }
        if (timeoutCount > 0) {
            warnings.push(
                `${timeoutCount} block(s) were skipped because regex evaluation reached the ${budgetMs}ms tool time budget. Simplify the pattern or retry with use_regex: false for plain-text search.`
            );
        }
        if (unsearchableCount > unsearchableBlocks.length) {
            warnings.push(
                `Showing first ${unsearchableBlocks.length} of ${unsearchableCount} unsearchable block(s) in unsearchableBlocks.`
            );
        }

        return {
            success: true,
            data: {
                revisionHash: this.ComputeRevisionHash(content),
                matchCount: matches.length,
                matches,
                partial: unsearchableCount > 0,
                timedOut: timeoutCount > 0,
                unsearchableCount,
                unsearchableBlocks,
                warnings
            }
        };
    }

    private handleGrep(content: string, input: Parameters<BaseArtifactToolLibrary['InvokeTool']>[1]): Promise<ArtifactToolResult> {
        return ExecuteStructuredLineGrep(content, input, this.RegexBudgetMs);
    }

    private handleGetLines(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const start = Number(input.start ?? 0);
        const count = Number(input.count ?? 20);
        const lines = content.split('\n');
        const sliced = lines.slice(start, start + count);
        return {
            success: true,
            data: sliced.map((text, idx) => ({ lineNumber: start + idx, text }))
        };
    }

    private checkRevision(content: string, expectedRevisionHash?: ArtifactJsonValue): string | null {
        if (typeof expectedRevisionHash !== 'string' || !expectedRevisionHash.trim()) {
            return null;
        }
        const current = this.ComputeRevisionHash(content);
        if (current !== expectedRevisionHash.trim()) {
            return `Revision conflict: expected revisionHash '${expectedRevisionHash.trim()}', but current document revisionHash is '${current}'. Reload blocks and retry.`;
        }
        return null;
    }

    private serializeLogicalBlocks(blocks: ParsedMarkdownLogicalBlock[]): string {
        return blocks
            .map((b) => {
                let body = b.rawMarkdown;
                if (
                    b.kind !== 'mj-block' &&
                    b.hasExplicitId &&
                    !/^\s*<!--\s*mj-block-id:/i.test(body)
                ) {
                    body = `<!-- mj-block-id: ${b.blockId} -->\n${body}`;
                }
                return body;
            })
            .join('\n\n');
    }

    private async normalizeArtifactBlocksInMarkdown(
        markdown: string,
        context?: ArtifactToolExecutionContext
    ): Promise<{ ok: true; markdown: string; errorMessage?: never } | { ok: false; markdown?: never; errorMessage: string }> {
        const parsedSegs = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(markdown);
        let updated = markdown;
        for (const seg of parsedSegs) {
            if (seg.Type !== 'mj-block' || !seg.BlockSpec || seg.BlockSpec.Kind !== 'Artifact') {
                continue;
            }
            const rawArtifactId = String(seg.BlockSpec.ArtifactID ?? '').trim();
            if (!rawArtifactId) {
                return { ok: false, errorMessage: 'Embedded Artifact block requires a valid ArtifactID.' };
            }
            const resolved = ResolveEmbeddedArtifactId(rawArtifactId, context);
            if (!resolved.ok) {
                return { ok: false, errorMessage: resolved.errorMessage };
            }
            const rawVersionId = typeof seg.BlockSpec.VersionID === 'string' ? seg.BlockSpec.VersionID.trim() : '';
            let resolvedVersionId = seg.BlockSpec.VersionID;
            if (rawVersionId) {
                const verResult = ResolveEmbeddedVersionId(rawVersionId, context);
                if (!verResult.ok) {
                    return { ok: false, errorMessage: verResult.errorMessage };
                }
                resolvedVersionId = verResult.versionId;
            }
            const accessCheck = await ValidateEmbeddedArtifactAccess({
                targetArtifactId: resolved.artifactId,
                targetVersionId: resolvedVersionId,
                context
            });
            if (!accessCheck.Ok) {
                return { ok: false, errorMessage: accessCheck.ErrorMessage };
            }
            if (resolved.artifactId !== seg.BlockSpec.ArtifactID || resolvedVersionId !== seg.BlockSpec.VersionID) {
                const normalizedDirective = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
                    ...seg.BlockSpec,
                    ArtifactID: resolved.artifactId,
                    VersionID: resolvedVersionId
                });
                updated = updated.replace(seg.RawText, () => normalizedDirective);
            }
        }
        return { ok: true, markdown: updated };
    }

    private async handleInsertBlockAfter(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }

        const rawNewMarkdown = String(input.markdown ?? '').trim();
        if (!rawNewMarkdown) {
            return { success: false, data: null, errorMessage: 'insert_block_after requires non-empty markdown.' };
        }
        const normalized = await this.normalizeArtifactBlocksInMarkdown(rawNewMarkdown, context);
        if (!normalized.ok) {
            return { success: false, data: null, errorMessage: normalized.errorMessage };
        }
        const newMarkdown = normalized.markdown;

        const blocks = this.ParseLogicalBlocks(content);
        const existingIds = new Set(blocks.map((b) => b.blockId));

        const isMjBlockDirective = newMarkdown.startsWith(':::mj-block');
        const leadingCommentMatch = /^<!--\s*mj-block-id:\s*([A-Za-z0-9_-]+)\s*-->\s*\r?\n([\s\S]*)$/.exec(newMarkdown);
        const explicitId =
            typeof input.newBlockId === 'string' && input.newBlockId.trim()
                ? input.newBlockId.trim()
                : leadingCommentMatch?.[1] ?? null;

        let mintedBlockId: string;
        let cleanBody = leadingCommentMatch ? leadingCommentMatch[2].trim() : newMarkdown;
        if (isMjBlockDirective) {
            const parsedSegs = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(newMarkdown);
            mintedBlockId = parsedSegs[0]?.BlockSpec?.BlockID ?? explicitId ?? `mj-${randomUUID().slice(0, 8)}`;
        } else if (explicitId && !existingIds.has(explicitId)) {
            mintedBlockId = explicitId;
        } else {
            let candidate = `blk-${randomUUID().slice(0, 8)}`;
            while (existingIds.has(candidate)) {
                candidate = `blk-${randomUUID().slice(0, 8)}`;
            }
            mintedBlockId = candidate;
        }

        const stampedMarkdown = isMjBlockDirective
            ? cleanBody
            : `<!-- mj-block-id: ${mintedBlockId} -->\n${cleanBody}`;

        const afterBlockId = typeof input.afterBlockId === 'string' ? input.afterBlockId.trim() : '';

        let updatedContent: string;
        if (!afterBlockId) {
            updatedContent = content.trim() ? `${content.trimEnd()}\n\n${stampedMarkdown}` : stampedMarkdown;
        } else if (afterBlockId.toUpperCase() === 'START') {
            updatedContent = content.trim() ? `${stampedMarkdown}\n\n${content.trimStart()}` : stampedMarkdown;
        } else {
            const idx = blocks.findIndex((b) => b.blockId === afterBlockId);
            if (idx < 0) {
                return this.buildMissingBlockWithOutlineResult(
                    content,
                    `Target afterBlockId '${afterBlockId}' was not found.`,
                    afterBlockId
                );
            }
            const newBlockEntry: ParsedMarkdownLogicalBlock = {
                blockId: mintedBlockId,
                hasExplicitId: !isMjBlockDirective,
                kind: isMjBlockDirective ? 'mj-block' : 'paragraph',
                startLine: 0,
                endLine: 0,
                rawMarkdown: cleanBody
            };
            blocks.splice(idx + 1, 0, newBlockEntry);
            updatedContent = this.serializeLogicalBlocks(blocks);
        }

        return {
            success: true,
            data: {
                blockId: mintedBlockId,
                updatedContent,
                revisionHash: this.ComputeRevisionHash(updatedContent)
            }
        };
    }

    private async handleReplaceBlock(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }

        const blockId = String(input.blockId ?? '').trim();
        const rawInputMarkdown = String(input.markdown ?? '').trim();
        if (!blockId) {
            return this.buildMissingBlockWithOutlineResult(content, 'replace_block requires blockId.');
        }
        const normalized = await this.normalizeArtifactBlocksInMarkdown(rawInputMarkdown, context);
        if (!normalized.ok) {
            return { success: false, data: null, errorMessage: normalized.errorMessage };
        }
        const rawReplacement = normalized.markdown;

        const blocks = this.ParseLogicalBlocks(content);
        const idx = blocks.findIndex((b) => b.blockId === blockId);
        if (idx < 0) {
            return this.buildMissingBlockWithOutlineResult(content, `Block '${blockId}' was not found.`, blockId);
        }

        const leadingComment = /^<!--\s*mj-block-id:\s*([A-Za-z0-9_-]+)\s*-->\s*\r?\n([\s\S]*)$/.exec(rawReplacement);
        const cleanedReplacement = leadingComment ? leadingComment[2].trim() : rawReplacement;
        const isMjBlock = cleanedReplacement.startsWith(':::mj-block');
        const preserveExplicitId = !isMjBlock && Boolean(blocks[idx].hasExplicitId || leadingComment);

        blocks[idx] = {
            ...blocks[idx],
            kind: isMjBlock ? 'mj-block' : blocks[idx].kind,
            hasExplicitId: preserveExplicitId,
            rawMarkdown: cleanedReplacement
        };
        const updatedContent = this.serializeLogicalBlocks(blocks);
        return {
            success: true,
            data: {
                blockId,
                updatedContent,
                revisionHash: this.ComputeRevisionHash(updatedContent)
            }
        };
    }

    private handleDeleteBlock(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }

        const blockId = String(input.blockId ?? '').trim();
        if (!blockId) {
            return this.buildMissingBlockWithOutlineResult(content, 'delete_block requires blockId.');
        }
        const blocks = this.ParseLogicalBlocks(content);
        const idx = blocks.findIndex((b) => b.blockId === blockId);
        if (idx < 0) {
            return this.buildMissingBlockWithOutlineResult(content, `Block '${blockId}' was not found.`, blockId);
        }

        blocks.splice(idx, 1);
        const updatedContent = this.serializeLogicalBlocks(blocks);
        return {
            success: true,
            data: {
                deletedBlockId: blockId,
                updatedContent,
                revisionHash: this.ComputeRevisionHash(updatedContent)
            }
        };
    }

    private async handleUpsertTable(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const headers = Array.isArray(input.headers) ? input.headers.map((h) => String(h ?? '')) : [];
        const rows = Array.isArray(input.rows)
            ? input.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : []))
            : [];
        const alignments = Array.isArray(input.alignments)
            ? input.alignments.map((a) => (typeof a === 'string' ? a.trim().toLowerCase() : ''))
            : [];

        if (headers.length === 0) {
            return { success: false, data: null, errorMessage: 'upsert_table requires at least one column header.' };
        }

        const escapeTableCell = (cellText: string): string =>
            cellText
                .replace(/\\/g, '\\\\')
                .replace(/\|/g, '\\|')
                .replace(/\r?\n/g, ' ');

        const dividerFor = (colIdx: number): string => {
            const align = alignments[colIdx];
            if (align === 'center') return ':---:';
            if (align === 'right') return '---:';
            if (align === 'left') return ':---';
            return '---';
        };

        const escapedHeaders = headers.map((h) => escapeTableCell(h));
        const headerLine = `| ${escapedHeaders.join(' | ')} |`;
        const dividerLine = `| ${headers.map((_, colIdx) => dividerFor(colIdx)).join(' | ')} |`;
        const rowLines = rows.map((row) => {
            const padded = headers.map((_, colIdx) => escapeTableCell(row[colIdx] ?? ''));
            return `| ${padded.join(' | ')} |`;
        });
        const tableMarkdown = [headerLine, dividerLine, ...rowLines].join('\n');

        if (typeof input.blockId === 'string' && input.blockId.trim()) {
            return this.handleReplaceBlock(
                content,
                {
                    blockId: input.blockId,
                    markdown: tableMarkdown,
                    expectedRevisionHash: input.expectedRevisionHash
                },
                context
            );
        }
        return this.handleInsertBlockAfter(
            content,
            {
                afterBlockId: input.afterBlockId,
                markdown: tableMarkdown,
                expectedRevisionHash: input.expectedRevisionHash
            },
            context
        );
    }

    private async handleInsertLiveBlock(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const kind = String(input.kind ?? '') as DocumentBlockKind;
        const blockId =
            typeof input.blockId === 'string' && input.blockId.trim()
                ? input.blockId.trim()
                : `mj-block-${Date.now()}`;
        const explicitFields = Array.isArray(input.fields) ? input.fields.map(String) : undefined;
        const categoryField =
            typeof input.categoryField === 'string' && input.categoryField.trim()
                ? input.categoryField.trim()
                : undefined;
        const valueFields = Array.isArray(input.valueFields)
            ? input.valueFields.map((v) => String(v ?? '').trim()).filter(Boolean)
            : undefined;
        const mergedFields =
            explicitFields && explicitFields.length > 0
                ? explicitFields
                : categoryField || (valueFields && valueFields.length > 0)
                  ? Array.from(new Set([...(categoryField ? [categoryField] : []), ...(valueFields ?? [])]))
                  : undefined;

        const parameters: ArtifactToolArgs | undefined =
            input.parameters && typeof input.parameters === 'object' && !Array.isArray(input.parameters)
                ? (input.parameters as ArtifactToolArgs)
                : undefined;

        const spec: ExtendedDocumentBlockSpec = {
            BlockID: blockId,
            Kind: kind,
            Mode: 'Live',
            Title: typeof input.title === 'string' ? input.title : undefined,
            EntityName: typeof input.entityName === 'string' ? input.entityName : undefined,
            ViewID: typeof input.viewId === 'string' ? input.viewId : undefined,
            ViewName: typeof input.viewName === 'string' && input.viewName.trim() ? input.viewName.trim() : undefined,
            ExtraFilter: typeof input.extraFilter === 'string' ? input.extraFilter : undefined,
            Fields: mergedFields,
            MaxRows:
                typeof input.maxRows === 'number' && Number.isFinite(input.maxRows) && input.maxRows > 0
                    ? Math.floor(input.maxRows)
                    : undefined,
            DisplayMode: toDisplayMode(input.displayMode),
            ChartType: toChartType(input.chartType),
            CategoryField: categoryField,
            ValueFields: valueFields && valueFields.length > 0 ? valueFields : undefined,
            QueryID: typeof input.queryId === 'string' ? input.queryId : undefined,
            QueryName: typeof input.queryName === 'string' ? input.queryName : undefined,
            Parameters: parameters,
            DashboardID: typeof input.dashboardId === 'string' ? input.dashboardId : undefined,
            ComponentID: typeof input.componentId === 'string' ? input.componentId : undefined
        };

        const directive = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(spec);
        const insertResult = await this.handleInsertBlockAfter(
            content,
            {
                afterBlockId: input.afterBlockId,
                markdown: directive,
                expectedRevisionHash: input.expectedRevisionHash
            },
            context
        );
        if (!insertResult.success || !context?.contextUser || !context?.provider) {
            return insertResult;
        }
        try {
            const execRes = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
                spec,
                context.contextUser,
                context.provider
            );
            if (execRes.AccessDenied || !execRes.Success) {
                return {
                    success: false,
                    data: null,
                    errorMessage:
                        execRes.ErrorMessage ||
                        `Access denied or execution failed for live block '${spec.BlockID}'.`
                };
            }
            const dataObj: ArtifactToolArgs =
                insertResult.data && typeof insertResult.data === 'object' && !Array.isArray(insertResult.data)
                    ? (insertResult.data as ArtifactToolArgs)
                    : {};
            return {
                ...insertResult,
                data: {
                    ...dataObj,
                    liveValidation: {
                        blockId: spec.BlockID,
                        valid: true,
                        rowCount: execRes.Rows.length,
                        columns: execRes.Columns.map((c) => c.DisplayName || c.Name),
                        validationError: execRes.ErrorMessage ?? null
                    }
                }
            };
        } catch (err) {
            return {
                success: false,
                data: null,
                errorMessage: err instanceof Error ? err.message : String(err)
            };
        }
    }

    private async handleEmbedArtifactBlock(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const rawArtifactId = String(input.artifactId ?? '').trim();
        if (!rawArtifactId) {
            return { success: false, data: null, errorMessage: 'embed_artifact_block requires artifactId.' };
        }
        const resolved = ResolveEmbeddedArtifactId(rawArtifactId, context);
        if (!resolved.ok) {
            return { success: false, data: null, errorMessage: resolved.errorMessage };
        }
        const artifactId = resolved.artifactId;
        let resolvedVersionId: string | null = null;
        if (typeof input.versionId === 'string' && input.versionId.trim()) {
            const verResult = ResolveEmbeddedVersionId(input.versionId, context);
            if (!verResult.ok) {
                return { success: false, data: null, errorMessage: verResult.errorMessage };
            }
            resolvedVersionId = verResult.versionId;
        }
        const access = await ValidateEmbeddedArtifactAccess({
            targetArtifactId: artifactId,
            targetVersionId: resolvedVersionId,
            context
        });
        if (!access.Ok) {
            return { success: false, data: null, errorMessage: access.ErrorMessage || `Cannot embed artifact '${artifactId}'.` };
        }
        const replaceBlockId =
            typeof input.replaceBlockId === 'string' && input.replaceBlockId.trim()
                ? input.replaceBlockId.trim()
                : undefined;
        const blockId =
            typeof input.blockId === 'string' && input.blockId.trim()
                ? input.blockId.trim()
                : replaceBlockId ?? `mj-artifact-${Date.now()}`;
        const embedMode: ArtifactEmbedMode = input.embedMode === 'Link' ? 'Link' : 'Inline';
        const rawSheetId = typeof input.sheetId === 'string' && input.sheetId.trim() ? input.sheetId.trim() : undefined;
        const rawSheetName = typeof input.sheetName === 'string' && input.sheetName.trim() ? input.sheetName.trim() : undefined;

        const spec: DocumentBlockSpec = {
            BlockID: blockId,
            Kind: 'Artifact',
            Mode: 'Live',
            Title: typeof input.title === 'string' ? input.title : undefined,
            ArtifactID: artifactId,
            ArtifactType:
                typeof input.artifactType === 'string'
                    ? input.artifactType
                    : access.ArtifactTypeName ?? 'Whiteboard',
            EmbedMode: embedMode,
            VersionID: resolvedVersionId,
            SheetID: rawSheetId ?? rawSheetName,
            SheetRange: typeof input.range === 'string' && input.range.trim() ? input.range.trim() : undefined,
            SheetChartID: typeof input.chartId === 'string' && input.chartId.trim() ? input.chartId.trim() : undefined,
            DisplayMode: toDisplayMode(input.displayMode)
        };

        const directive = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(spec);
        if (replaceBlockId) {
            return this.handleReplaceBlock(
                content,
                {
                    blockId: replaceBlockId,
                    markdown: directive,
                    expectedRevisionHash: input.expectedRevisionHash
                },
                context
            );
        }
        return this.handleInsertBlockAfter(
            content,
            {
                afterBlockId: input.afterBlockId,
                markdown: directive,
                expectedRevisionHash: input.expectedRevisionHash
            },
            context
        );
    }

    private handleMoveBlock(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }

        const blockId = String(input.blockId ?? '').trim();
        if (!blockId) {
            return this.buildMissingBlockWithOutlineResult(content, 'move_block requires blockId.');
        }
        const afterBlockId = typeof input.afterBlockId === 'string' ? input.afterBlockId.trim() : '';
        if (afterBlockId && afterBlockId === blockId) {
            return { success: false, data: null, errorMessage: 'move_block cannot move a block relative to itself.' };
        }

        const blocks = this.ParseLogicalBlocks(content);
        const srcIdx = blocks.findIndex((b) => b.blockId === blockId);
        if (srcIdx < 0) {
            return this.buildMissingBlockWithOutlineResult(content, `Block '${blockId}' was not found.`, blockId);
        }

        let insertMode: 'start' | 'end' | 'after' = 'end';
        if (afterBlockId.toUpperCase() === 'START') {
            insertMode = 'start';
        } else if (afterBlockId) {
            if (!blocks.some((b) => b.blockId === afterBlockId)) {
                return this.buildMissingBlockWithOutlineResult(
                    content,
                    `Target afterBlockId '${afterBlockId}' was not found.`,
                    afterBlockId
                );
            }
            insertMode = 'after';
        }

        const [movedBlock] = blocks.splice(srcIdx, 1);
        if (insertMode === 'start') {
            blocks.unshift(movedBlock);
        } else if (insertMode === 'end') {
            blocks.push(movedBlock);
        } else {
            const targetIdx = blocks.findIndex((b) => b.blockId === afterBlockId);
            blocks.splice(targetIdx + 1, 0, movedBlock);
        }

        const updatedContent = this.serializeLogicalBlocks(blocks);
        return {
            success: true,
            data: {
                blockId,
                movedAfterBlockId: afterBlockId || 'END',
                updatedContent,
                revisionHash: this.ComputeRevisionHash(updatedContent)
            }
        };
    }

    private handleDuplicateBlock(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }

        const sourceBlockId = String(input.blockId ?? '').trim();
        if (!sourceBlockId) {
            return this.buildMissingBlockWithOutlineResult(content, 'duplicate_block requires blockId.');
        }

        const blocks = this.ParseLogicalBlocks(content);
        const srcIdx = blocks.findIndex((b) => b.blockId === sourceBlockId);
        if (srcIdx < 0) {
            return this.buildMissingBlockWithOutlineResult(content, `Block '${sourceBlockId}' was not found.`, sourceBlockId);
        }
        const sourceBlock = blocks[srcIdx];
        const existingIds = new Set(blocks.map((b) => b.blockId));

        const requestedNewId = typeof input.newBlockId === 'string' ? input.newBlockId.trim() : '';
        let mintedId: string;
        if (requestedNewId && !existingIds.has(requestedNewId)) {
            mintedId = requestedNewId;
        } else {
            const prefix = sourceBlock.kind === 'mj-block' ? 'mj' : 'blk';
            let candidate = `${prefix}-${randomUUID().slice(0, 8)}`;
            while (existingIds.has(candidate)) {
                candidate = `${prefix}-${randomUUID().slice(0, 8)}`;
            }
            mintedId = candidate;
        }

        let clonedRawMarkdown = sourceBlock.rawMarkdown;
        let clonedSpec = sourceBlock.mjBlockSpec ? { ...sourceBlock.mjBlockSpec, BlockID: mintedId } : undefined;
        if (sourceBlock.kind === 'mj-block' && clonedSpec) {
            clonedRawMarkdown = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(clonedSpec);
        }

        const duplicatedBlock: ParsedMarkdownLogicalBlock = {
            blockId: mintedId,
            hasExplicitId: sourceBlock.kind !== 'mj-block',
            kind: sourceBlock.kind,
            headingLevel: sourceBlock.headingLevel,
            headingText: sourceBlock.headingText,
            startLine: 0,
            endLine: 0,
            rawMarkdown: clonedRawMarkdown,
            mjBlockSpec: clonedSpec
        };

        const afterBlockId = typeof input.afterBlockId === 'string' ? input.afterBlockId.trim() : '';
        if (afterBlockId.toUpperCase() === 'START') {
            blocks.unshift(duplicatedBlock);
        } else if (afterBlockId) {
            const targetIdx = blocks.findIndex((b) => b.blockId === afterBlockId);
            if (targetIdx < 0) {
                return this.buildMissingBlockWithOutlineResult(
                    content,
                    `Target afterBlockId '${afterBlockId}' was not found.`,
                    afterBlockId
                );
            }
            blocks.splice(targetIdx + 1, 0, duplicatedBlock);
        } else {
            blocks.splice(srcIdx + 1, 0, duplicatedBlock);
        }

        const updatedContent = this.serializeLogicalBlocks(blocks);
        return {
            success: true,
            data: {
                sourceBlockId,
                blockId: mintedId,
                updatedContent,
                revisionHash: this.ComputeRevisionHash(updatedContent)
            }
        };
    }

    private async handleMutateMarkdownTable(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }
        const blockId = typeof input.blockId === 'string' ? input.blockId.trim() : '';
        const operation = typeof input.operation === 'string' ? input.operation.trim() : '';
        if (!blockId || !operation) {
            return this.buildMissingBlockWithOutlineResult(
                content,
                'mutate_markdown_table requires blockId and operation.',
                blockId || undefined
            );
        }

        const blocks = this.ParseLogicalBlocks(content);
        const target = blocks.find((b) => b.blockId === blockId);
        if (!target || target.kind !== 'table') {
            return this.buildMissingBlockWithOutlineResult(
                content,
                `Markdown table block '${blockId}' was not found.`,
                blockId
            );
        }

        const tableLines = target.rawMarkdown
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.startsWith('|'));
        if (tableLines.length < 2) {
            return { success: false, data: null, errorMessage: `Block '${blockId}' is not a valid pipe-delimited Markdown table.` };
        }

        const parseCells = (line: string): string[] => {
            const stripped = line.replace(/^\|/, '').replace(/\|$/, '');
            return stripped.split('|').map((c) => c.trim());
        };
        const headers = parseCells(tableLines[0]);
        const dividers = parseCells(tableLines[1]);
        const rows = tableLines.slice(2).map((line) => parseCells(line));
        const escapeCell = (val: string): string => val.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();

        switch (operation) {
            case 'add_row': {
                const rowVals = Array.isArray(input.row) ? input.row.map((v) => String(v ?? '')) : [];
                rows.push(headers.map((_, idx) => rowVals[idx] ?? ''));
                break;
            }
            case 'update_row': {
                const rowIdx = typeof input.rowIndex === 'number' ? Math.trunc(input.rowIndex) : -1;
                if (rowIdx < 0 || rowIdx >= rows.length) {
                    return { success: false, data: null, errorMessage: `Row index ${rowIdx} is out of bounds.` };
                }
                const rowVals = Array.isArray(input.row) ? input.row.map((v) => String(v ?? '')) : [];
                rows[rowIdx] = headers.map((_, idx) => (idx < rowVals.length ? rowVals[idx] : rows[rowIdx][idx] ?? ''));
                break;
            }
            case 'delete_row': {
                const rowIdx = typeof input.rowIndex === 'number' ? Math.trunc(input.rowIndex) : -1;
                if (rowIdx < 0 || rowIdx >= rows.length) {
                    return { success: false, data: null, errorMessage: `Row index ${rowIdx} is out of bounds.` };
                }
                rows.splice(rowIdx, 1);
                break;
            }
            case 'add_column': {
                const colName = typeof input.columnName === 'string' ? input.columnName.trim() : '';
                if (!colName) {
                    return { success: false, data: null, errorMessage: 'add_column requires columnName.' };
                }
                const defVal = typeof input.defaultValue === 'string' ? input.defaultValue : '';
                headers.push(colName);
                dividers.push('---');
                for (const r of rows) {
                    r.push(defVal);
                }
                break;
            }
            case 'rename_column': {
                const colName = typeof input.columnName === 'string' ? input.columnName.trim() : '';
                const nextName = typeof input.newColumnName === 'string' ? input.newColumnName.trim() : '';
                const colIdx = headers.findIndex((h) => h.toLowerCase() === colName.toLowerCase());
                if (colIdx < 0 || !nextName) {
                    return { success: false, data: null, errorMessage: `Column '${colName}' not found or newColumnName missing.` };
                }
                headers[colIdx] = nextName;
                break;
            }
            default:
                return { success: false, data: null, errorMessage: `Unsupported table operation '${operation}'.` };
        }

        const nextTableMd = [
            `| ${headers.map(escapeCell).join(' | ')} |`,
            `| ${headers.map((_, idx) => dividers[idx] || '---').join(' | ')} |`,
            ...rows.map((r) => `| ${headers.map((_, idx) => escapeCell(r[idx] ?? '')).join(' | ')} |`)
        ].join('\n');

        return this.handleReplaceBlock(
            content,
            {
                blockId,
                markdown: nextTableMd,
                expectedRevisionHash: input.expectedRevisionHash
            },
            context
        );
    }

    private handleUpsertFrontmatter(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }
        const rawFields =
            input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields)
                ? (input.fields as ArtifactToolArgs)
                : null;
        if (!rawFields) {
            return { success: false, data: null, errorMessage: 'upsert_frontmatter requires a fields object.' };
        }

        const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
        const existingMap = new Map<string, string>();
        let body = content;
        if (fmMatch) {
            body = content.slice(fmMatch[0].length);
            for (const line of fmMatch[1].split(/\r?\n/)) {
                const colonIdx = line.indexOf(':');
                if (colonIdx > 0) {
                    existingMap.set(line.slice(0, colonIdx).trim(), line.slice(colonIdx + 1).trim());
                }
            }
        }

        const removeKeys = Array.isArray(input.removeKeys)
            ? input.removeKeys.filter((k): k is string => typeof k === 'string')
            : [];
        for (const k of removeKeys) {
            existingMap.delete(k.trim());
        }

        for (const [k, v] of Object.entries(rawFields)) {
            if (!k.trim() || v === undefined) continue;
            const serialized =
                typeof v === 'string'
                    ? JSON.stringify(v)
                    : typeof v === 'number' || typeof v === 'boolean' || v === null
                      ? String(v)
                      : JSON.stringify(v);
            existingMap.set(k.trim(), serialized);
        }

        const fmLines = Array.from(existingMap.entries()).map(([k, v]) => `${k}: ${v}`);
        const updatedContent = fmLines.length > 0 ? `---\n${fmLines.join('\n')}\n---\n${body}` : body;
        return {
            success: true,
            data: {
                updatedContent,
                frontmatterKeys: Array.from(existingMap.keys()),
                revisionHash: this.ComputeRevisionHash(updatedContent)
            }
        };
    }

    private handleToggleLock(
        content: string,
        input: ArtifactToolArgs,
        locked: boolean,
        context?: ArtifactToolExecutionContext
    ): ArtifactToolResult {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }
        let lineNum =
            typeof input.headingLineNumber === 'number' && Number.isFinite(input.headingLineNumber)
                ? Math.trunc(input.headingLineNumber)
                : 0;
        const blocks = this.ParseLogicalBlocks(content);
        if (lineNum <= 0 && typeof input.blockId === 'string' && input.blockId.trim()) {
            const match = blocks.find((b) => b.blockId === input.blockId!.toString().trim() && b.kind === 'heading');
            if (match) {
                lineNum = match.startLine;
            }
        }
        if (lineNum <= 0 && typeof input.heading === 'string' && input.heading.trim()) {
            const target = input.heading.trim().toLowerCase();
            const match = blocks.find(
                (b) => b.kind === 'heading' && (b.headingText ?? '').trim().toLowerCase() === target
            );
            if (match) {
                lineNum = match.startLine;
            }
        }
        if (lineNum <= 0) {
            return this.buildMissingBlockWithOutlineResult(
                content,
                'set_lock / release_lock requires headingLineNumber, heading, or a heading blockId.',
                typeof input.blockId === 'string' && input.blockId.trim() ? input.blockId.trim() : undefined
            );
        }

        const actorUserId = context?.actorUserId ?? context?.contextUser?.ID ?? 'system';
        const ownerUserId = context?.ownerUserId;
        const isEditor = Boolean(context?.isEditor);
        try {
            const updatedContent = DocumentLiveBlockEngine.Instance.ToggleHeadingLockInMarkdown(
                content,
                lineNum,
                locked,
                actorUserId,
                ownerUserId,
                isEditor
            );
            return {
                success: true,
                data: {
                    locked,
                    headingLineNumber: lineNum,
                    updatedContent,
                    revisionHash: this.ComputeRevisionHash(updatedContent)
                }
            };
        } catch (err) {
            return {
                success: false,
                data: null,
                errorMessage: err instanceof Error ? err.message : String(err)
            };
        }
    }

    private resolveDocumentSuggestionAnchor(
        content: string,
        anchor: ArtifactSuggestionAnchor,
        originalSlice: string
    ): { ok: true; resolvedAnchor?: ArtifactSuggestionAnchor } | { ok: false; errorMessage: string } {
        const blocks = this.ParseLogicalBlocks(content);
        if (anchor.BlockId) {
            const block = blocks.find((b) => b.blockId === anchor.BlockId);
            if (!block) {
                return { ok: false, errorMessage: `Target block '${anchor.BlockId}' was not found.` };
            }
            if (originalSlice && !block.rawMarkdown.includes(originalSlice)) {
                return {
                    ok: false,
                    errorMessage: `originalSlice was not found inside block '${anchor.BlockId}'.`
                };
            }
            return {
                ok: true,
                resolvedAnchor: {
                    ...anchor,
                    BlockId: block.blockId,
                    ...(block.headingText && !anchor.Heading ? { Heading: block.headingText } : {})
                }
            };
        }

        if (originalSlice && !content.includes(originalSlice)) {
            return { ok: false, errorMessage: 'originalSlice was not found in the document.' };
        }

        const needle = originalSlice || (typeof anchor.Quote === 'string' ? anchor.Quote : '');
        let searchBlocks = blocks;
        let matchedHeadingBlock: ParsedMarkdownLogicalBlock | undefined;

        if (anchor.Heading) {
            const targetHeading = anchor.Heading.trim().toLowerCase();
            const headingIdx = blocks.findIndex(
                (b) =>
                    b.kind === 'heading' &&
                    ((b.headingText ?? '').trim().toLowerCase() === targetHeading ||
                        (b.headingText ?? '').trim().toLowerCase().includes(targetHeading))
            );
            if (headingIdx >= 0) {
                matchedHeadingBlock = blocks[headingIdx];
                const baseLevel = matchedHeadingBlock.headingLevel ?? 1;
                let endIdx = blocks.length;
                for (let i = headingIdx + 1; i < blocks.length; i++) {
                    const candidate = blocks[i];
                    if (candidate.kind === 'heading' && (candidate.headingLevel ?? 6) <= baseLevel) {
                        endIdx = i;
                        break;
                    }
                }
                searchBlocks = blocks.slice(headingIdx, endIdx);
            }
        }

        const matchedBlock = needle
            ? searchBlocks.find((b) => b.rawMarkdown.includes(needle)) ??
              (searchBlocks !== blocks ? blocks.find((b) => b.rawMarkdown.includes(needle)) : undefined)
            : matchedHeadingBlock;

        if (matchedBlock) {
            return {
                ok: true,
                resolvedAnchor: {
                    ...anchor,
                    BlockId: matchedBlock.blockId,
                    ...(matchedBlock.headingText && !anchor.Heading
                        ? { Heading: matchedBlock.headingText }
                        : matchedHeadingBlock?.headingText && !anchor.Heading
                          ? { Heading: matchedHeadingBlock.headingText }
                          : {})
                }
            };
        }

        return { ok: true };
    }

    private async handleProposeSuggestion(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        return ExecuteProposeSuggestionTool({
            domain: 'document',
            artifactContent: content,
            input,
            context,
            validateTarget: (anchor, originalSlice) => this.resolveDocumentSuggestionAnchor(content, anchor, originalSlice)
        });
    }

    private async handleReviewSuggestion(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        return ExecuteReviewSuggestionTool({
            domain: 'document',
            artifactContent: content,
            input,
            context,
            applyAcceptedSuggestion: async (suggestion) => {
                let updatedContent = content;
                const targetAnchor = ParseSuggestionAnchor(suggestion.Anchor, 'document');
                if (targetAnchor.BlockId) {
                    const blocks = this.ParseLogicalBlocks(content);
                    const idx = blocks.findIndex((b) => b.blockId === targetAnchor.BlockId);
                    if (idx < 0) {
                        return { ok: false, errorMessage: `Target block '${targetAnchor.BlockId}' was not found.` };
                    }
                    const block = blocks[idx];
                    if (suggestion.OriginalSlice && !block.rawMarkdown.includes(suggestion.OriginalSlice)) {
                        return {
                            ok: false,
                            errorMessage: `originalSlice is stale and no longer matches block '${targetAnchor.BlockId}'.`
                        };
                    }
                    const nextRaw = suggestion.OriginalSlice
                        ? block.rawMarkdown.replace(suggestion.OriginalSlice, () => suggestion.ProposedReplacement)
                        : suggestion.ProposedReplacement;
                    blocks[idx] = { ...block, rawMarkdown: nextRaw };
                    updatedContent = this.serializeLogicalBlocks(blocks);
                } else {
                    if (!suggestion.OriginalSlice || !content.includes(suggestion.OriginalSlice)) {
                        return {
                            ok: false,
                            errorMessage: 'originalSlice is stale or empty and cannot be unambiguously applied.'
                        };
                    }
                    updatedContent = content.replace(suggestion.OriginalSlice, () => suggestion.ProposedReplacement);
                }

                const normalized = await this.normalizeArtifactBlocksInMarkdown(updatedContent, context);
                if (!normalized.ok) {
                    return { ok: false, errorMessage: normalized.errorMessage };
                }
                updatedContent = normalized.markdown;

                const lockCheck = DocumentLiveBlockEngine.Instance.ValidateDocumentEditAgainstLocks(
                    content,
                    updatedContent,
                    context?.actorUserId ?? context?.contextUser?.ID,
                    context?.ownerUserId,
                    Boolean(context?.isEditor)
                );
                if (!lockCheck.Allowed) {
                    return {
                        ok: false,
                        errorMessage:
                            lockCheck.ViolationReason ||
                            'Cannot apply suggestion to a locked Markdown section.'
                    };
                }

                return {
                    ok: true,
                    updatedContent,
                    revisionHash: this.ComputeRevisionHash(updatedContent)
                };
            }
        });
    }

    private handleGetDesignOptions(content: string): ArtifactToolResult {
        const activeDesign = ExtractDocumentDesignConfig(content);
        const stats = ComputeDocumentStats(content);
        return {
            success: true,
            data: {
                activeDesign: {
                    presetId: activeDesign.PresetID,
                    pageSize: activeDesign.PageSize,
                    orientation: activeDesign.Orientation,
                    watermark: activeDesign.Watermark,
                    runningHeader: activeDesign.RunningHeader,
                    runningFooter: activeDesign.RunningFooter,
                    showPageNumbers: activeDesign.ShowPageNumbers
                },
                stats: {
                    wordCount: stats.WordCount,
                    charCount: stats.CharCount,
                    charCountNoSpaces: stats.CharCountNoSpaces,
                    paragraphCount: stats.ParagraphCount,
                    headingCount: stats.HeadingCount,
                    liveBlockCount: stats.LiveBlockCount,
                    estimatedReadMinutes: stats.EstimatedReadMinutes,
                    estimatedPages: stats.EstimatedPages
                },
                presets: DOCUMENT_DESIGN_PRESETS.map((p) => ({
                    id: p.ID,
                    name: p.Name,
                    description: p.Description,
                    category: p.Category,
                    headingFont: p.HeadingFont,
                    bodyFont: p.BodyFont,
                    headingUnderline: p.HeadingUnderline,
                    bodyFontSizePt: p.BodyFontSizePt,
                    marginMm: p.MarginMm,
                    defaultPageSize: p.DefaultPageSize
                }))
            }
        };
    }

    private handleSetDesignPreset(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }
        const patch: Partial<DocumentDesignConfig> = {};
        let hasPatch = false;

        if (input.presetId !== undefined) {
            if (typeof input.presetId !== 'string' || !IsValidDocumentDesignPresetID(input.presetId.trim())) {
                const validIds = DOCUMENT_DESIGN_PRESETS.map((p) => p.ID).join(', ');
                return {
                    success: false,
                    data: null,
                    errorMessage: `Invalid presetId "${String(input.presetId)}". Valid presets: ${validIds}.`
                };
            }
            patch.PresetID = input.presetId.trim() as DocumentDesignConfig['PresetID'];
            hasPatch = true;
        }
        if (input.pageSize !== undefined) {
            if (input.pageSize !== 'letter' && input.pageSize !== 'a4') {
                return {
                    success: false,
                    data: null,
                    errorMessage: `Invalid pageSize "${String(input.pageSize)}". Expected "letter" or "a4".`
                };
            }
            patch.PageSize = input.pageSize;
            hasPatch = true;
        }
        if (input.orientation !== undefined) {
            if (input.orientation !== 'portrait' && input.orientation !== 'landscape') {
                return {
                    success: false,
                    data: null,
                    errorMessage: `Invalid orientation "${String(input.orientation)}". Expected "portrait" or "landscape".`
                };
            }
            patch.Orientation = input.orientation;
            hasPatch = true;
        }
        if (input.watermark !== undefined) {
            if (typeof input.watermark !== 'string') {
                return { success: false, data: null, errorMessage: 'watermark must be a string.' };
            }
            patch.Watermark = input.watermark.slice(0, 64);
            hasPatch = true;
        }
        if (input.runningHeader !== undefined) {
            if (typeof input.runningHeader !== 'string') {
                return { success: false, data: null, errorMessage: 'runningHeader must be a string.' };
            }
            patch.RunningHeader = input.runningHeader.slice(0, 140);
            hasPatch = true;
        }
        if (input.runningFooter !== undefined) {
            if (typeof input.runningFooter !== 'string') {
                return { success: false, data: null, errorMessage: 'runningFooter must be a string.' };
            }
            patch.RunningFooter = input.runningFooter.slice(0, 140);
            hasPatch = true;
        }
        if (input.showPageNumbers !== undefined) {
            if (typeof input.showPageNumbers !== 'boolean') {
                return { success: false, data: null, errorMessage: 'showPageNumbers must be a boolean.' };
            }
            patch.ShowPageNumbers = input.showPageNumbers;
            hasPatch = true;
        }

        if (!hasPatch) {
            return {
                success: false,
                data: null,
                errorMessage:
                    'set_design_preset requires at least one of presetId, pageSize, orientation, watermark, runningHeader, runningFooter, or showPageNumbers.'
            };
        }

        const updatedContent = ApplyDocumentDesignConfigToMarkdown(content, patch);
        const applied = ExtractDocumentDesignConfig(updatedContent);
        return {
            success: true,
            data: {
                design: {
                    presetId: applied.PresetID,
                    pageSize: applied.PageSize,
                    orientation: applied.Orientation,
                    watermark: applied.Watermark,
                    runningHeader: applied.RunningHeader,
                    runningFooter: applied.RunningFooter,
                    showPageNumbers: applied.ShowPageNumbers
                },
                updatedContent,
                revisionHash: this.ComputeRevisionHash(updatedContent)
            }
        };
    }

    private handleExportPreflight(content: string, input: ArtifactToolArgs): ArtifactToolResult {
        const strict = input.strict === true;
        const activeDesign = ExtractDocumentDesignConfig(content);
        const orientation =
            input.orientation === 'landscape' || input.orientation === 'portrait'
                ? input.orientation
                : activeDesign.Orientation;
        const stats = ComputeDocumentStats(content);
        const issues: Array<{
            severity: 'error' | 'warning' | 'info';
            code: string;
            message: string;
            line?: number;
            blockId?: string;
        }> = [];

        const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(content);
        const seenBlockIds = new Set<string>();
        let hasWideTable = false;

        for (const seg of segments) {
            if (seg.Type === 'mj-block') {
                const spec = seg.BlockSpec;
                if (!spec) {
                    issues.push({
                        severity: 'error',
                        code: 'malformed_mj_block',
                        message: `Malformed :::mj-block directive at line ${seg.StartLine} could not be parsed.`,
                        line: seg.StartLine
                    });
                    continue;
                }
                if (spec.BlockID) {
                    if (seenBlockIds.has(spec.BlockID)) {
                        issues.push({
                            severity: 'warning',
                            code: 'duplicate_block_id',
                            message: `Duplicate :::mj-block ID "${spec.BlockID}" at line ${seg.StartLine} may prevent clean .docx round-trip recovery.`,
                            line: seg.StartLine,
                            blockId: spec.BlockID
                        });
                    }
                    seenBlockIds.add(spec.BlockID);
                }
                if (spec.Mode === 'Frozen') {
                    const snapshotCheck = ValidateFrozenBlockSnapshot(spec.FrozenSnapshot);
                    const hasHmac = Boolean(spec.FrozenSnapshot?.SnapshotContentHash?.startsWith('hmac-sha256:'));
                    if (!snapshotCheck.Valid || !hasHmac) {
                        issues.push({
                            severity: 'warning',
                            code: 'unverified_frozen_snapshot',
                            message: `Frozen block "${spec.Title || spec.BlockID}" has an unverified or incomplete snapshot signature.`,
                            line: seg.StartLine,
                            blockId: spec.BlockID
                        });
                    }
                }
            }
        }

        // Scan Markdown lines linearly for untrusted/empty image links and wide tables
        const lines = (content ?? '').replace(/\r\n?/g, '\n').split('\n');
        let inFence = false;
        for (let idx = 0; idx < lines.length; idx++) {
            const trimmed = lines[idx].trim();
            if (trimmed.startsWith('```') || trimmed.startsWith(':::mj-block')) {
                inFence = !inFence;
                continue;
            }
            if (inFence && trimmed === ':::') {
                inFence = false;
                continue;
            }
            if (inFence) {
                continue;
            }

            // Linear scan for Markdown images: ![alt](url)
            let searchFrom = 0;
            while (searchFrom < trimmed.length) {
                const bang = trimmed.indexOf('![', searchFrom);
                if (bang < 0) break;
                const closeBracket = trimmed.indexOf('](', bang + 2);
                if (closeBracket < 0) break;
                const closeParen = trimmed.indexOf(')', closeBracket + 2);
                if (closeParen < 0) break;
                const rawUrl = trimmed.slice(closeBracket + 2, closeParen).trim();
                const lowerUrl = rawUrl.toLowerCase();
                if (!rawUrl) {
                    issues.push({
                        severity: 'error',
                        code: 'empty_image_url',
                        message: `Image at line ${idx + 1} has an empty URL and will be omitted on export.`,
                        line: idx + 1
                    });
                } else if (
                    !lowerUrl.startsWith('https://') &&
                    !lowerUrl.startsWith('http://') &&
                    !lowerUrl.startsWith('data:image/')
                ) {
                    issues.push({
                        severity: 'error',
                        code: 'untrusted_or_relative_image_url',
                        message: `Image URL "${rawUrl.slice(0, 80)}" at line ${idx + 1} is not an absolute http(s) or data:image URL and may fail in .docx/PDF export.`,
                        line: idx + 1
                    });
                }
                searchFrom = closeParen + 1;
            }

            // Detect wide pipe tables (> 6 columns)
            if (trimmed.startsWith('|') && trimmed.endsWith('|') && idx + 1 < lines.length) {
                const nextTrimmed = lines[idx + 1].trim();
                if (nextTrimmed.startsWith('|') && nextTrimmed.includes('---')) {
                    const colCount = trimmed
                        .slice(1, -1)
                        .split('|')
                        .filter((c) => c.trim().length > 0).length;
                    if (colCount > 6 && orientation === 'portrait') {
                        hasWideTable = true;
                        issues.push({
                            severity: 'warning',
                            code: 'wide_table_portrait',
                            message: `Table at line ${idx + 1} has ${colCount} columns; portrait orientation may clip columns (consider landscape).`,
                            line: idx + 1
                        });
                    }
                }
            }
        }

        const errorCount = issues.filter((i) => i.severity === 'error').length;
        const warningCount = issues.filter((i) => i.severity === 'warning').length;
        const strictFailed = strict && errorCount > 0;

        return {
            success: true,
            data: {
                passed: errorCount === 0,
                strictFailed,
                errorCount,
                warningCount,
                recommendedOrientation: hasWideTable ? 'landscape' : orientation,
                stats: {
                    wordCount: stats.WordCount,
                    estimatedReadMinutes: stats.EstimatedReadMinutes,
                    estimatedPages: stats.EstimatedPages,
                    liveBlockCount: stats.LiveBlockCount
                },
                issues
            }
        };
    }

    private async handleBatch(
        content: string,
        input: ArtifactToolArgs,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        const conflict = this.checkRevision(content, input.expectedRevisionHash);
        if (conflict) {
            return { success: false, data: null, errorMessage: conflict };
        }
        const rawOps = input.operations;
        if (!Array.isArray(rawOps) || rawOps.length === 0) {
            return {
                success: false,
                data: null,
                errorMessage: 'batch requires a non-empty operations array.'
            };
        }
        const MAX_BATCH_OPERATIONS = 50;
        if (rawOps.length > MAX_BATCH_OPERATIONS) {
            return {
                success: false,
                data: null,
                errorMessage: `batch supports at most ${MAX_BATCH_OPERATIONS} operations per call (received ${rawOps.length}).`
            };
        }

        const keepGoing = input.keepGoing === true;
        let workingContent = content;
        const stepResults: Array<{
            index: number;
            tool: string;
            success: boolean;
            errorMessage?: string;
        }> = [];
        let succeededCount = 0;
        let failedCount = 0;

        for (let i = 0; i < rawOps.length; i++) {
            const rawOp = rawOps[i];
            if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
                failedCount++;
                const msg = `Operation at index ${i} must be an object with { tool, args? }.`;
                stepResults.push({ index: i, tool: '', success: false, errorMessage: msg });
                if (!keepGoing) {
                    return {
                        success: false,
                        data: { rolledBack: true, failedIndex: i, results: stepResults },
                        errorMessage: `batch rolled back at step ${i}: ${msg}`
                    };
                }
                continue;
            }
            const opRecord = rawOp as { tool?: ArtifactJsonValue; args?: ArtifactJsonValue };
            const opTool = typeof opRecord.tool === 'string' ? opRecord.tool.trim() : '';
            if (!opTool) {
                failedCount++;
                const msg = `Operation at index ${i} is missing a valid string "tool" name.`;
                stepResults.push({ index: i, tool: '', success: false, errorMessage: msg });
                if (!keepGoing) {
                    return {
                        success: false,
                        data: { rolledBack: true, failedIndex: i, results: stepResults },
                        errorMessage: `batch rolled back at step ${i}: ${msg}`
                    };
                }
                continue;
            }
            if (opTool === 'batch') {
                failedCount++;
                const msg = 'Nested batch operations are not permitted.';
                stepResults.push({ index: i, tool: opTool, success: false, errorMessage: msg });
                if (!keepGoing) {
                    return {
                        success: false,
                        data: { rolledBack: true, failedIndex: i, results: stepResults },
                        errorMessage: `batch rolled back at step ${i}: ${msg}`
                    };
                }
                continue;
            }

            const opArgs: ArtifactToolArgs =
                opRecord.args && typeof opRecord.args === 'object' && !Array.isArray(opRecord.args)
                    ? ({ ...(opRecord.args as ArtifactToolArgs) } as ArtifactToolArgs)
                    : {};
            // Strip per-step expectedRevisionHash because the batch already checked concurrency at entry
            delete opArgs.expectedRevisionHash;

            let stepOutcome: ArtifactToolResult;
            try {
                stepOutcome = await this.dispatchSubclassTool(opTool, workingContent, opArgs, context);
            } catch (err) {
                stepOutcome = {
                    success: false,
                    data: null,
                    errorMessage: err instanceof Error ? err.message : String(err)
                };
            }

            if (!stepOutcome.success) {
                failedCount++;
                stepResults.push({
                    index: i,
                    tool: opTool,
                    success: false,
                    errorMessage: stepOutcome.errorMessage || 'Operation failed.'
                });
                if (!keepGoing) {
                    return {
                        success: false,
                        data: { rolledBack: true, failedIndex: i, results: stepResults },
                        errorMessage: `batch rolled back at step ${i} (${opTool}): ${stepOutcome.errorMessage || 'Operation failed.'}`
                    };
                }
                continue;
            }

            if (stepOutcome.data && typeof stepOutcome.data === 'object' && !Array.isArray(stepOutcome.data)) {
                const nextContent = (stepOutcome.data as { updatedContent?: ArtifactJsonValue }).updatedContent;
                if (typeof nextContent === 'string') {
                    workingContent = nextContent;
                }
            }
            succeededCount++;
            stepResults.push({ index: i, tool: opTool, success: true });
        }

        // Enforce lock checks on the aggregate edit before committing
        if (workingContent !== content) {
            const actorUserId = context?.actorUserId ?? context?.contextUser?.ID;
            const ownerUserId = context?.ownerUserId;
            const isEditor = Boolean(context?.isEditor);
            const lockCheck = DocumentLiveBlockEngine.Instance.ValidateDocumentEditAgainstLocks(
                content,
                workingContent,
                actorUserId,
                ownerUserId,
                isEditor
            );
            if (!lockCheck.Allowed) {
                return {
                    success: false,
                    data: { rolledBack: true, results: stepResults },
                    errorMessage:
                        lockCheck.ViolationReason ||
                        'Cannot modify a locked region (<!-- mj-lock: owner-only -->) inside batch.'
                };
            }
        }

        return {
            success: true,
            data: {
                operationsExecuted: rawOps.length,
                succeededCount,
                failedCount,
                results: stepResults,
                ...(workingContent !== content ? { updatedContent: workingContent } : {}),
                revisionHash: this.ComputeRevisionHash(workingContent)
            }
        };
    }
}
