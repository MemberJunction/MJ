/**
 * Pure helpers for replay script files and the reference to them in a test file. Test files
 * are changed as text, so that no other byte of the file changes. No file access happens here.
 */

const FILE_PREFIX = '@file:';
const REFERENCE = /"ReplayScript": "[^"]*"/;

/** The script file of a test, relative to the tests folder. */
export function ScriptFileRef(testName) {
    const slug = testName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return `regression/scripts/${slug}.json`;
}

/** Returns the index of the `}` that closes the object that opens at `open`. */
function closingBrace(text, open) {
    let depth = 0;
    let inString = false;
    for (let i = open; i < text.length; i++) {
        const char = text[i];
        if (inString) {
            if (char === '\\') i++;
            else if (char === '"') inString = false;
        } else if (char === '"') inString = true;
        else if (char === '{') depth++;
        else if (char === '}' && --depth === 0) return i;
    }
    throw new Error('The Configuration object is not closed');
}

/** Sets `Configuration.ReplayScript` of a test file to `@file:<ref>`. */
export function SetScriptReference(text, ref) {
    const entry = `"ReplayScript": "${FILE_PREFIX}${ref}"`;
    if (REFERENCE.test(text)) return text.replace(REFERENCE, () => entry);
    const key = /^([ \t]*)"Configuration": \{/m.exec(text);
    if (!key) throw new Error('The test file has no Configuration object');
    const indent = key[1];
    const open = key.index + key[0].length - 1;
    const close = closingBrace(text, open);
    const body = text.slice(open + 1, close).trimEnd();
    const separator = body.trim() === '' ? '' : ',';
    return `${text.slice(0, open + 1)}${body}${separator}\n${indent}  ${entry}\n${indent}${text.slice(close)}`;
}

/** Removes `Configuration.ReplayScript` from a test file. */
export function RemoveScriptReference(text) {
    return text
        .replace(/,\s*"ReplayScript": "[^"]*"/, '')
        .replace(/"ReplayScript": "[^"]*",\s*/, '')
        .replace(/\{\s*"ReplayScript": "[^"]*"\s*\}/, '{}');
}

/** The script a run left for a test in the stack: the pending one when there is one. Input is one export row. */
export function PickScript(row) {
    const text = row.Pending ?? row.Script;
    return text ? JSON.parse(text) : undefined;
}

function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value !== null && typeof value === 'object') {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

/** True when two scripts have the same content, whatever the order of their keys. */
export function SameScript(a, b) {
    return a !== undefined && b !== undefined && canonical(a) === canonical(b);
}
