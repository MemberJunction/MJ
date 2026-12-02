#!/usr/bin/env node
/**
 * Helper of run-target.sh.
 *
 *   plan    --repo <dir> --target next|edge|lts   prints: ref, project, strict, on one line
 *   overlay --repo <dir> --target <t>             prints the compose file with the host ports
 *   record  --out <file> --target <t> --ref <r> --commit <c> --project <p>
 *           [--script-run <id>] [--script-exit <n>] [--llm-exit <n>]   writes the record of a run
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { PortsOverlay, TargetPlan } from './lib/target.mjs';

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
        repo: { type: 'string' }, target: { type: 'string' }, out: { type: 'string' }, ref: { type: 'string' },
        commit: { type: 'string' }, project: { type: 'string' }, 'script-run': { type: 'string' },
        'script-exit': { type: 'string' }, 'llm-exit': { type: 'string' },
    },
});

function gitLines(repo, args) {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).split('\n').map((line) => line.trim()).filter(Boolean);
}

function planOf(repo, target) {
    return TargetPlan(target, {
        Tags: gitLines(repo, ['tag', '-l', 'v*-edge.*']),
        Branches: gitLines(repo, ['branch', '-r', '--format=%(refname:short)']),
    });
}

function exitCode(text) {
    return text === undefined || text === '' ? null : Number(text);
}

try {
    const command = positionals[0];
    if (command === 'plan') {
        const plan = planOf(values.repo, values.target);
        console.log(`${plan.Ref} ${plan.Project} ${plan.Strict}`);
    } else if (command === 'overlay') {
        process.stdout.write(PortsOverlay(planOf(values.repo, values.target).Ports));
    } else if (command === 'record') {
        const record = {
            Target: values.target, Ref: values.ref, Commit: values.commit, Project: values.project,
            ScriptLaneRun: values['script-run'] || null, ScriptLaneExit: exitCode(values['script-exit']), LlmLaneExit: exitCode(values['llm-exit']),
        };
        mkdirSync(dirname(values.out), { recursive: true });
        writeFileSync(values.out, `${JSON.stringify(record, null, 2)}\n`);
    } else {
        throw new Error('Usage: run-target.mjs plan|overlay|record');
    }
} catch (error) {
    console.error(`run-target: ${error.message}`);
    process.exit(2);
}
