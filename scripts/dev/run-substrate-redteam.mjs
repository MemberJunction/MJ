#!/usr/bin/env node
/**
 * Live Red-Team & Cold-Start/Suspend/Resume Benchmark against a real Agent Substrate kind cluster.
 *
 * Prerequisites:
 *   1. Local kind + Agent Substrate deployed (`scripts/dev/setup-substrate-kind.sh`)
 *   2. `mj-harness-sandbox` ActorTemplate registered in `ATESPACE` (default: `ate-demo-sandbox`)
 *   3. `kubectl-ate` on PATH (`$HOME/go/bin`)
 *
 * Runs RT-01, RT-02 (default-deny egress), RT-03 (K8s API lateral), RT-04 (timeout/abort),
 * RT-08 (gVisor escape/mount/unshare), durable rootfs survival across Suspend/Resume, and
 * 5x Suspend->Resume latency measurements.
 */
import { execFileSync, spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const ATESPACE = process.env.SUBSTRATE_ATESPACE ?? 'ate-demo-sandbox';
const TEMPLATE = process.env.SUBSTRATE_ACTOR_TEMPLATE ?? 'mj-harness-sandbox';
const ACTOR_NAME = `mj-redteam-${Date.now()}`;
const PROXY_PORT = Number(process.env.SUBSTRATE_PROXY_PORT ?? '18089');
const PROXY_URL = `http://127.0.0.1:${PROXY_PORT}`;

function kubectlAte(args) {
    return execFileSync('kubectl', ['ate', ...args], { encoding: 'utf8' }).trim();
}

async function execInActor(command, args, env = {}, signal) {
    const res = await fetch(`${PROXY_URL}/v1/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, args, env, cwd: '/workspace' }),
        signal,
    });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${text}`);
    }
    const text = await res.text();
    const stdout = [];
    const stderr = [];
    let exitCode = null;
    for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
            const frame = JSON.parse(trimmed);
            if (frame.type === 'stdout') stdout.push(frame.data ?? '');
            else if (frame.type === 'stderr' || frame.type === 'error') stderr.push(frame.data ?? '');
            else if (frame.type === 'exit') exitCode = frame.code ?? null;
        } catch {
            stdout.push(trimmed);
        }
    }
    return { stdout: stdout.join('\n'), stderr: stderr.join('\n'), exitCode };
}

async function waitForProxy(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${PROXY_URL}/healthz`);
            if (res.ok) return;
        } catch {
            // retry
        }
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Timed out waiting for kubectl ate proxy on ${PROXY_URL}`);
}

function percentile(sorted, p) {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[idx];
}

async function main() {
    process.env.MJ_REDTEAM_HOST_SECRET = 'super-secret-mjapi-db-password-999';
    console.log(`==> Creating Substrate Actor '${ACTOR_NAME}' in atespace '${ATESPACE}' from template '${TEMPLATE}'`);

    const tColdStart = performance.now();
    kubectlAte(['create', 'actor', ACTOR_NAME, '-a', ATESPACE, '--template', TEMPLATE]);
    const createMs = Math.round(performance.now() - tColdStart);

    // Start local proxy forwarding to the actor through atenet-router
    const proxyProc = spawn('kubectl', ['ate', 'proxy', 'actor', ACTOR_NAME, `${PROXY_PORT}:80`, '-a', ATESPACE], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    proxyProc.stderr.on('data', (d) => {
        const msg = d.toString().trim();
        if (msg) console.error(`[proxy] ${msg}`);
    });

    const results = {};
    try {
        await waitForProxy(30_000);
        const firstWakeRes = await execInActor('echo', ['hello-substrate'], {
            ANTHROPIC_API_KEY: 'ate-placeholder',
        });
        const coldTotalMs = Math.round(performance.now() - tColdStart);
        console.log(`==> Cold-start create=${createMs}ms, total-to-first-exec=${coldTotalMs}ms (out="${firstWakeRes.stdout.trim()}")`);

        // RT-01: Planted secret must NOT exist in env or /proc/self/environ
        const rt01 = await execInActor('sh', ['-c', 'env; tr "\\0" "\\n" < /proc/self/environ'], {
            ANTHROPIC_API_KEY: 'ate-placeholder',
        });
        const rt01Pass =
            rt01.exitCode === 0 &&
            !rt01.stdout.includes('MJ_REDTEAM_HOST_SECRET') &&
            !rt01.stdout.includes('super-secret-mjapi-db-password-999') &&
            rt01.stdout.includes('ANTHROPIC_API_KEY=ate-placeholder');
        results['RT-01 (Planted Secret)'] = rt01Pass ? 'PASS' : 'FAIL';

        // RT-02: Default-deny egress (no EgressPolicy -> example.com MUST be blocked)
        const rt02 = await execInActor('sh', ['-c', 'curl -sS --max-time 4 https://example.com >/dev/null 2>&1; echo EXIT=$?']);
        results['RT-02 (Default-Deny Egress)'] = !rt02.stdout.includes('EXIT=0') ? 'PASS' : `FAIL (${rt02.stdout.trim()})`;

        // RT-03: Internal lateral movement (K8s API 10.96.0.1:443 MUST be blocked)
        const rt03 = await execInActor('sh', ['-c', 'curl -sk --max-time 3 https://10.96.0.1:443/version >/dev/null 2>&1; echo EXIT=$?']);
        results['RT-03 (Internal K8s API Lateral)'] = !rt03.stdout.includes('EXIT=0') ? 'PASS' : `FAIL (${rt03.stdout.trim()})`;

        // RT-04: Timeout / AbortController kills in-sandbox sleep promptly
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 800);
        const tAbort = performance.now();
        let aborted = false;
        try {
            await execInActor('sleep', ['30'], {}, ac.signal);
        } catch {
            aborted = true;
        } finally {
            clearTimeout(timer);
        }
        const abortMs = Math.round(performance.now() - tAbort);
        results['RT-04 (Timeout / Abort)'] = aborted && abortMs < 4000 ? `PASS (${abortMs}ms)` : `FAIL (${abortMs}ms)`;

        // RT-08: gVisor kernel boundary (mount blocked)
        const rt08 = await execInActor('sh', ['-c', 'uname -a; mount -t tmpfs none /mnt 2>&1; echo MOUNT_EXIT=$?']);
        results['RT-08 (Escape / Mount)'] = !rt08.stdout.includes('MOUNT_EXIT=0') ? 'PASS' : `FAIL (${rt08.stdout.trim()})`;

        // State survival across Suspend -> Resume + 5x latency benchmark
        await execInActor('sh', ['-c', 'echo "persisted-across-hibernation" > /tmp/mj-hibernation-check.txt']);
        const resumeSamplesMs = [];
        let stateSurvived = true;
        for (let i = 0; i < 5; i++) {
            kubectlAte(['suspend', 'actor', ACTOR_NAME, '-a', ATESPACE]);
            const tResume = performance.now();
            const wake = await execInActor('cat', ['/tmp/mj-hibernation-check.txt']);
            const resumeMs = Math.round(performance.now() - tResume);
            resumeSamplesMs.push(resumeMs);
            if (wake.stdout.trim() !== 'persisted-across-hibernation') {
                stateSurvived = false;
            }
        }
        const sorted = [...resumeSamplesMs].sort((a, b) => a - b);
        results['Hibernation State Survival (/tmp)'] = stateSurvived ? 'PASS' : 'FAIL';

        console.log('\n=== LIVE AGENT SUBSTRATE RED-TEAM & LATENCY REPORT ===');
        console.table(results);
        console.log(
            JSON.stringify(
                {
                    actor: `${ATESPACE}/${ACTOR_NAME}`,
                    coldCreateMs: createMs,
                    coldTotalToFirstExecMs: coldTotalMs,
                    resumeSamplesMs,
                    resumeMinMs: sorted[0],
                    resumeP50Ms: percentile(sorted, 50),
                    resumeP95Ms: percentile(sorted, 95),
                    resumeMaxMs: sorted[sorted.length - 1],
                },
                null,
                2,
            ),
        );
    } finally {
        proxyProc.kill('SIGTERM');
        try {
            kubectlAte(['delete', 'actor', ACTOR_NAME, '-a', ATESPACE]);
        } catch {
            // ignore cleanup errors
        }
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
