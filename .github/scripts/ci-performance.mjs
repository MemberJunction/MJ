/**
 * Compare like-for-like pushes using only Actions timestamps. Never download job
 * logs or build artifacts. Can also run locally with a signed-in GitHub CLI.
 */
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

// Three observations suppress a single bad runner. Five prior ones give an
// independent median. Bound the search when job layouts have recently changed.
const RECENT = 3;
const BASELINE = 5;
const SEARCH_LIMIT = 20;

// Both thresholds must be met. A minute is material against a 15-minute goal.
// Runner time is an aggregate, so ignore changes smaller than five runner-minutes.
const MIN_RELATIVE = 0.2;
const MIN_SECONDS = 60;
const MIN_RUNNER_SECONDS = 300;
const phases = [
    ['Unit build', /^Build$/, 'Build'],
    ['Slowest unit test step', /^Unit tests \(shard /, 'Run unit tests'],
    ['Slowest SQL Server test step', /^SQL Server deterministic \(\d+\)$/, 'Run integration tier (mj test)'],
    ['SQL client tests', /^SQL Server deterministic \(client\)$/, 'Run integration tier (mj test)'],
    ['SQL restore and migration', /^SQL Server deterministic \(/, 'Restore SQL Server DB snapshot and migrate'],
    ['PostgreSQL tests', /^Integration \(PostgreSQL, deterministic\)$/, 'Run integration tier (mj test)'],
];

function seconds(start, end) {
    const time = (Date.parse(end) - Date.parse(start)) / 1000;
    if (!Number.isFinite(time) || time < 0) throw new Error('Missing or reversed Actions timestamps');
    return time;
}

export function measure(run, page) {
    // Do not silently count a partial page as a faster run.
    if (page.total_count !== page.jobs.length) throw new Error('Incomplete Actions job list');
    const jobs = page.jobs.filter(job => job.conclusion !== 'skipped');
    if (!jobs.length || jobs.some(job => job.conclusion !== 'success')) return null;
    const metrics = {
        'Workflow elapsed': seconds(run.created_at, run.updated_at),
        'Runner time': jobs.reduce((sum, job) => sum + seconds(job.started_at, job.completed_at), 0),
    };
    for (const [label, lane, stepName] of phases) {
        const group = jobs.filter(job => lane.test(job.name));
        const steps = group.map(job => job.steps?.find(step => step.name === stepName && step.conclusion === 'success'));
        // If a step was skipped or renamed, withhold that metric rather than
        // treating it as zero or reporting the fastest subset of the matrix.
        if (steps.length && steps.every(Boolean)) {
            metrics[label] = Math.max(...steps.map(step => seconds(step.started_at, step.completed_at)));
        }
    }
    return {
        id: run.id,
        shape: JSON.stringify(jobs.map(job => job.name).sort()),
        metrics,
    };
}

// Both fixed windows have odd size.
const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];

export function compare(samples) {
    if (samples.length < RECENT + BASELINE) return [];
    const window = samples.slice(0, RECENT + BASELINE);
    return Object.keys(window[0].metrics).flatMap(label => {
        const points = window.map(sample => sample.metrics[label]);
        if (!points.every(Number.isFinite)) return [];
        const recent = median(points.slice(0, RECENT));
        const prior = median(points.slice(RECENT));
        const change = recent - prior;
        const floor = label === 'Runner time' ? MIN_RUNNER_SECONDS : MIN_SECONDS;
        return [{ label, recent, prior, change, flag: change >= floor && change >= MIN_RELATIVE * prior }];
    });
}

export async function collect(workflow, get) {
    const query = 'branch=next&event=push&status=success&per_page=' + SEARCH_LIMIT;
    const { workflow_runs: runs } = await get('workflows/' + workflow + '/runs?' + query);
    const samples = [];
    const used = new Set();
    // API run lists are ordered by creation. Match against the newest usable
    // layout, even if an older, different layout has more observations.
    for (const run of runs) {
        if (run.event !== 'push' || run.head_branch !== 'next' || run.run_attempt !== 1 ||
            run.conclusion !== 'success' || used.has(run.id)) continue;
        used.add(run.id);
        const page = await get('runs/' + run.id + '/attempts/1/jobs?per_page=100');
        const sample = measure(run, page);
        if (!sample || (samples.length && sample.shape !== samples[0].shape)) continue;
        samples.push(sample);
        if (samples.length === RECENT + BASELINE) break;
    }
    return samples;
}

function display(label, seconds) {
    return label === 'Runner time' ? (seconds / 60).toFixed(1) + ' min' : seconds + 's';
}

export function report(name, samples, repoUrl) {
    const rows = compare(samples);
    const lines = ['## ' + name, ''];
    if (rows.length) {
        lines.push('| Metric | Last 3 | Prior 5 | Change |', '|---|---:|---:|---:|');
        for (const { label, recent, prior, change, flag } of rows) {
            const delta = (change > 0 ? '+' : '') + display(label, change);
            lines.push('| ' + label + ' | ' + display(label, recent) + ' | ' + display(label, prior) +
                ' | ' + (flag ? '**Review ' + delta + '**' : delta) + ' |');
        }
    } else {
        lines.push('Waiting for comparable runs (' + samples.length + ' of ' + (RECENT + BASELINE) + ').');
    }
    if (samples.length) {
        const links = samples.map(({ id }) => '[#' + id + '](' + repoUrl + '/actions/runs/' + id + ')');
        lines.push('', 'Newest first · ' + links.join(' · '));
    }
    return { markdown: lines.join('\n'), flags: rows.filter(row => row.flag).map(row => row.label) };
}

async function main() {
    const run = promisify(execFile);
    const cli = async args => (await run('gh', args, { maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
    const repo = process.env.GITHUB_REPOSITORY || await cli(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
    const repoUrl = (process.env.GITHUB_SERVER_URL || 'https://github.com') + '/' + repo;
    const get = async path => JSON.parse(await cli(['api', 'repos/' + repo + '/actions/' + path]));
    const lines = [
        '# CI performance on next',
        'Medians of successful first-attempt pushes with the same active jobs. Runner time sums job durations. ' +
        'Review a rise of at least 20% and 60 seconds (five minutes for runner time). ' +
        'Changes in cache hits and runner speed can also move these numbers.',
    ];
    const reports = await Promise.all([['Units', 'test.yml'], ['Integration', 'integration.yml']].map(async ([name, workflow]) => {
        const result = report(name, await collect(workflow, get), repoUrl);
        if (result.flags.length) console.log('::warning::' + name + ' timing increase in ' + result.flags.join(', '));
        return result.markdown;
    }));
    const summary = [...lines, ...reports].join('\n\n') + '\n';
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    else console.log(summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
