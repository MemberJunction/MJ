/**
 * The CWRS world's document-structure fixtures: the Volunteer and Facility Handbook (a multi-page PDF
 * with a bookmark outline) and the questions that ask where in it an answer lives.
 *
 * Both live with the rest of the CWRS world in `metadata-optional/canon-eval-demo/documents/`:
 * - `org-handbook-cwrs-volunteer-facility.pdf-spec.json`: the handbook's pages and outline;
 * - `org-handbook-cwrs-volunteer-facility.pdf`: the PDF built from that spec, for ingesting by hand;
 * - `document-structure-questions-v1.json`: each question's expected section path and pages.
 *
 * The PDF is built by {@link BuildCwrsHandbookPdf}, which is deterministic, so the committed file is
 * checked byte for byte against the spec (`document-structure-world.test.ts`). To change the handbook,
 * edit the spec and rerun `node dist/checks/document-structure-world.js --write` from this package.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildFixturePdf, type FixturePdfBookmark } from '@memberjunction/unit-testing';

/** The handbook spec file's name. */
export const CWRS_HANDBOOK_SPEC_FILE = 'org-handbook-cwrs-volunteer-facility.pdf-spec.json';
/** The committed PDF's name. */
export const CWRS_HANDBOOK_PDF_FILE = 'org-handbook-cwrs-volunteer-facility.pdf';
/** The question set's file name. */
export const CWRS_DOCUMENT_QUESTIONS_FILE = 'document-structure-questions-v1.json';

/** The handbook as the spec file describes it. */
export interface CwrsHandbookSpec {
    SchemaVersion: string;
    Provenance: Record<string, string>;
    Title: string;
    Pages: string[][];
    Outline: FixturePdfBookmark[];
}

/** One question about where an answer lives in the handbook. */
export interface DocumentStructureQuestion {
    ID: string;
    Question: string;
    /** The answer's section, as its heading path ("Volunteer Onboarding > Orientation Schedule"). */
    ExpectedSectionPath: string;
    /** The pages the answer is on. */
    ExpectedPages: number[];
    /** A phrase the answer text contains. */
    AnswerContains: string;
}

/** The question set file. */
export interface DocumentStructureQuestionSet {
    SchemaVersion: string;
    Document: string;
    Purpose: string;
    Questions: DocumentStructureQuestion[];
}

/** `metadata-optional/canon-eval-demo/documents`, found from this module or from the working directory. */
export function LocateCwrsDocumentsDir(): string {
    const starts = [dirname(fileURLToPath(import.meta.url)), process.cwd()];
    for (const start of starts) {
        let dir = start;
        for (let i = 0; i < 12; i++) {
            const candidate = join(dir, 'metadata-optional', 'canon-eval-demo', 'documents');
            if (existsSync(join(candidate, CWRS_HANDBOOK_SPEC_FILE))) {
                return candidate;
            }
            dir = join(dir, '..');
        }
    }
    throw new Error(`Could not find metadata-optional/canon-eval-demo/documents/${CWRS_HANDBOOK_SPEC_FILE} above ${starts.join(' or ')}`);
}

/** Read the handbook spec. */
export function LoadCwrsHandbookSpec(documentsDir = LocateCwrsDocumentsDir()): CwrsHandbookSpec {
    return JSON.parse(readFileSync(join(documentsDir, CWRS_HANDBOOK_SPEC_FILE), 'utf8')) as CwrsHandbookSpec;
}

/** Read the question set. */
export function LoadDocumentStructureQuestions(documentsDir = LocateCwrsDocumentsDir()): DocumentStructureQuestionSet {
    return JSON.parse(readFileSync(join(documentsDir, CWRS_DOCUMENT_QUESTIONS_FILE), 'utf8')) as DocumentStructureQuestionSet;
}

/** Build the handbook PDF from its spec. Deterministic: the same spec always gives the same bytes. */
export function BuildCwrsHandbookPdf(spec: CwrsHandbookSpec = LoadCwrsHandbookSpec()): Uint8Array {
    return BuildFixturePdf({ Pages: spec.Pages, Outline: spec.Outline, Title: spec.Title });
}

/** Read the committed handbook PDF. */
export function ReadCommittedCwrsHandbookPdf(documentsDir = LocateCwrsDocumentsDir()): Uint8Array {
    return new Uint8Array(readFileSync(join(documentsDir, CWRS_HANDBOOK_PDF_FILE)));
}

/** `node dist/checks/document-structure-world.js --write` regenerates the committed PDF from the spec. */
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes('--write')) {
    const dir = LocateCwrsDocumentsDir();
    writeFileSync(join(dir, CWRS_HANDBOOK_PDF_FILE), BuildCwrsHandbookPdf(LoadCwrsHandbookSpec(dir)));
    console.log(`Wrote ${join(dir, CWRS_HANDBOOK_PDF_FILE)}`);
}
