import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Product terms of Microsoft and Slack that keep their own words. */
const ALLOWED_PRODUCT_TERMS = /Azure Bot|Bot User OAuth Token|Bot Framework/g;

/** Static template attributes whose values users see. */
const TEXT_ATTRIBUTES = new Set(['title', 'message', 'text', 'actiontext', 'arialabel', 'aria-label', 'placeholder', 'alt', 'label', 'subtitle']);

/** Kebab-case ids, such as element id prefixes. Users do not see them. */
const KEBAB_ID = /^[a-z0-9]+(-[a-z0-9]+)+-?$/;

/** Entity names and remote operation keys. */
const INTERNAL_KEY = /^MJ: |^MessagingBots\./;

/** Field and member names with two or more capital humps, such as `PublisherName`. */
const MEMBER_NAME = /^[A-Z][a-z0-9]+([A-Z][a-z0-9]*)+$/;

const LIB_DIR = __dirname;

function quotedStrings(expression: string): string[] {
    return [...expression.matchAll(/'([^']*)'/g)].map((match) => match[1]);
}

/** The text of a block like `@if (...)`, from the open parenthesis to its match. */
function removeControlFlow(html: string, found: string[]): string {
    let result = '';
    let index = 0;
    const pattern = /@(?:if|for|switch|case|else if)\s*\(/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
        result += html.slice(index, match.index);
        let depth = 1;
        let end = match.index + match[0].length;
        while (end < html.length && depth > 0) {
            depth += html[end] === '(' ? 1 : html[end] === ')' ? -1 : 0;
            end++;
        }
        found.push(...quotedStrings(html.slice(match.index, end)));
        index = end;
        pattern.lastIndex = end;
    }
    return result + html.slice(index);
}

/** The texts of an inline template: text nodes, text attributes and string literals in bindings. */
function templateStrings(html: string): string[] {
    const found: string[] = [];
    let rest = html.replace(/\{\{([\s\S]*?)\}\}/g, (_all, expression: string) => {
        found.push(...quotedStrings(expression));
        return ' ';
    });
    rest = rest.replace(/([[(*]*[\w.@-]+[\])]*)="([^"]*)"/g, (_all, name: string, value: string) => {
        if (/^[[(*]/.test(name)) {
            found.push(...quotedStrings(value));
        } else if (TEXT_ATTRIBUTES.has(name.toLowerCase())) {
            found.push(value);
        }
        return ' ';
    });
    rest = removeControlFlow(rest, found);
    rest = rest.replace(/<\/?[\w-]+/g, ' ').replace(/\/?>/g, ' ').replace(/@(else|empty|default)\b|[{}]/g, ' ');
    found.push(...rest.split('\n').map((line) => line.trim()));
    return found;
}

/**
 * Regex literals, comments, skipped parts and string literals of TypeScript source, in source order. The skipped
 * parts are import and export statements, the `selector` and `styles` properties and `LogError` calls.
 */
const SOURCE_TOKEN = new RegExp(
    [
        String.raw`(?<=(?:^|[(,=:[!&|?{};]|\breturn)\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*`,
        String.raw`\/\/[^\n]*`,
        String.raw`\/\*[\s\S]*?\*\/`,
        String.raw`^\s*(?:import|export)\b[^;]*?\bfrom\s*'[^']*';?`,
        String.raw`\bselector:\s*'[^']*'`,
        String.raw`\bstyles:\s*\[(?:\s*(?:\w+|\`[^\`]*\`)\s*,?)*\s*\]`,
        String.raw`\bLogError\((?:'(?:\\.|[^'\\])*'|[^()']|\([^()]*\))*\)`,
        String.raw`(?<template>\btemplate:\s*\`[^\`]*\`)`,
        String.raw`'(?<single>(?:\\.|[^'\\\n])*)'`,
        String.raw`"(?<double>(?:\\.|[^"\\\n])*)"`,
        String.raw`\`(?<backtick>(?:\\.|\$\{[^}]*\}|[^\`\\])*)\``,
    ].join('|'),
    'gm',
);

/** The literal parts of a template literal body, and the strings inside its `${...}` parts. */
function backtickStrings(body: string): string[] {
    const found: string[] = [];
    const literalParts = body.replace(/\$\{([^}]*)\}/g, (_all, expression: string) => {
        found.push(...stringsIn(expression));
        return '\n';
    });
    return [...literalParts.split('\n'), ...found];
}

/** The string literals of TypeScript source, with the texts of inline templates. */
function stringsIn(code: string): string[] {
    const found: string[] = [];
    for (const match of code.matchAll(SOURCE_TOKEN)) {
        const groups = match.groups ?? {};
        if (groups.template !== undefined) {
            found.push(...templateStrings(groups.template.slice(groups.template.indexOf('`') + 1, -1)));
        } else if (groups.single !== undefined || groups.double !== undefined) {
            found.push(groups.single ?? groups.double);
        } else if (groups.backtick !== undefined) {
            found.push(...backtickStrings(groups.backtick));
        }
    }
    return found;
}

function sourceStrings(file: string): string[] {
    return stringsIn(readFileSync(file, 'utf8'));
}

/** The strings of `src/lib` that users can see. */
function userVisibleStrings(): string[] {
    return readdirSync(LIB_DIR)
        .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
        .flatMap((name) => sourceStrings(join(LIB_DIR, name)))
        .map((text) => text.trim())
        .filter((text) => text.length > 0 && !KEBAB_ID.test(text) && !INTERNAL_KEY.test(text) && !MEMBER_NAME.test(text));
}

describe('the words that users see', () => {
    it('reads a string after a regex literal that has //', () => {
        const code = "const url = /^https?:\\/\\//i.test(value) ? 'Bot text' : '';";
        expect(stringsIn(code)).toContain('Bot text');
    });

    it('finds the texts of the templates', () => {
        expect(userVisibleStrings()).toContain('Check login');
    });

    it('shows no "bot" or "publish" word to users', () => {
        const hits = userVisibleStrings().filter((text) => /\bbots?\b|\bpublish/i.test(text.replace(ALLOWED_PRODUCT_TERMS, '')));
        expect(hits).toEqual([]);
    });
});
