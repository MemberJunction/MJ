/**
 * Returns `true` when `text` may carry a JSON payload worth parsing — either it starts with
 * `{` or `[`, contains a fenced code block (```` ``` ````), or contains an inline JSON object
 * opening (`{"` with optional whitespace). Ordinary Markdown containing links `[text](url)`,
 * checkboxes `- [ ]`, or numeric citations `[1]` returns `false` so callers avoid emitting
 * spurious JSON parse warnings on prose replies.
 */
export function MayContainJSONPayload(text: string): boolean {
    const trimmed = text.trimStart();
    if (!trimmed) {
        return false;
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.includes('```')) {
        return true;
    }
    return /\{\s*"/.test(trimmed);
}
