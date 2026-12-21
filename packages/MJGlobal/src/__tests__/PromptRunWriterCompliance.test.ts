/**
 * AI Prompt Run writer compliance (source guard — MJ#7634)
 *
 * Server code must get every `MJ: AI Prompt Runs` entity it writes from
 * `GetPromptRunLogEntityObject` (`@memberjunction/ai-core-plus`), never from a bare
 * `GetEntityObject('MJ: AI Prompt Runs', contextUser)`.
 *
 * ## Why
 * Row-level security lets UI, Developer and Integration users read only the prompt runs that are
 * steps of their own agent runs (standalone runs stay hidden, D50), while their create filter
 * accepts any row with their own `UserID`. A prompt run saved as one of those users is inserted,
 * cannot be read back, and the save fails with "no rows returned"; a retry then hits the primary
 * key. `GetPromptRunLogEntityObject` builds the entity as the system user, so the platform's own
 * log row is always readable by its writer. A plain `GetEntityObject` call compiles, passes unit
 * tests that mock the provider, and only fails at runtime for a restricted user — so it is gated
 * here, in source.
 *
 * ## Allowed exceptions
 * Mark a call with `// prompt-run-writer-ok: <reason>` on the call line or the line directly
 * above it when it deliberately uses the user it is given. Three cases qualify: a load that SHOWS a
 * run to a user (it must run as that user, so the read filter applies), a load of a run by an ID the
 * caller supplied (it must run as the caller, so permissions and RLS refuse a run the caller does not
 * own), and code inside a prompt run's own entity class that reuses the identity the run was built with.
 *
 * Not scanned: `Angular/` (browser code has no system user, so the helper would return the
 * context user anyway), the integration-test packages under `TestingFramework/` (fixtures and rigs
 * that run as an administrator), and comments (a doc comment may quote the bare call as a
 * counterexample). The shipped `TestingFramework` packages (Engine, EngineBase, CLI) are scanned.
 *
 * Coverage limit: the scan matches the literal entity name inside a `GetEntityObject` call. A name
 * held in a constant, or an `entity_object` RunView whose rows are then saved, is not caught; none
 * exists in server code today, so review such code by hand.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const PACKAGES_ROOT = path.resolve(__dirname, '..', '..', '..'); // packages/

/** The one file allowed to call GetEntityObject('MJ: AI Prompt Runs') for writing. */
const WRITER_HELPER_PATH = 'AI/CorePlus/src/prompt-run-log-writer.ts';

const SKIPPED_PATH_PREFIXES: readonly string[] = [
    'Angular/',
    'TestingFramework/integration-test-suite/',
    'TestingFramework/testing-integration/',
];

const SKIPPED_DIR_NAMES = new Set(['node_modules', 'dist', 'generated', '__tests__', '__mocks__']);

const PROMPT_RUN_GET_ENTITY_OBJECT_PATTERN =
    /GetEntityObject\s*(?:<[^>()]*>)?\s*\(\s*['"`]MJ: AI Prompt Runs['"`]/g;

const ALLOW_COMMENT_PATTERN = /\/\/\s*prompt-run-writer-ok:\s*\S/;

interface Violation {
    file: string;
    line: number;
    content: string;
}

function walkTsFiles(dir: string, out: string[]): void {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
        throw new Error(`PromptRunWriterCompliance: cannot read directory ${dir}: ${(e as Error).message}`);
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!SKIPPED_DIR_NAMES.has(entry.name)) {
                walkTsFiles(full, out);
            }
        } else if (
            entry.isFile() &&
            full.endsWith('.ts') &&
            !full.endsWith('.d.ts') &&
            !full.endsWith('.test.ts') &&
            !full.endsWith('.spec.ts')
        ) {
            out.push(full);
        }
    }
}

/**
 * Replaces `/* … *\/` block comments and comment-only `//` lines with spaces, keeping every newline,
 * so a match's line number still points at the original source.
 */
function blankOutComments(content: string): string {
    const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ');
    return content.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/^[ \t]*\/\/.*$/gm, blank);
}

/** Finds the bare `GetEntityObject('MJ: AI Prompt Runs', …)` calls in one file's source text. */
export function FindPromptRunWriterViolations(relPath: string, content: string): Violation[] {
    if (relPath === WRITER_HELPER_PATH || SKIPPED_PATH_PREFIXES.some((p) => relPath.startsWith(p))) {
        return [];
    }
    const lines = content.split(/\r?\n/);
    const violations: Violation[] = [];
    for (const match of blankOutComments(content).matchAll(PROMPT_RUN_GET_ENTITY_OBJECT_PATTERN)) {
        const lineIndex = content.slice(0, match.index).split(/\r?\n/).length - 1;
        const line = lines[lineIndex] ?? '';
        const prevLine = lineIndex > 0 ? lines[lineIndex - 1] : '';
        if (ALLOW_COMMENT_PATTERN.test(line) || ALLOW_COMMENT_PATTERN.test(prevLine)) {
            continue;
        }
        violations.push({ file: `packages/${relPath}`, line: lineIndex + 1, content: line.trim() });
    }
    return violations;
}

describe('AI Prompt Run writer compliance (MJ#7634)', () => {
    it('no server file builds an MJ: AI Prompt Runs entity with GetEntityObject outside GetPromptRunLogEntityObject', () => {
        const files: string[] = [];
        walkTsFiles(PACKAGES_ROOT, files);
        expect(files.length).toBeGreaterThan(100);
        expect(
            files.some((f) => f.split(path.sep).join('/').endsWith(WRITER_HELPER_PATH)),
            `The writer helper ${WRITER_HELPER_PATH} was not found: update WRITER_HELPER_PATH if it moved.`
        ).toBe(true);

        const violations: Violation[] = [];
        for (const absPath of files) {
            const relPath = path.relative(PACKAGES_ROOT, absPath).split(path.sep).join('/');
            violations.push(...FindPromptRunWriterViolations(relPath, fs.readFileSync(absPath, 'utf8')));
        }

        expect(
            violations,
            'Build MJ: AI Prompt Runs entities you write with GetPromptRunLogEntityObject ' +
                '(@memberjunction/ai-core-plus). A call that deliberately uses the given user (a load that ' +
                'shows a run to that user) may stay: mark it // prompt-run-writer-ok: <reason>.\n' +
                violations.map((v) => `  ${v.file}:${v.line}: ${v.content}`).join('\n')
        ).toEqual([]);
    });

    it('flags a bare call, with or without a type argument, and across a line break', () => {
        const sample = [
            "const a = await md.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', contextUser);",
            "const b = await provider.GetEntityObject('MJ: AI Prompt Runs', user);",
            'const c = await provider.GetEntityObject<MJAIPromptRunEntityExtended>(',
            "    'MJ: AI Prompt Runs',",
            '    contextUser',
            ');',
        ].join('\n');
        expect(FindPromptRunWriterViolations('AI/Agents/src/x.ts', sample).map((v) => v.line)).toEqual([1, 2, 3]);
    });

    it('accepts a marked read, the helper itself, and the skipped trees', () => {
        const marked = [
            '// prompt-run-writer-ok: shown to the user, so the read filter must apply',
            "const a = await md.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', contextUser);",
            "const b = await md.GetEntityObject('MJ: AI Prompt Runs', u); // prompt-run-writer-ok: same-line marker",
        ].join('\n');
        expect(FindPromptRunWriterViolations('AI/Agents/src/x.ts', marked)).toEqual([]);

        const bare = "const a = await md.GetEntityObject('MJ: AI Prompt Runs', u);";
        expect(FindPromptRunWriterViolations(WRITER_HELPER_PATH, bare)).toEqual([]);
        expect(FindPromptRunWriterViolations('Angular/Generic/x/src/y.ts', bare)).toEqual([]);
        expect(FindPromptRunWriterViolations('TestingFramework/integration-test-suite/src/y.ts', bare)).toEqual([]);
        expect(FindPromptRunWriterViolations('TestingFramework/testing-integration/src/y.ts', bare)).toEqual([]);
    });

    it('scans the shipped TestingFramework packages', () => {
        const bare = "const a = await md.GetEntityObject('MJ: AI Prompt Runs', u);";
        expect(FindPromptRunWriterViolations('TestingFramework/Engine/src/y.ts', bare)).toHaveLength(1);
        expect(FindPromptRunWriterViolations('TestingFramework/EngineBase/src/y.ts', bare)).toHaveLength(1);
        expect(FindPromptRunWriterViolations('TestingFramework/CLI/src/y.ts', bare)).toHaveLength(1);
    });

    it('ignores the bare call quoted in a comment, and keeps line numbers after a block comment', () => {
        const sample = [
            '/**',
            " * Never write `GetEntityObject('MJ: AI Prompt Runs', contextUser)` here.",
            ' */',
            "// e.g. md.GetEntityObject('MJ: AI Prompt Runs', u)",
            "const a = await md.GetEntityObject('MJ: AI Prompt Runs', u);",
        ].join('\n');
        expect(FindPromptRunWriterViolations('AI/Agents/src/x.ts', sample).map((v) => v.line)).toEqual([5]);
    });

    it('does not flag other entities', () => {
        const other = "const a = await md.GetEntityObject('MJ: AI Agent Runs', u);";
        expect(FindPromptRunWriterViolations('AI/Agents/src/x.ts', other)).toEqual([]);
    });
});
