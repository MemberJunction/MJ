import { describe, expect, it } from 'vitest';
import {
    PREFERRED_NOTE_ARTIFACT_TYPE_NAMES,
    SelectNoteArtifactTypeId,
    type NoteArtifactTypeCandidate,
} from '../notetaker/notetaker-helpers';

const MARKDOWN_DOC_ID = '11111111-1111-4111-8111-111111111111';
const GENERIC_TEXT_ID = '22222222-2222-4222-8222-222222222222';
const JSON_ID = '33333333-3333-4333-8333-333333333333';
const CUSTOM_MD_ID = '44444444-4444-4444-8444-444444444444';

describe('Notetaker PublishNoteToArtifact — SelectNoteArtifactTypeId', () => {
    it('prefers built-in "Markdown Document" (canonical MJ Doc artifact type) over Generic Text and other types', () => {
        expect(PREFERRED_NOTE_ARTIFACT_TYPE_NAMES[0]).toBe('Markdown Document');

        const catalog: NoteArtifactTypeCandidate[] = [
            { ID: JSON_ID, Name: 'JSON', ContentType: 'application/json', IsEnabled: true },
            { ID: GENERIC_TEXT_ID, Name: 'Generic Text', ContentType: 'text/*', IsEnabled: true },
            { ID: MARKDOWN_DOC_ID, Name: 'Markdown Document', ContentType: 'text/markdown', IsEnabled: true },
        ];

        expect(SelectNoteArtifactTypeId(catalog)).toBe(MARKDOWN_DOC_ID);
    });

    it('falls back cleanly to Generic Text or text/markdown ContentType when Markdown Document is absent or disabled', () => {
        const disabledMd: NoteArtifactTypeCandidate[] = [
            { ID: MARKDOWN_DOC_ID, Name: 'Markdown Document', ContentType: 'text/markdown', IsEnabled: false },
            { ID: GENERIC_TEXT_ID, Name: 'Generic Text', ContentType: 'text/*', IsEnabled: true },
        ];
        expect(SelectNoteArtifactTypeId(disabledMd)).toBe(GENERIC_TEXT_ID);

        const mimeOnly: NoteArtifactTypeCandidate[] = [
            { ID: JSON_ID, Name: 'JSON', ContentType: 'application/json', IsEnabled: true },
            { ID: CUSTOM_MD_ID, Name: 'Custom Notes', ContentType: 'text/markdown', IsEnabled: true },
        ];
        expect(SelectNoteArtifactTypeId(mimeOnly)).toBe(CUSTOM_MD_ID);
    });

    it('returns null when no compatible markdown/text artifact type exists', () => {
        const binaryOnly: NoteArtifactTypeCandidate[] = [
            { ID: JSON_ID, Name: 'JSON', ContentType: 'application/json', IsEnabled: true },
        ];
        expect(SelectNoteArtifactTypeId(binaryOnly)).toBeNull();
        expect(SelectNoteArtifactTypeId([])).toBeNull();
    });
});
