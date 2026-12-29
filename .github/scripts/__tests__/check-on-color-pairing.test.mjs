/**
 * Suite for the on-color pairing gate (check-on-color-pairing.sh, MJ#3372).
 *
 * Each case writes a stylesheet to a temp dir and runs the real script on it with `--file`, so
 * the assertions cover the shipped perl detector rather than a copy of it.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'check-on-color-pairing.sh');

let dir;
let counter = 0;

beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'on-color-pairing-'));
});

afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
});

/** Runs the gate on `css` and returns the exit status and the offending line numbers it printed. */
function check(css, ext = 'css') {
    counter += 1;
    const file = join(dir, `case-${counter}.${ext}`);
    writeFileSync(file, css);
    const result = spawnSync('bash', [SCRIPT, '--file', file], { encoding: 'utf8' });
    const flagged = result.stdout
        .split('\n')
        .map((line) => line.match(/:(\d+): /))
        .filter((match) => match !== null)
        .map((match) => Number(match[1]));
    return { status: result.status, flagged, stderr: result.stderr };
}

/** Runs the gate once over several files (repeated --file) and returns stdout. */
function checkMany(sources) {
    const args = [SCRIPT];
    for (const [css, ext] of sources) {
        counter += 1;
        const file = join(dir, `case-${counter}.${ext}`);
        writeFileSync(file, css);
        args.push('--file', file);
    }
    return spawnSync('bash', args, { encoding: 'utf8' });
}

describe('labels on solid status fills', () => {
    it('fails --mj-text-inverse on a solid status fill', () => {
        const { status, flagged } = check('.a {\n  background: var(--mj-status-success);\n  color: var(--mj-text-inverse);\n}\n');
        expect(status).toBe(1);
        expect(flagged).toEqual([3]);
    });

    it('fails --mj-text-inverse with a fallback and background-color', () => {
        expect(check('.a { background-color: var(--mj-status-error); color: var(--mj-text-inverse, #fff); }\n').status).toBe(1);
    });

    it('fails --mj-brand-on-primary on a solid status fill (paired with a different fill)', () => {
        expect(check('.a {\n  background: var(--mj-status-warning);\n  color: var(--mj-brand-on-primary);\n}\n').flagged).toEqual([3]);
    });

    it('fails an inline style in a component template', () => {
        const ts = 'const html = `<span style="background-color: var(--mj-status-info); color: var(--mj-text-inverse);">x</span>`;\n';
        expect(check(ts, 'ts').status).toBe(1);
    });

    it('passes the paired on-color', () => {
        const { status } = check('.a { background: var(--mj-status-error); color: var(--mj-status-on-error); }\n');
        expect(status).toBe(0);
    });

    it('passes --mj-text-inverse on a status TINT or text token (not a solid fill)', () => {
        expect(check('.a { background: var(--mj-status-error-bg); color: var(--mj-text-inverse); }\n').status).toBe(0);
        expect(check('.a { background: var(--mj-status-error-text); color: var(--mj-text-inverse); }\n').status).toBe(0);
    });

    it('passes --mj-text-inverse on brand-primary (it is legible there in both themes)', () => {
        expect(check('.a { background: var(--mj-brand-primary); color: var(--mj-text-inverse); }\n').status).toBe(0);
    });

    it('ignores a pairing quoted inside a comment', () => {
        expect(check('/* .a { background: var(--mj-status-error); color: var(--mj-text-inverse); } */\n').status).toBe(0);
    });

    it('fails a status fill that carries a var() fallback', () => {
        expect(check('.a { background: var(--mj-status-error, #ef4444); color: var(--mj-text-inverse, #ffffff); }\n').status).toBe(1);
    });

    it('fails a literal white label on a solid status fill', () => {
        expect(check('.a {\n  background: var(--mj-status-success);\n  color: white;\n}\n').flagged).toEqual([3]);
        expect(check('.a { background: var(--mj-status-success); color: #fff; }\n').status).toBe(1);
        expect(check('.a { background: var(--mj-status-success); color: var(--mj-color-neutral-0); }\n').status).toBe(1);
    });

    it('checks an SCSS parent whose fill and label sit beside a nested rule', () => {
        const scss = '.a {\n  background: var(--mj-status-error);\n  color: var(--mj-text-inverse);\n  &:hover { opacity: 1; }\n}\n';
        expect(check(scss, 'scss').flagged).toEqual([3]);
    });

    it('does not lend a nested child its parent fill', () => {
        const scss = '.a {\n  background: var(--mj-status-error);\n  .b { color: var(--mj-text-inverse); }\n}\n';
        expect(check(scss, 'scss').status).toBe(0);
    });

    it('does not read a word that only starts with white as white', () => {
        expect(check('.a { background: var(--mj-status-success); color: whitesmoke; }\n').status).toBe(0);
    });
});

describe('labels on the brand fill', () => {
    it('fails a literal white label on brand-primary, -hover and -active (dark mode lifts the fill)', () => {
        expect(check('.a {\n  background: var(--mj-brand-primary);\n  color: white;\n}\n').flagged).toEqual([3]);
        expect(check('.a { background: var(--mj-brand-primary-hover, #0060a0); color: #fff; }\n').status).toBe(1);
        expect(check('.a { background-color: var(--mj-brand-primary-active); color: #ffffff; }\n').status).toBe(1);
    });

    it('passes --mj-brand-on-primary on the brand fill', () => {
        expect(check('.a { background: var(--mj-brand-primary); color: var(--mj-brand-on-primary); }\n').status).toBe(0);
    });

    it('passes white on a brand tint (not the solid fill)', () => {
        expect(check('.a { background: var(--mj-brand-primary-light); color: white; }\n').status).toBe(0);
    });
});

describe('review round 1 (PR #7259): shapes the first gate missed', () => {
    it('checks inline styles in .html templates', () => {
        const html = '<span style="background: var(--mj-status-info); color: var(--mj-text-inverse)">x</span>\n';
        expect(check(html, 'html').status).toBe(1);
        expect(check('<i style="background:var(--mj-brand-primary);color:#fff">x</i>\n', 'html').status).toBe(1);
    });

    it('checks single-quoted style attributes', () => {
        const ts = "const html = `<span style='background: var(--mj-status-error); color: var(--mj-text-inverse)'>x</span>`;\n";
        expect(check(ts, 'ts').status).toBe(1);
    });

    it('fails a fixed or inverse label on a --mj-status-*-hover fill', () => {
        expect(check('.a { background: var(--mj-status-success-hover); color: white; }\n').status).toBe(1);
        expect(check('.a { background: var(--mj-status-error-hover); color: var(--mj-text-inverse); }\n').status).toBe(1);
    });

    it('fails a gradient that uses a solid status fill', () => {
        const css = '.a { background: linear-gradient(135deg, var(--mj-status-success) 0%, var(--mj-status-success-hover) 100%); color: var(--mj-text-inverse); }\n';
        expect(check(css).status).toBe(1);
    });

    it('fails a status fill reached through a nested var() fallback', () => {
        expect(check('.a { background: var(--x-bg, var(--mj-status-error)); color: var(--mj-text-inverse); }\n').status).toBe(1);
    });

    it('treats rgb(255, 255, 255) as a fixed white label', () => {
        expect(check('.a { background: var(--mj-status-success); color: rgb(255, 255, 255); }\n').status).toBe(1);
        expect(check('.a { background: var(--mj-brand-primary); color: rgba(255,255,255,1); }\n').status).toBe(1);
    });

    it('ignores // line comments in .scss and .ts', () => {
        const scss = '// .a { background: var(--mj-status-success); color: var(--mj-text-inverse); }\n.b { color: red; }\n';
        expect(check(scss, 'scss').status).toBe(0);
        expect(check('  // style="background: var(--mj-status-error); color: white"\nconst x = 1;\n', 'ts').status).toBe(0);
    });

    it('still reads a url with // as code, not a comment', () => {
        const css = '.a { background: var(--mj-status-success) url(https://x.test/a.png); color: white; }\n';
        expect(check(css).status).toBe(1);
    });

    it('names the brand on-color, not the status one, when a brand fill fails', () => {
        const { status, stderr } = check('.a { background: var(--mj-brand-primary); color: white; }\n');
        expect(status).toBe(1);
        expect(stderr).toContain('--mj-brand-on-primary');
        expect(stderr).not.toContain('solid --mj-status-* fill');
    });

    it('fails a hover/press that darkens a brand or status fill with black', () => {
        expect(check('.a:hover { background: color-mix(in srgb, var(--mj-brand-primary) 85%, black); }\n').status).toBe(1);
        expect(check('.a { &:active { background-color: color-mix(in srgb, var(--mj-status-error) 80%, #000); } }\n', 'scss').status).toBe(1);
        expect(check('.a { background: color-mix(in srgb, var(--mj-brand-primary) 88%, black); color: var(--mj-text-inverse); }\n').status).toBe(1);
    });

    it('passes a darkened fill with no label and no interactive state (a chart tile)', () => {
        expect(check('.tile-1 { background: color-mix(in srgb, var(--mj-brand-primary) 90%, black); }\n').status).toBe(0);
    });

    it('checks every --file in one run', () => {
        const r = checkMany([
            ['.a { background: var(--mj-status-success); color: white; }\n', 'css'],
            ['.b { background: var(--mj-status-error); color: var(--mj-status-on-error); }\n', 'css'],
            ['<b style="background: var(--mj-status-warning); color: white">x</b>\n', 'html'],
        ]);
        expect(r.status).toBe(1);
        expect(r.stdout.match(/case-\d+\.(css|html):\d+:/g)).toHaveLength(2);
    });
});
