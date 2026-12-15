import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Consumers read the bootstrap registrations. Keep the existing serial order
// within and across phases unless the caller explicitly enables concurrency.
const phases = [
    ['server-bootstrap', 'server-bootstrap-lite', 'ng-bootstrap', 'ng-bootstrap-lite'],
    ['api', 'explorer', 'a2a-server', 'mcp-server', 'codegen-api'],
];

function runScript(script) {
    return new Promise((resolve, reject) => {
        const child = spawn('pnpm', ['run', script], { stdio: 'inherit', shell: process.platform === 'win32' });
        child.once('error', reject);
        child.once('close', (code, signal) => {
            if (code === 0) resolve();
            else reject(Object.assign(new Error(`${script} failed (${signal ?? code})`), { exitCode: code ?? 1 }));
        });
    });
}

export async function runManifests(concurrency = '1', run = runScript) {
    const limit = Number(concurrency);
    if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new Error('MJ_CI_MANIFEST_CONCURRENCY must be a positive integer');
    }
    for (const phase of phases) {
        const pending = [...phase];
        const failures = [];
        async function worker() {
            while (pending.length && !failures.length) {
                try {
                    await run(`mj:manifest:${pending.shift()}`);
                } catch (error) {
                    failures.push(error);
                }
            }
        }
        // Stop assigning work on first failure, but let active writers finish.
        await Promise.all(Array.from({ length: Math.min(limit, phase.length) }, worker));
        if (failures.length) throw failures[0];
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    try {
        await runManifests(process.env.MJ_CI_MANIFEST_CONCURRENCY);
    } catch (error) {
        console.error(error.message);
        process.exitCode = error.exitCode ?? 1;
    }
}
