import type { DocumentExportDataOptions } from '../export/document-export.util.js';
import type { DocumentBlockSpec } from '../docs/document-blocks.js';
import type { DocumentDesignConfig } from '../docs/document-design-presets.js';

/**
 * Supported Office, OpenDocument, and portable text file formats for lossless round-trip
 * import/export and Library folder transfer.
 */
export type OfficeFileFormat = 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv';

/**
 * Supported artifact export fidelity modes:
 * - `'clean'`: Exports accepted canonical content without inline revision markup or margin comments.
 * - `'markup'`: Preserves pending suggestions as native Track Changes (`<w:ins>`/`<w:del>` / `<text:tracked-changes>`)
 *   and open anchored comments as native Office/ODF comments.
 */
export type OfficeExportMode = 'clean' | 'markup';

/**
 * Structural mapping binding an extracted Markdown paragraph/block back to its original XML
 * paragraph (`<w:p>` or `<text:p>`/`<text:h>`) inside the source archive so surgical patching
 * updates only modified nodes while leaving untouched XML and styling byte-for-byte intact.
 */
export interface OfficeParagraphNodeMapEntry {
    /** Zero-based paragraph index in the original document body stream. */
    OriginalIndex: number;
    /** Optional Word `w14:paraId` or ODF `xml:id` attribute for durable cross-edit matching. */
    XmlNodeID?: string;
    /** Paragraph XML tag kind (`'p'`, `'h'`, `'tbl'`). */
    Kind: 'p' | 'h' | 'tbl';
    /** Heading level (1–6) when `Kind === 'h'`. */
    HeadingLevel?: number;
    /** Extracted plain-text baseline used to detect whether this node changed. */
    BaselineText: string;
    /** Extracted Markdown line(s) emitted for this node during import. */
    MarkdownText: string;
}

/**
 * Native revision / tracked-change record extracted from or written to `.docx` (`<w:ins>`/`<w:del>`),
 * `.xlsx`, `.pptx`, or `.odt` (`<text:tracked-changes>`).
 */
export interface OfficeTrackedChangeItem {
    /** Optional stable suggestion identifier for round-trip correlation. */
    SuggestionID?: string;
    /** Author display name recorded on the revision element. */
    Author: string;
    /** ISO 8601 timestamp recorded on the revision element. */
    Date: string;
    /** Removed text (empty string for pure insertion). */
    DeletedText: string;
    /** Inserted text (empty string for pure deletion). */
    InsertedText: string;
    /** Anchor hint such as paragraph index, heading, sheet cell range (`Sheet1!B2`), or slide/region key. */
    AnchorKey?: string;
    /** Optional full original text of the enclosing paragraph/cell/region. */
    OriginalText?: string;
    /** Optional full proposed text of the enclosing paragraph/cell/region. */
    ProposedText?: string;
    /** Optional review rationale or summary note. */
    Rationale?: string;
}

/**
 * Native anchored comment thread extracted from or written to `.docx` (`word/comments.xml`),
 * `.xlsx` (`xl/commentsN.xml` / `xl/threadedComments/threadedCommentN.xml`),
 * `.pptx` (`ppt/comments/commentN.xml`), or ODF (`<office:annotation>`).
 */
export interface OfficeAnchoredCommentItem {
    /** Native comment identifier (or MJ conversation ID when exporting). */
    CommentID: string;
    /** Optional parent comment ID when part of a threaded reply chain. */
    ParentCommentID?: string;
    /** Author display name. */
    Author: string;
    /** Author initials (used by Excel/PowerPoint legacy comments). */
    Initials?: string;
    /** ISO 8601 timestamp. */
    Date: string;
    /** Plain-text comment body. */
    BodyText: string;
    /** Anchor reference (`para:N`, `Sheet1!B2`, `slide:1`, etc.). */
    AnchorKey?: string;
    /** Quoted anchor text span highlighted by the comment. */
    QuotedText?: string;
    /** Whether the comment thread is marked resolved/done. */
    IsResolved?: boolean;
    /** Optional threaded replies ordered chronologically. */
    Replies?: Array<{
        Author: string;
        Date: string;
        BodyText: string;
    }>;
}

/**
 * Non-fatal fidelity warning or preservation note surfaced after import or export.
 */
export interface OfficeFidelityWarning {
    /** Severity level of the notice. */
    Severity: 'info' | 'warning';
    /** Machine-readable diagnostic code. */
    Code: string;
    /** Number of affected elements/parts. */
    Count: number;
    /** Human-readable description of what was preserved or downgraded. */
    Message: string;
}

/**
 * Detailed fidelity summary describing preserved pass-through archive parts, imported/exported
 * comments & tracked changes, and any structural notices.
 */
export interface OfficeFidelityReport {
    /** Detected or target format. */
    Format: OfficeFileFormat;
    /** File name inspected or produced. */
    FileName: string;
    /** True when export surgically patched an original preserved archive instead of rebuilding from scratch. */
    UsedLosslessPatch: boolean;
    /** Exact ZIP member paths preserved byte-for-byte from the source archive. */
    PreservedPassThroughParts: string[];
    /** Number of headings extracted or emitted. */
    HeadingsCount: number;
    /** Number of tables extracted or emitted. */
    TablesCount: number;
    /** Number of slides/sheets extracted or emitted (for presentations/spreadsheets). */
    ItemCount: number;
    /** Number of native tracked changes/suggestions imported or emitted. */
    TrackedChangesCount: number;
    /** Number of native comments imported or emitted. */
    CommentsCount: number;
    /** Number of MJ Live/Frozen block definitions restored from custom metadata. */
    RestoredMjBlocksCount: number;
    /** Optional restored MJ design preset ID. */
    RestoredDesignPresetID: string | null;
    /** Diagnostic warnings and preservation notices. */
    Warnings: OfficeFidelityWarning[];
    /** Concise single-line human summary. */
    SummaryText: string;
}

/**
 * Result of importing a `.docx` OpenXML archive via {@link DocxOpenXmlAdapter.ImportFromDocxBytes}.
 */
export interface DocxImportResult {
    /** Extracted Markdown content (including YAML frontmatter if metadata was restored). */
    Markdown: string;
    /** Original paragraph-to-XML binding map enabling lossless surgical patching later. */
    ParagraphNodeMap: OfficeParagraphNodeMapEntry[];
    /** Native Word Track Changes (`<w:ins>`/`<w:del>`) extracted as structured suggestions. */
    TrackedChanges: OfficeTrackedChangeItem[];
    /** Native Word comments (`word/comments.xml` + range markers) extracted as anchored comments. */
    Comments: OfficeAnchoredCommentItem[];
    /** Restored MJ live/frozen block specifications from `docProps/custom.xml`. */
    MJBlocks: DocumentBlockSpec[];
    /** Restored MJ design config from `docProps/custom.xml`. */
    DesignConfig: Partial<DocumentDesignConfig> | null;
    /** Detailed fidelity and preserved pass-through report. */
    Report: OfficeFidelityReport;
}

/**
 * Options shared by {@link DocxOpenXmlAdapter.PatchDocxBytes} and {@link DocxOpenXmlAdapter.ExportToDocxBytes}.
 */
export interface DocxWriteOptions extends DocumentExportDataOptions {
    /** Suggested output filename for fidelity reporting. */
    FileName?: string;
    /** `'clean'` (default) or `'markup'` (emits `<w:ins>`/`<w:del>` and `word/comments.xml`). */
    ExportMode?: OfficeExportMode;
    /** Optional document title for core properties. */
    Title?: string;
    /** Optional author name for generated properties/revisions. */
    Author?: string;
    /** Optional baseline paragraph node map captured at import time for exact matching. */
    ParagraphNodeMap?: readonly OfficeParagraphNodeMapEntry[];
    /** Pending suggestions emitted as native Word revisions when `ExportMode === 'markup'`. */
    Suggestions?: readonly OfficeTrackedChangeItem[];
    /** Open anchored comments emitted into `word/comments.xml` when `ExportMode === 'markup'`. */
    Comments?: readonly OfficeAnchoredCommentItem[];
    /** Optional MJ live/frozen block definitions persisted in `docProps/custom.xml`. */
    MJBlocks?: readonly DocumentBlockSpec[];
    /** Optional MJ design preset/config persisted in `docProps/custom.xml`. */
    DesignConfig?: Partial<DocumentDesignConfig> | null;
}

/**
 * Metadata persisted inside `MJ: Artifact Versions.Configuration.sourceArchive` so subsequent
 * exports can retrieve the original Office/ODF binary archive and run lossless `Patch*Bytes`.
 */
export interface SourceArchiveMetadata {
    /** Source binary format (`'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp'`). */
    Format: OfficeFileFormat;
    /** Original uploaded filename. */
    OriginalFileName: string;
    /** Canonical MIME type of the preserved archive. */
    MimeType: string;
    /** Exact archive byte size. */
    SizeBytes: number;
    /** Hex SHA-256 checksum of the original archive bytes. */
    Sha256: string;
    /** `MJ: Files.ID` when stored in `MJStorage` (preferred for large archives). */
    FileID?: string;
    /** Bounded base64 fallback when no `MJStorage` default account is configured. */
    InlineBase64?: string;
    /** List of preserved pass-through ZIP entry paths (e.g. headers, SmartArt, slideMasters). */
    PreservedParts?: string[];
    /** Optional paragraph node map captured from `.docx`/`.odt` imports for exact surgical patching. */
    ParagraphNodeMap?: OfficeParagraphNodeMapEntry[];
    /** ISO 8601 timestamp when the archive was captured. */
    ImportedAt: string;
}

/**
 * Result of importing an `.odt` OpenDocument Text archive.
 */
export interface OdtImportResult {
    /** Extracted Markdown content. */
    Markdown: string;
    /** Original paragraph-to-XML node map. */
    ParagraphNodeMap: OfficeParagraphNodeMapEntry[];
    /** Extracted `<text:tracked-changes>` revisions. */
    TrackedChanges: OfficeTrackedChangeItem[];
    /** Extracted `<office:annotation>` comments. */
    Comments: OfficeAnchoredCommentItem[];
    /** Fidelity summary report. */
    Report: OfficeFidelityReport;
}

/**
 * Options for writing or patching an `.odt` archive.
 */
export interface OdtWriteOptions extends DocumentExportDataOptions {
    /** Output filename for fidelity report. */
    FileName?: string;
    /** `'clean'` or `'markup'` (emits `<text:tracked-changes>` and `<office:annotation>`). */
    ExportMode?: OfficeExportMode;
    /** Document title. */
    Title?: string;
    /** Author display name. */
    Author?: string;
    /** Optional suggestions emitted when `ExportMode === 'markup'`. */
    Suggestions?: readonly OfficeTrackedChangeItem[];
    /** Optional comments emitted when `ExportMode === 'markup'`. */
    Comments?: readonly OfficeAnchoredCommentItem[];
}
