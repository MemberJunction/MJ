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
    return { status: result.status, flagged };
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
