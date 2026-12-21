# @memberjunction/document-parsing

One implementation of turning PDF, Word and spreadsheet bytes into text, shared by the actions and
the content pipeline. It has no MemberJunction dependencies.

## Flat text

| Function | Returns |
|---|---|
| `ParsePdf(bytes)` | `ParsedDocument`: the PDF's text, page count, title and info dictionary. A scanned PDF returns empty text instead of throwing. |
| `ParseWord(bytes)` | The raw text of a Word document, without formatting. |
| `ParseWordToHtml(bytes)` | The Word document as HTML, with the converter's warnings. |
| `ParseSpreadsheet(bytes)` / `SheetsToText(sheets)` | Worksheets as rows of cell values, and those rows as tab-separated text. |

## Structured text: pages and headings

Flat text loses where pages end and which lines are headings, so every chunk of a long document
looks the same. The structured readers keep both, in plain text that any segmenter can read:

- **Pages** are separated by `PAGE_SEPARATOR` (`"\n\f\n"`): a form feed (`PAGE_BREAK`, `\f`) on a
  line of its own, so a heading at the top of a page still starts a line.
- **Headings** are Markdown heading lines: `#` for level 1, `##` for level 2, up to `######`.
- **A page line that already begins with `#`** is escaped to `\#`, so only real headings read as
  headings.

The content pipeline stores this text as the item's text. `@memberjunction/ai-segmentation` then
splits it by heading and never lets a chunk cross a page, so each chunk knows its section and page.

### PDF

```typescript
import { ParsePdfPages, BuildStructuredPdfText } from '@memberjunction/document-parsing';

const parsed = await ParsePdfPages(bytes);          // PageTexts[], Outline[], plus everything ParsePdf returns
const structured = BuildStructuredPdfText(parsed);
// structured.Text                 pages joined by PAGE_SEPARATOR, headings as Markdown lines
// structured.OutlineVerdict       'Trusted' when the bookmarks were used
// structured.HeadingCount         headings placed from the outline
// structured.HeadingsMatchedInText  of those, how many replaced a printed heading line
```

`ParsePdfPages` reads each page's text the way `ParsePdf` does and the PDF's bookmark outline,
flattened in document order with a one-based `Depth` and the one-based `PageNumber` each bookmark
points at (`null` when its destination cannot be resolved). A broken outline yields what could be
read; it never fails the parse.

`BuildStructuredPdfText` places a heading for a bookmark only when `AssessPdfOutline` trusts the
outline. Its verdicts, after the rules in PageIndex's `embedded_toc.py`:

| Verdict | When | Why the outline is not used |
|---|---|---|
| `Trusted` | None of the cases below | — |
| `None` | The PDF has no outline | — |
| `TooFewEntries` | Fewer than 2 bookmarks point at a page inside the document | One bookmark is usually the document's title, not its structure |
| `GenericTitles` | More than half the titles are page labels (`Page 12`, `p. 3`) | It is a page list, not sections |
| `NonMonotonic` | A bookmark points at an earlier page than the one before it | Headings would land out of order |
| `Enumeration` | At least 3 entries, and 80% or more share one numbered template (`Slide 1`, `Slide 2`) | A per-page list carries no section structure. Templates that start with chapter, part, section, article, appendix, book, unit, lesson, module or volume are kept: they are coarse but real sections |

For a trusted outline, each bookmark's heading replaces the line on its page where the title is
printed. `NormalizeHeadingText` makes the two comparable: lowercase, leading numbering (`2.`, `4.1`,
`IV.`) removed, punctuation dropped, whitespace collapsed. So the page line `3.2 Bite and Scratch
Reporting` matches the bookmark `Bite and Scratch Reporting`. When the title is not printed on the
page, the heading is inserted at the top of the page, after any heading already placed there. The
bookmark's own title is used either way: bookmark strings never pass through text extraction, so
they are not garbled by it.

### Word

`ParseWordToStructuredText(bytes)` converts the document to HTML with mammoth, then
`HtmlToStructuredText(html)` renders it: Word's Heading 1 to Heading 6 styles become Markdown
headings, list items become `- ` lines, table cells are tab-separated, and paragraphs are separated by
blank lines. It returns the text, the heading count and the converter's warnings.
`HtmlToStructuredText` handles the tags a document converter emits, not arbitrary web pages; for web
pages use `HtmlContentCleaner` with `HeadingsAsMarkdown` in `@memberjunction/ai-segmentation`.

Word has no page numbers in its file format, so Word text carries headings but no page breaks.

## Testing

```bash
cd packages/DocumentParsing && pnpm run test
```

The PDF tests build their fixtures with `BuildFixturePdf` from `@memberjunction/unit-testing`, so no
binary fixture is committed.
