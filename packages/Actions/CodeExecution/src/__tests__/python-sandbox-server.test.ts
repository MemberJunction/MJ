import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const testScriptPath = path.resolve(__dirname, '../../docker/python-sandbox/test_server.py');

function hasPython3(): boolean {
    try {
        execFileSync('python3', ['--version'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
}

describe('Python sandbox kernel server (real HTTP + supervised worker)', () => {
    it.skipIf(!hasPython3())(
        'serializes concurrent requests without corruption, restores streams, and enforces server-side deadlines',
        () => {
            const output = execFileSync('python3', ['-m', 'unittest', '-v', testScriptPath], {
                encoding: 'utf8',
                stdio: 'pipe',
                timeout: 30_000,
            });
            // unittest prints summary to stderr; reaching here with exit code 0 proves all tests passed.
            expect(typeof output).toBe('string');
        },
        30_000,
    );
});
