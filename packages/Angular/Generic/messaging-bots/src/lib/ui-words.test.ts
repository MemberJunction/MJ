import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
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

function isSkipped(node: ts.Node): boolean {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node)) {
        return true;
    }
    if (ts.isPropertyAssignment(node) && ['selector', 'styles'].includes(node.name.getText())) {
        return true;
    }
    return ts.isCallExpression(node) && node.expression.getText() === 'LogError';
}

function sourceStrings(file: string): string[] {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
        if (isSkipped(node)) {
            return;
        }
        if (ts.isPropertyAssignment(node) && node.name.getText() === 'template' && ts.isNoSubstitutionTemplateLiteral(node.initializer)) {
            found.push(...templateStrings(node.initializer.text));
            return;
        }
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            found.push(node.text);
        } else if (ts.isTemplateExpression(node)) {
            found.push(node.head.text, ...node.templateSpans.map((span) => span.literal.text));
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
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
    it('finds the texts of the templates', () => {
        expect(userVisibleStrings()).toContain('Check login');
    });

    it('shows no "bot" or "publish" word to users', () => {
        const hits = userVisibleStrings().filter((text) => /\bbots?\b|\bpublish/i.test(text.replace(ALLOWED_PRODUCT_TERMS, '')));
        expect(hits).toEqual([]);
    });
});
