import { describe, it, expect } from 'vitest';
import { MayContainJSONPayload } from '../generic/jsonDetection';

describe('MayContainJSONPayload', () => {
    it('returns false for empty strings and ordinary Markdown containing links, checkboxes, and citations', () => {
        expect(MayContainJSONPayload('')).toBe(false);
        expect(MayContainJSONPayload('   \n\t  ')).toBe(false);
        expect(MayContainJSONPayload('# Summary [1]\n\n- [ ] Approve budget ([docs](https://example.com)).\n- [x] Confirm with Legal [2].')).toBe(false);
        expect(MayContainJSONPayload('Use {{ variable }} syntax in templates.')).toBe(false);
    });

    it('returns true for leading JSON delimiters, code fences, and inline JSON objects', () => {
        expect(MayContainJSONPayload('{"taskComplete": true}')).toBe(true);
        expect(MayContainJSONPayload('  [1, 2, 3]')).toBe(true);
        expect(MayContainJSONPayload('Here is the result:\n```json\n{"ok":true}\n```')).toBe(true);
        expect(MayContainJSONPayload('```sql\nSELECT 1\n```')).toBe(true);
        expect(MayContainJSONPayload('Inline payload: {"answer": 42}')).toBe(true);
        expect(MayContainJSONPayload('{curly} braces open this sentence.')).toBe(true);
    });
});
