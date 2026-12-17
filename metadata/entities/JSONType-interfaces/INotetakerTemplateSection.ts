/**
 * Structured note section blueprint stored in `MJ: Notetaker Templates.SectionsJSON` (JSON array).
 */
export interface INotetakerTemplateSection {
    /** Stable machine key for this section (e.g. `'summary'`, `'decisions'`, `'action_items'`). */
    key: string;

    /** Human-readable Markdown heading for the section. */
    heading: string;

    /** Instructions guiding AI note enhancement for this section. */
    instructions: string;

    /** Whether this section should be omitted when the transcript has no relevant content. */
    omitIfEmpty?: boolean;

    /** Display sort order (1-based). */
    order?: number;
}
