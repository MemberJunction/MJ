/**
 * @fileoverview Pure helpers shared by the Web Studio surfaces' agent contexts and tools
 * (Brand Kits, Split Tests, Visitors): a tolerant ID → exact key → unique partial-name resolver
 * and a bounded name list with truncation flags. No Angular, no data access.
 */
import { UUIDsEqual } from '@memberjunction/global';

/** Upper bound on names published to the agent; a companion total reports truncation. */
export const WEB_STUDIO_AGENT_NAME_LIST_CAP = 25; // keeps agent context small; matches the other dashboards' cap

/** A row the resolver can match: an ID, a display name and optional exact-match keys (slug, key). */
export interface NamedAgentRow {
    ID: string;
    Name: string;
    /** Extra exact-match keys (slug, variant key, hashed key …). */
    Keys?: ReadonlyArray<string | null | undefined>;
}

/** Result of resolving an agent-supplied reference. */
export type NamedRowResolution<T extends NamedAgentRow> = { Ok: true; Row: T } | { Ok: false; Error: string };

/**
 * Resolves `ref` against `rows`: exact ID → exact name/key → unique partial-name match
 * (case-insensitive). Ambiguous and missing matches return a tolerant "available" error.
 */
export function ResolveNamedRow<T extends NamedAgentRow>(rows: readonly T[], ref: string, noun: string): NamedRowResolution<T> {
    const needle = ref.trim().toLowerCase();
    if (!needle) {
        return { Ok: false, Error: `Provide the ${noun}'s ID or name. ${AvailableNames(rows, noun)}` };
    }
    const exact = rows.find((r) => UUIDsEqual(r.ID, needle) || r.Name.toLowerCase() === needle || (r.Keys ?? []).some((k) => !!k && k.toLowerCase() === needle));
    if (exact) {
        return { Ok: true, Row: exact };
    }
    const contains = rows.filter((r) => r.Name.toLowerCase().includes(needle));
    if (contains.length === 1) {
        return { Ok: true, Row: contains[0] };
    }
    if (contains.length > 1) {
        const list = contains.slice(0, WEB_STUDIO_AGENT_NAME_LIST_CAP).map((r) => r.Name).join(', ');
        return { Ok: false, Error: `'${ref}' matches multiple ${noun}s: ${list}. Be more specific.` };
    }
    return { Ok: false, Error: `No ${noun} matches '${ref}'. ${AvailableNames(rows, noun)}` };
}

/** "Available: a, b, c." (bounded) or a "none yet" sentence. */
export function AvailableNames(rows: readonly NamedAgentRow[], noun: string): string {
    if (rows.length === 0) {
        return `There are no ${noun}s yet.`;
    }
    return `Available: ${rows.slice(0, WEB_STUDIO_AGENT_NAME_LIST_CAP).map((r) => r.Name).join(', ')}.`;
}

/**
 * Writes a bounded name list into `context[key]`, adding `${key}Truncated` + `${key}Total`
 * when the list was capped.
 */
export function AddBoundedNames(context: Record<string, unknown>, key: string, names: readonly string[]): void {
    const clean = names.filter((n) => !!n);
    const bounded = clean.slice(0, WEB_STUDIO_AGENT_NAME_LIST_CAP);
    context[key] = bounded;
    if (clean.length > bounded.length) {
        context[`${key}Truncated`] = true;
        context[`${key}Total`] = clean.length;
    }
}
