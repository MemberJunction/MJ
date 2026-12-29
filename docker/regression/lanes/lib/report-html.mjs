/**
 * Builds the structured run report (`report.json`) and self-contained interactive dashboard
 * (`index.html`) for a collected regression results folder. Zero external dependencies — works
 * directly from an unzipped GitHub Actions artifact over `file://`.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { testIdOf } from '../../scripts/lib/test-names.cjs';
import { ReadCollected } from './collect.mjs';
import { ClassifyFailure, ExitMeaning, LaneCounts, OverallExit, TargetExit } from './summary.mjs';

export { ClassifyFailure };

function readTextIfExists(path) {
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function readJsonIfExists(path) {
    if (!existsSync(path)) return null;
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return null;
    }
}

function parseTsv(text) {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split('\t');
    return lines.slice(1).map((line) => {
        const cols = line.split('\t');
        const row = {};
        headers.forEach((h, i) => { row[h] = cols[i] ?? ''; });
        return row;
    });
}

function testNumberOf(name) {
    return testIdOf(name);
}

function extractStatus(reason) {
    const m = String(reason ?? '').match(/status:\s*([A-Za-z]+)/i);
    if (m) return m[1];
    if (/Impossible/i.test(String(reason ?? ''))) return 'Impossible';
    if (/TimeBudgetExceeded/i.test(String(reason ?? ''))) return 'TimeBudgetExceeded';
    return 'Failed';
}

function parseStepsMarkdown(text) {
    const out = { run1: [], run2: [] };
    let bucket = null;
    let current = null;
    for (const rawLine of String(text ?? '').split('\n')) {
        const line = rawLine.replace(/\r$/, '');
        if (/^##\s+Run\s+1\b/i.test(line)) { bucket = out.run1; current = null; continue; }
        if (/^##\s+Run\s+2\b/i.test(line)) { bucket = out.run2; current = null; continue; }
        if (!bucket) continue;
        const stepMatch = line.match(/^(\d+)\.\s+On\s+`([^`]*)`:\s*(.*)$/);
        if (stepMatch) {
            const actionStr = stepMatch[3].trim();
            current = {
                step: Number(stepMatch[1]),
                url: stepMatch[2],
                actions: actionStr && actionStr !== 'no action' ? [{ type: actionStr }] : [],
                reasoning: '',
            };
            bucket.push(current);
            continue;
        }
        const reasonMatch = line.match(/^\s+Reasoning:\s*(.*)$/);
        if (reasonMatch && current) {
            current.reasoning = reasonMatch[1].trim();
        }
    }
    return out;
}

function readRunScreenshots(rootDir, failDir, runKey, fallbackSteps = []) {
    const dir = join(failDir, 'screenshots', runKey);
    const stepsJson = existsSync(dir) ? (readJsonIfExists(join(dir, 'steps.json')) ?? []) : [];
    const stepsSource = stepsJson.length > 0 ? stepsJson : fallbackSteps;
    const byFile = new Map(stepsSource.filter((s) => s.file).map((s) => [s.file, s]));
    const byStep = new Map(stepsSource.map((s) => [Number(s.step), s]));
    const pngs = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.png')).sort() : [];
    const relBase = existsSync(dir) ? dir.slice(rootDir.length + 1).replace(/\\/g, '/') : '';

    if (pngs.length > 0) {
        return pngs.map((file, idx) => {
            const stepNum = Number(file.replace(/\D/g, '')) || idx + 1;
            const meta = byFile.get(file) ?? byStep.get(stepNum) ?? stepsSource[idx] ?? {};
            return {
                Step: meta.step ?? stepNum,
                File: file,
                ImagePath: `${relBase}/${file}`,
                Url: meta.url ?? '',
                Reasoning: meta.reasoning ?? '',
                Actions: Array.isArray(meta.actions) ? meta.actions : [],
            };
        });
    }
    return stepsSource.map((meta, idx) => ({
        Step: meta.step ?? idx + 1,
        File: meta.file ?? '',
        ImagePath: meta.file && relBase ? `${relBase}/${meta.file}` : '',
        Url: meta.url ?? '',
        Reasoning: meta.reasoning ?? '',
        Actions: Array.isArray(meta.actions) ? meta.actions : [],
    }));
}

function buildAllTests(scriptLane, llmLane) {
    const map = new Map();
    const set = (name, status, lane, detail = '') => {
        if (!name) return;
        map.set(name, { Name: name, Number: testNumberOf(name) ?? '', Status: status, Lane: lane, Detail: detail });
    };
    if (scriptLane) {
        for (const name of scriptLane.passed ?? []) set(name, 'Passed', 'script', 'Replay passed');
        for (const name of scriptLane.passedOnRetry ?? []) set(name, 'Passed (Retry)', 'script', 'Replay passed on retry');
        for (const entry of scriptLane.failedTwice ?? []) set(entry.name, 'Failed', 'script', entry.reason ?? '');
        for (const entry of scriptLane.notRun ?? []) set(entry.Test, 'Not Run', 'script', `${entry.App}: ${entry.Reason}`);
    }
    if (llmLane) {
        for (const name of llmLane.newScript ?? []) set(name, 'Renewed Script', 'llm', 'Passed in LLM lane and recorded new replay script');
        for (const name of llmLane.scriptKept ?? []) set(name, 'Passed (LLM)', 'llm', 'Passed in LLM lane; kept existing script');
        for (const entry of llmLane.passedNoScript ?? []) set(entry.name, 'Passed (No Script)', 'llm', entry.reason ?? '');
        for (const entry of llmLane.staleScript ?? []) set(entry.name, 'Passed (Stale Removed)', 'llm', entry.reason ?? '');
        for (const entry of llmLane.failedTwice ?? []) set(entry.name, 'Failed', 'llm', entry.reason ?? '');
        for (const entry of llmLane.notRun ?? []) set(entry.Test, 'Not Run', 'llm', `${entry.App}: ${entry.Reason}`);
    }
    return [...map.values()].sort((a, b) => a.Name.localeCompare(b.Name));
}

function readFailuresForTarget(rootDir, entry) {
    const laneKind = entry.LlmLane ? 'llm' : 'script';
    const lane = entry.LlmLane ?? entry.ScriptLane;
    const laneId = entry.LlmLane ? entry.Manifest?.LlmLaneRun : entry.Manifest?.ScriptLaneRun;
    if (!lane || !Array.isArray(lane.failedTwice)) return [];

    const failuresRoot = laneId ? join(rootDir, entry.Target, 'lanes', laneId, 'failures') : null;
    return lane.failedTwice.map((item) => {
        const number = testNumberOf(item.name);
        const failDir = failuresRoot && number && existsSync(join(failuresRoot, number))
            ? join(failuresRoot, number)
            : null;
        const testMeta = failDir ? readJsonIfExists(join(failDir, 'test.json')) : null;
        const browserErrors = failDir ? (readJsonIfExists(join(failDir, 'browser-errors.json')) ?? []) : [];
        const inspect = failDir ? readJsonIfExists(join(failDir, 'diag/inspect.json')) : null;
        const parsedStepsMd = failDir ? parseStepsMarkdown(readTextIfExists(join(failDir, 'steps.md'))) : { run1: [], run2: [] };
        const run1 = failDir ? readRunScreenshots(rootDir, failDir, 'run1', parsedStepsMd.run1) : [];
        const run2 = failDir ? readRunScreenshots(rootDir, failDir, 'run2', parsedStepsMd.run2) : [];
        const stepReasonings = [...run2, ...run1]
            .map((s) => s.Reasoning)
            .filter((r) => typeof r === 'string' && r.trim().length > 0)
            .slice(-4);
        const cluster = ClassifyFailure({ name: item.name, reason: item.reason, browserErrors, stepReasonings });

        const cleanErrors = browserErrors.map((stepErr) => ({
            step: stepErr.step,
            messages: (stepErr.messages ?? []).filter(
                (msg) => !/\[Auth\] Could not load the (provider catalog|login screen design)/i.test(msg),
            ),
        })).filter((stepErr) => stepErr.messages.length > 0);

        return {
            Name: item.name,
            Number: number ?? '',
            Lane: laneKind,
            Status: extractStatus(item.reason),
            Reason: item.reason ?? '',
            Cluster: cluster,
            Goal: testMeta?.goal ?? '',
            StartUrl: testMeta?.startUrl ?? '',
            Criteria: Array.isArray(testMeta?.criteria) ? testMeta.criteria : [],
            Tags: Array.isArray(testMeta?.tags) ? testMeta.tags : [],
            User: testMeta?.user ?? '',
            BrowserErrors: cleanErrors,
            RawBrowserErrorCount: browserErrors.reduce((n, s) => n + (s.messages?.length ?? 0), 0),
            Findings: Array.isArray(inspect?.findings) ? inspect.findings.slice(0, 12) : [],
            SqlCount: inspect?.summary?.sqlQueries ?? inspect?.counts?.sql ?? null,
            Runs: { run1, run2 },
            PackageDir: failDir ? failDir.slice(rootDir.length + 1).replace(/\\/g, '/') : null,
        };
    });
}

/**
 * Reads all collected targets, timings, memory telemetry, failure packages, and relative
 * screenshot paths from a regression results folder into a single report data object.
 */
export function ReadReportData(dir, title = `Regression run ${basename(dir)}`, meta = {}) {
    const entries = ReadCollected(dir);
    const timesRows = parseTsv(readTextIfExists(join(dir, 'times.tsv')));
    const timeByTarget = new Map(timesRows.map((r) => [r.target, r]));
    const memoryRows = parseTsv(readTextIfExists(join(dir, 'memory.tsv')));
    const memorySamples = memoryRows
        .map((r) => ({ Time: r.time, UsedMiB: Number(r.used_mib) }))
        .filter((r) => Number.isFinite(r.UsedMiB));
    const peakMemory = readTextIfExists(join(dir, 'peak-memory.txt')).trim();
    const overallExit = OverallExit(entries.map((e) => TargetExit(e.Manifest, e.Record)));

    const targets = entries.map((entry) => {
        const code = TargetExit(entry.Manifest, entry.Record);
        const scriptCounts = LaneCounts(entry.ScriptLane, 'script');
        const llmCounts = LaneCounts(entry.LlmLane, 'llm');
        const timeRow = timeByTarget.get(entry.Target);
        const failures = readFailuresForTarget(dir, entry);
        const allTests = buildAllTests(entry.ScriptLane, entry.LlmLane);

        const scriptPassed = (scriptCounts?.Passed ?? 0) + (scriptCounts?.PassedOnRetry ?? 0);
        const llmPassed = (llmCounts?.Passed ?? 0) + (llmCounts?.PassedOnRetry ?? 0);
        const failedTwice = failures.length;
        const notRunSeen = new Set();
        const notRun = [...(entry.ScriptLane?.notRun ?? []), ...(entry.LlmLane?.notRun ?? [])]
            .filter((row) => !notRunSeen.has(row.Test) && notRunSeen.add(row.Test));

        const clusterMap = new Map();
        for (const f of failures) {
            const existing = clusterMap.get(f.Cluster.id) ?? { ...f.Cluster, Count: 0 };
            existing.Count += 1;
            clusterMap.set(f.Cluster.id, existing);
        }

        return {
            Target: entry.Target,
            Exit: code,
            ExitMeaning: ExitMeaning(code),
            Ref: entry.Record?.Ref ?? null,
            Commit: entry.Record?.Commit ?? null,
            AppVersion: entry.ScriptLane?.appVersion ?? entry.LlmLane?.appVersion ?? entry.AppsStatus?.MJVersion ?? null,
            ErrorLine: entry.ErrorLine,
            DurationSeconds: timeRow ? Number(timeRow.seconds) : null,
            StartTime: timeRow?.start ?? null,
            EndTime: timeRow?.end ?? null,
            ScriptCounts: scriptCounts,
            LlmCounts: llmCounts,
            RenewedScripts: entry.LlmLane?.newScript?.length ?? 0,
            CoordinateOnly: (entry.LlmLane?.passedNoScript?.length ?? 0) + (entry.LlmLane?.staleScript?.length ?? 0),
            Totals: {
                ScriptPassed: scriptPassed,
                LlmRecovered: llmPassed,
                FailedTwice: failedTwice,
                NotRun: notRun.length,
                Total: scriptPassed + llmPassed + failedTwice + notRun.length,
            },
            Clusters: [...clusterMap.values()].sort((a, b) => b.Count - a.Count),
            Failures: failures,
            NotRun: notRun,
            AllTests: allTests,
            AppsStatus: entry.AppsStatus,
            Gaps: entry.Gaps,
        };
    });

    return {
        SchemaVersion: 1,
        GeneratedAt: new Date().toISOString(),
        Title: title,
        RunId: meta.RunId ?? basename(dir),
        Repo: meta.Repo ?? 'MemberJunction/MJ',
        ArtifactName: meta.ArtifactName ?? `regression-${meta.RunId ?? basename(dir)}`,
        OverallExit: overallExit,
        OverallMeaning: ExitMeaning(overallExit),
        PeakMemory: peakMemory,
        MemorySamples: memorySamples,
        Targets: targets,
    };
}

function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeJsonForScript(value) {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/**
 * Renders a self-contained, zero-dependency HTML5 interactive dashboard for a regression run.
 */
export function RenderReportHtml(data) {
    const payload = safeJsonForScript(data);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(data.Title)} — MemberJunction Regression Report</title>
<style>
  :root {
    --bg: #ffffff;
    --surface: #f8fafc;
    --surface-2: #f1f5f9;
    --border: #e2e8f0;
    --fg: #0f172a;
    --fg-muted: #475569;
    --primary: #2563eb;
    --primary-soft: #eff6ff;
    --ok: #16a34a;
    --ok-soft: #dcfce7;
    --ok-fg: #166534;
    --warn: #d97706;
    --warn-soft: #fef3c7;
    --warn-fg: #92400e;
    --err: #dc2626;
    --err-soft: #fee2e2;
    --err-fg: #991b1b;
    --radius: 10px;
    --radius-sm: 6px;
    --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  [data-theme="dark"] {
    --bg: #0b1120;
    --surface: #111827;
    --surface-2: #1e293b;
    --border: #263349;
    --fg: #f8fafc;
    --fg-muted: #94a3b8;
    --primary: #60a5fa;
    --primary-soft: #172554;
    --ok: #22c55e;
    --ok-soft: #052e16;
    --ok-fg: #86efac;
    --warn: #f59e0b;
    --warn-soft: #451a03;
    --warn-fg: #fcd34d;
    --err: #ef4444;
    --err-soft: #450a0a;
    --err-fg: #fca5a5;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: var(--font); background: var(--bg); color: var(--fg); line-height: 1.5; }
  code, pre { font-family: var(--mono); }
  .shell { max-width: 1320px; margin: 0 auto; padding: 20px 24px 64px; display: flex; flex-direction: column; gap: 20px; }
  .topbar { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 16px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
  .title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  h1 { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.01em; }
  .meta-row { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 6px; font-size: 13px; color: var(--fg-muted); }
  .meta-row code { color: var(--fg); background: var(--surface-2); padding: 1px 6px; border-radius: 4px; font-size: 12px; }
  .controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .seg { display: inline-flex; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 2px; gap: 2px; }
  .seg button { border: 0; background: transparent; color: var(--fg-muted); font: 600 12px var(--font); padding: 6px 12px; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
  .seg button[aria-pressed="true"] { background: var(--bg); color: var(--fg); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
  .btn { border: 1px solid var(--border); background: var(--surface); color: var(--fg); font: 600 12px var(--font); padding: 6px 12px; border-radius: 7px; cursor: pointer; }
  .btn:hover { border-color: var(--primary); color: var(--primary); }
  .pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; }
  .pill--ok { background: var(--ok-soft); color: var(--ok-fg); }
  .pill--warn { background: var(--warn-soft); color: var(--warn-fg); }
  .pill--err { background: var(--err-soft); color: var(--err-fg); }
  .pill--info { background: var(--primary-soft); color: var(--primary); }
  .pill--neutral { background: var(--surface-2); color: var(--fg-muted); }
  .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
  .dot--ok { background: var(--ok); }
  .dot--warn { background: var(--warn); }
  .dot--err { background: var(--err); }
  .dot--info { background: var(--primary); }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
  .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; }
  .kpi-label { font-size: 12px; color: var(--fg-muted); font-weight: 500; }
  .kpi-val { font-size: 26px; font-weight: 700; margin: 4px 0 2px; font-variant-numeric: tabular-nums; }
  .kpi-sub { font-size: 12px; color: var(--fg-muted); }
  .bar-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
  .stacked-bar { display: flex; height: 12px; border-radius: 999px; overflow: hidden; background: var(--surface-2); }
  .legend { display: flex; flex-wrap: wrap; gap: 16px; font-size: 12px; color: var(--fg-muted); }
  .legend span { display: inline-flex; align-items: center; gap: 6px; }
  .nav-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); }
  .nav-tab { border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--fg-muted); font: 600 13px var(--font); padding: 10px 16px; cursor: pointer; }
  .nav-tab[aria-selected="true"] { color: var(--primary); border-bottom-color: var(--primary); }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { border: 1px solid var(--border); background: var(--surface); color: var(--fg); font: 500 12px var(--font); padding: 5px 11px; border-radius: 999px; cursor: pointer; }
  .chip[aria-pressed="true"] { background: var(--primary); color: #ffffff; border-color: var(--primary); }
  .search { border: 1px solid var(--border); background: var(--bg); color: var(--fg); border-radius: 8px; padding: 6px 12px; font: 13px var(--font); min-width: 240px; }
  .split { display: grid; grid-template-columns: minmax(280px, 0.9fr) minmax(0, 1.4fr); gap: 16px; align-items: start; }
  @media (max-width: 900px) { .split { grid-template-columns: 1fr; } }
  .list { border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; max-height: 720px; overflow-y: auto; background: var(--bg); }
  .list-item { width: 100%; text-align: left; border: 0; border-bottom: 1px solid var(--border); background: transparent; color: var(--fg); padding: 12px 14px; cursor: pointer; font: inherit; display: flex; flex-direction: column; gap: 5px; }
  .list-item:last-child { border-bottom: 0; }
  .list-item:hover { background: var(--surface); }
  .list-item[aria-selected="true"] { background: var(--primary-soft); box-shadow: inset 3px 0 0 var(--primary); }
  .item-top { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
  .item-name { font-size: 13px; font-weight: 600; }
  .item-sub { font-size: 12px; color: var(--fg-muted); display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .inspector { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); overflow: hidden; min-width: 0; }
  .insp-head { padding: 14px 16px; background: var(--bg); border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
  .insp-tabs { display: flex; gap: 4px; padding: 0 16px; background: var(--bg); border-bottom: 1px solid var(--border); }
  .insp-tab { border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--fg-muted); font: 600 12px var(--font); padding: 9px 12px; cursor: pointer; }
  .insp-tab[aria-selected="true"] { color: var(--primary); border-bottom-color: var(--primary); }
  .insp-body { padding: 16px; display: flex; flex-direction: column; gap: 14px; }
  .step-strip { display: flex; flex-wrap: wrap; gap: 5px; }
  .step-btn { border: 1px solid var(--border); background: var(--bg); color: var(--fg); font: 600 11px var(--mono); padding: 4px 8px; border-radius: 5px; cursor: pointer; }
  .step-btn[aria-pressed="true"] { background: var(--primary); color: #ffffff; border-color: var(--primary); }
  .shot-card { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--bg); }
  .shot-card img { display: block; width: 100%; max-height: 400px; object-fit: contain; background: var(--surface-2); cursor: zoom-in; }
  .shot-meta { padding: 10px 12px; border-top: 1px solid var(--border); font-size: 12px; color: var(--fg-muted); display: flex; flex-direction: column; gap: 5px; }
  .shot-meta code { color: var(--fg); word-break: break-all; }
  .diag-row { padding: 9px 12px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); font-size: 12px; word-break: break-word; }
  .diag-row--err { background: var(--err-soft); color: var(--err-fg); border-color: var(--err); font-family: var(--mono); }
  .brief-pre { margin: 0; padding: 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); font-size: 12px; white-space: pre-wrap; word-break: break-word; }
  .table-wrap { border: 1px solid var(--border); border-radius: var(--radius); overflow-x: auto; background: var(--bg); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { background: var(--surface); font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--fg-muted); }
  tr:last-child td { border-bottom: 0; }
  .apps-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
  .app-card { border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; background: var(--surface); display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
  .app-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .app-err { color: var(--err-fg); background: var(--err-soft); padding: 6px 8px; border-radius: 5px; font-family: var(--mono); font-size: 11px; max-height: 100px; overflow-y: auto; }
  .charts-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; }
  .chart-box { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; }
  .chart-box h3 { margin: 0 0 10px; font-size: 13px; color: var(--fg-muted); font-weight: 600; }
  .empty { padding: 28px; text-align: center; color: var(--fg-muted); font-size: 13px; }
  .lightbox { position: fixed; inset: 0; background: rgba(0,0,0,0.86); display: none; align-items: center; justify-content: center; flex-direction: column; gap: 12px; padding: 24px; z-index: 1000; }
  .lightbox.open { display: flex; }
  .lightbox img { max-width: 94vw; max-height: 78vh; border-radius: 8px; border: 1px solid rgba(255,255,255,0.2); }
  .lb-bar { color: #f8fafc; font-size: 13px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; justify-content: center; max-width: 960px; text-align: center; }
  .lb-btn { border: 1px solid rgba(255,255,255,0.3); background: rgba(15,23,42,0.8); color: #f8fafc; border-radius: 6px; padding: 5px 12px; cursor: pointer; font: 600 12px var(--font); }
</style>
</head>
<body>
<div class="shell" id="app"></div>
<div class="lightbox" id="lightbox" role="dialog" aria-modal="true" aria-label="Screenshot preview">
  <img id="lb-img" alt="Enlarged step screenshot" />
  <div class="lb-bar">
    <button type="button" class="lb-btn" id="lb-prev">← Prev</button>
    <span id="lb-caption"></span>
    <button type="button" class="lb-btn" id="lb-next">Next →</button>
    <button type="button" class="lb-btn" id="lb-close">Close (Esc)</button>
  </div>
</div>
<script id="mj-report-data" type="application/json">${payload}</script>
<script>
(function () {
  const DATA = JSON.parse(document.getElementById('mj-report-data').textContent);
  function readStoredTheme() {
    try { return localStorage.getItem('mj-report-theme'); } catch { return null; }
  }
  function saveStoredTheme(value) {
    try { localStorage.setItem('mj-report-theme', value); } catch {}
  }
  const prefersDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const state = {
    theme: readStoredTheme() || (prefersDark ? 'dark' : 'light'),
    target: DATA.Targets[0]?.Target || null,
    mainTab: 'failures',
    cluster: 'all',
    search: '',
    allFilter: 'all',
    allSearch: '',
    selectedFailure: null,
    inspTab: 'steps',
    runKey: 'run1',
    stepIdx: 0
  };
  document.documentElement.dataset.theme = state.theme;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDur = (sec) => {
    if (!Number.isFinite(sec)) return '—';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h > 0 ? h + 'h ' + m + 'm' : m + 'm ' + (sec % 60) + 's';
  };
  const currentTarget = () => DATA.Targets.find((t) => t.Target === state.target) || DATA.Targets[0] || null;
  const pillForExit = (code) => code === 0 ? ['pill--ok', 'dot--ok', 'Exit 0 · Passed'] : code === 1 ? ['pill--err', 'dot--err', 'Exit 1 · Failures'] : ['pill--warn', 'dot--warn', 'Exit ' + code + ' · Blocked'];

  function filteredFailures(t) {
    return (t?.Failures || []).filter((f) => {
      if (state.cluster !== 'all' && f.Cluster.id !== state.cluster) return false;
      if (state.search) {
        const q = state.search.toLowerCase();
        const hay = (f.Name + ' ' + f.Cluster.label + ' ' + f.Reason + ' ' + f.BrowserErrors.flatMap((e) => e.messages).join(' ')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function buildAgentBrief(t, f) {
    const lines = [
      '# Regression Failure: ' + f.Name,
      '- Run: ' + DATA.RunId + ' (' + (t.Ref || t.Target) + ' @ ' + String(t.Commit || '').slice(0, 10) + ', MJ ' + (t.AppVersion || '?') + ')',
      '- Cluster: ' + f.Cluster.label + ' | Status: ' + f.Status + ' (' + f.Lane + ' lane)',
      '- Artifact download: gh run download ' + DATA.RunId + ' --repo ' + DATA.Repo + ' --name ' + DATA.ArtifactName + ' -D /tmp/run-' + DATA.RunId,
      f.PackageDir ? '- Failure package: ' + f.PackageDir : '',
      '',
      '## Verdict',
      f.Reason || '(no reason recorded)',
    ].filter(Boolean);
    if (f.BrowserErrors.length > 0) {
      lines.push('', '## Browser Diagnostics');
      for (const s of f.BrowserErrors.slice(0, 8)) {
        for (const m of s.messages) lines.push('- Step ' + s.step + ': ' + m);
      }
    }
    if (f.Goal) lines.push('', '## Test Goal', f.Goal);
    return lines.join('\\n');
  }

  function renderMemorySvg(samples) {
    if (!samples || samples.length < 2) return '<div class="empty">No memory samples recorded.</div>';
    const w = 540, h = 130, pad = 12;
    const maxY = Math.max(...samples.map((s) => s.UsedMiB), 1024);
    const pts = samples.map((s, i) => {
      const x = pad + (i / (samples.length - 1)) * (w - pad * 2);
      const y = h - pad - (s.UsedMiB / maxY) * (h - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    const area = pad + ',' + (h - pad) + ' ' + pts + ' ' + (w - pad) + ',' + (h - pad);
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:130px;display:block;" role="img" aria-label="VM memory usage over time">' +
      '<polygon points="' + area + '" fill="var(--primary-soft)" />' +
      '<polyline points="' + pts + '" fill="none" stroke="var(--primary)" stroke-width="2" />' +
      '<text x="' + pad + '" y="14" font-size="11" fill="var(--fg-muted)">Peak: ' + (maxY / 1024).toFixed(1) + ' GiB (' + samples.length + ' samples)</text>' +
      '</svg>';
  }

  function renderClustersSvg(clusters) {
    if (!clusters || clusters.length === 0) return '<div class="empty">Zero failures in this target.</div>';
    const max = Math.max(...clusters.map((c) => c.Count), 1);
    return clusters.map((c) => {
      const pct = Math.max(4, Math.round((c.Count / max) * 100));
      const color = c.tone === 'warn' ? 'var(--warn)' : 'var(--err)';
      return '<div style="margin-bottom:8px;">' +
        '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;"><span>' + esc(c.label) + '</span><strong>' + c.Count + '</strong></div>' +
        '<div style="height:8px;border-radius:999px;background:var(--surface-2);overflow:hidden;"><div style="width:' + pct + '%;height:100%;background:' + color + ';"></div></div>' +
      '</div>';
    }).join('');
  }

  let lbSteps = [];
  let lbIndex = 0;
  function openLightbox(steps, idx) {
    lbSteps = steps.filter((s) => s.ImagePath);
    if (lbSteps.length === 0) return;
    lbIndex = Math.max(0, Math.min(idx, lbSteps.length - 1));
    updateLightbox();
    document.getElementById('lightbox').classList.add('open');
  }
  function updateLightbox() {
    const s = lbSteps[lbIndex];
    if (!s) return;
    document.getElementById('lb-img').src = s.ImagePath;
    document.getElementById('lb-caption').textContent = 'Step ' + s.Step + ' (' + (lbIndex + 1) + '/' + lbSteps.length + ') — ' + (s.Reasoning || s.Url || s.File);
  }
  function closeLightbox() { document.getElementById('lightbox').classList.remove('open'); }
  document.getElementById('lb-prev').onclick = () => { lbIndex = (lbIndex - 1 + lbSteps.length) % lbSteps.length; updateLightbox(); };
  document.getElementById('lb-next').onclick = () => { lbIndex = (lbIndex + 1) % lbSteps.length; updateLightbox(); };
  document.getElementById('lb-close').onclick = closeLightbox;
  document.getElementById('lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') closeLightbox(); });
  document.addEventListener('keydown', (e) => {
    if (!document.getElementById('lightbox').classList.contains('open')) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft') document.getElementById('lb-prev').click();
    if (e.key === 'ArrowRight') document.getElementById('lb-next').click();
  });

  function render() {
    const app = document.getElementById('app');
    const t = currentTarget();
    if (!t) {
      app.innerHTML = '<h1>' + esc(DATA.Title) + '</h1><div class="empty">No target results collected.</div>';
      return;
    }
    const [pCls, dCls, pTxt] = pillForExit(t.Exit);
    const runCount = t.Totals.ScriptPassed + t.Totals.LlmRecovered + t.Totals.FailedTwice;
    const passPct = runCount > 0 ? (((t.Totals.ScriptPassed + t.Totals.LlmRecovered) / runCount) * 100).toFixed(1) + '%' : '—';
    const pctOf = (n) => t.Totals.Total > 0 ? ((n / t.Totals.Total) * 100).toFixed(2) : 0;

    const targetBtns = DATA.Targets.map((entry) => {
      const dc = entry.Exit === 0 ? 'dot--ok' : entry.Exit === 1 ? 'dot--err' : 'dot--warn';
      return '<button type="button" data-target="' + esc(entry.Target) + '" aria-pressed="' + (entry.Target === t.Target) + '"><span class="dot ' + dc + '"></span>' + esc(entry.Target) + '</button>';
    }).join('');

    let tabHtml = '';
    if (state.mainTab === 'failures') {
      const fails = filteredFailures(t);
      if (!fails.some((f) => f.Name === state.selectedFailure)) {
        state.selectedFailure = fails[0]?.Name || null;
        state.stepIdx = 0;
        state.runKey = 'run1';
      }
      const sel = fails.find((f) => f.Name === state.selectedFailure) || null;
      const clusterBtns = '<button type="button" class="chip" data-cluster="all" aria-pressed="' + (state.cluster === 'all') + '">All (' + t.Failures.length + ')</button>' +
        t.Clusters.map((c) => '<button type="button" class="chip" data-cluster="' + esc(c.id) + '" aria-pressed="' + (state.cluster === c.id) + '">' + esc(c.label) + ' (' + c.Count + ')</button>').join('');

      const listHtml = fails.length === 0
        ? '<div class="empty">' + (t.Failures.length === 0 ? 'No failures in this target!' : 'No failures match your filter.') + '</div>'
        : fails.map((f) => {
            const sc = f.Status === 'Impossible' || f.Status === 'TimeBudgetExceeded' ? 'pill--warn' : 'pill--err';
            return '<button type="button" class="list-item" data-fail="' + esc(f.Name) + '" aria-selected="' + (f.Name === state.selectedFailure) + '">' +
              '<div class="item-top"><span class="item-name">' + esc(f.Name) + '</span><span class="pill ' + sc + '">' + esc(f.Status) + '</span></div>' +
              '<div class="item-sub"><span class="pill pill--neutral">' + esc(f.Cluster.label) + '</span><span>' + (f.Runs.run1.length + f.Runs.run2.length) + ' screenshots</span>' +
              (f.BrowserErrors.length ? '<span>' + f.BrowserErrors.length + ' error step(s)</span>' : '') + '</div></button>';
          }).join('');

      let inspHtml = '<div class="empty">Select a failing test on the left to inspect screenshots, diagnostics, and criteria.</div>';
      if (sel) {
        const r1 = sel.Runs.run1 || [], r2 = sel.Runs.run2 || [];
        if (state.runKey === 'run1' && r1.length === 0 && r2.length > 0) state.runKey = 'run2';
        if (state.runKey === 'run2' && r2.length === 0 && r1.length > 0) state.runKey = 'run1';
        const steps = state.runKey === 'run2' ? r2 : r1;
        const step = steps[Math.min(state.stepIdx, Math.max(0, steps.length - 1))];

        let bodyHtml = '';
        if (state.inspTab === 'steps') {
          const runSwitch = '<div class="seg">' +
            '<button type="button" data-run="run1" aria-pressed="' + (state.runKey === 'run1') + '">Run 1 (' + r1.length + ')</button>' +
            '<button type="button" data-run="run2" aria-pressed="' + (state.runKey === 'run2') + '">Run 2 (' + r2.length + ')</button>' +
          '</div>';
          if (steps.length === 0) {
            bodyHtml = runSwitch + '<div class="empty">No screenshots captured for this run. Check Diagnostics tab for browser and judge logs.</div>';
          } else {
            const pills = steps.map((s, i) => '<button type="button" class="step-btn" data-step="' + i + '" aria-pressed="' + (i === Math.min(state.stepIdx, steps.length - 1)) + '">Step ' + esc(s.Step) + '</button>').join('');
            const actText = (step.Actions || []).map((a) => a.type + (a.text ? ' "' + a.text + '"' : a.key ? ' ' + a.key : '')).join('; ') || 'no action';
            bodyHtml = '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' + runSwitch + '<span style="font-size:12px;color:var(--fg-muted);">Click screenshot to enlarge (←/→ keys)</span></div>' +
              '<div class="step-strip">' + pills + '</div>' +
              '<div class="shot-card">' +
                (step.ImagePath ? '<img id="active-shot" src="' + esc(step.ImagePath) + '" alt="Step ' + esc(step.Step) + '" />' : '<div class="empty">No image file for this step.</div>') +
                '<div class="shot-meta">' +
                  '<div><strong>URL:</strong> <code>' + esc(step.Url || '—') + '</code></div>' +
                  '<div><strong>Actions:</strong> <code>' + esc(actText) + '</code></div>' +
                  '<div><strong>Reasoning:</strong> ' + esc(step.Reasoning || '—') + '</div>' +
                '</div>' +
              '</div>';
          }
        } else if (state.inspTab === 'diag') {
          const errs = sel.BrowserErrors.length === 0
            ? '<div class="diag-row">No non-auth browser console errors captured.</div>'
            : sel.BrowserErrors.flatMap((e) => e.messages.map((m) => '<div class="diag-row diag-row--err">Step ' + esc(e.step) + ' — ' + esc(m) + '</div>')).join('');
          const crits = sel.Criteria.length === 0
            ? ''
            : '<div><strong style="font-size:12px;color:var(--fg-muted);text-transform:uppercase;">Expected Criteria</strong><div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">' +
              sel.Criteria.map((c) => '<div class="diag-row">' + esc(c) + '</div>').join('') + '</div></div>';
          bodyHtml = '<div><strong style="font-size:12px;color:var(--fg-muted);text-transform:uppercase;">Judge Verdict</strong><div class="diag-row" style="margin-top:6px;">' + esc(sel.Reason || '—') + '</div></div>' +
            '<div><strong style="font-size:12px;color:var(--fg-muted);text-transform:uppercase;">Browser Diagnostics</strong><div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">' + errs + '</div></div>' +
            crits;
        } else {
          bodyHtml = '<pre class="brief-pre">' + esc(buildAgentBrief(t, sel)) + '</pre>';
        }

        inspHtml = '<div class="insp-head"><div><strong style="font-size:15px;">' + esc(sel.Name) + '</strong>' +
          '<div class="item-sub" style="margin-top:4px;"><span class="pill pill--neutral">' + esc(sel.Cluster.label) + '</span><span>Lane: ' + esc(sel.Lane) + '</span>' +
          (sel.PackageDir ? '<code>' + esc(sel.PackageDir) + '</code>' : '') + '</div></div>' +
          '<button type="button" class="btn" id="copy-brief">Copy Agent Brief</button></div>' +
          '<div class="insp-tabs">' +
            '<button type="button" class="insp-tab" data-it="steps" aria-selected="' + (state.inspTab === 'steps') + '">Screenshots &amp; Steps</button>' +
            '<button type="button" class="insp-tab" data-it="diag" aria-selected="' + (state.inspTab === 'diag') + '">Browser &amp; Criteria</button>' +
            '<button type="button" class="insp-tab" data-it="brief" aria-selected="' + (state.inspTab === 'brief') + '">Agent Brief</button>' +
          '</div>' +
          '<div class="insp-body">' + bodyHtml + '</div>';
      }

      tabHtml = '<div class="toolbar"><div class="chips">' + clusterBtns + '</div>' +
        '<input type="search" class="search" id="fail-search" placeholder="Search failures, IDs, errors…" value="' + esc(state.search) + '" /></div>' +
        '<div class="split"><div class="list">' + listHtml + '</div><div class="inspector">' + inspHtml + '</div></div>';
    } else if (state.mainTab === 'all') {
      const rows = (t.AllTests || []).filter((r) => {
        if (state.allFilter === 'passed' && !r.Status.startsWith('Passed') && r.Status !== 'Renewed Script') return false;
        if (state.allFilter === 'failed' && r.Status !== 'Failed') return false;
        if (state.allFilter === 'notrun' && r.Status !== 'Not Run') return false;
        if (state.allSearch && !(r.Name + ' ' + r.Status + ' ' + r.Detail).toLowerCase().includes(state.allSearch.toLowerCase())) return false;
        return true;
      });
      tabHtml = '<div class="toolbar"><div class="chips">' +
        ['all', 'passed', 'failed', 'notrun'].map((k) => '<button type="button" class="chip" data-af="' + k + '" aria-pressed="' + (state.allFilter === k) + '">' + ({ all: 'All (' + t.AllTests.length + ')', passed: 'Passed', failed: 'Failed', notrun: 'Not Run' }[k]) + '</button>').join('') +
        '</div><input type="search" class="search" id="all-search" placeholder="Filter all tests…" value="' + esc(state.allSearch) + '" /></div>' +
        '<div class="table-wrap"><table><thead><tr><th>Test</th><th>Status</th><th>Lane</th><th>Detail</th></tr></thead><tbody>' +
        rows.map((r) => {
          const pc = r.Status === 'Failed' ? 'pill--err' : r.Status === 'Not Run' ? 'pill--warn' : r.Status === 'Renewed Script' ? 'pill--info' : 'pill--ok';
          return '<tr><td><strong>' + esc(r.Name) + '</strong></td><td><span class="pill ' + pc + '">' + esc(r.Status) + '</span></td><td>' + esc(r.Lane) + '</td><td style="color:var(--fg-muted);font-size:12px;">' + esc(r.Detail.slice(0, 180)) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    } else {
      const apps = t.AppsStatus?.Apps || [];
      const appCards = apps.length === 0 ? '<div class="empty">No apps-status.json in this run.</div>' : '<div class="apps-grid">' + apps.map((a) => {
        const pc = a.Status === 'installed' ? 'pill--ok' : a.Status === 'no-client' ? 'pill--neutral' : 'pill--err';
        return '<div class="app-card"><div class="app-head"><strong>' + esc(a.Name) + '</strong><span class="pill ' + pc + '">' + esc(a.Status) + '</span></div>' +
          '<div style="color:var(--fg-muted);">Version: <code>' + esc(a.Version || '—') + '</code>' + (a.Step ? ' · step: ' + esc(a.Step) : '') + '</div>' +
          (a.Error ? '<div class="app-err">' + esc(a.Error) + '</div>' : '') + '</div>';
      }).join('') + '</div>';
      tabHtml = '<div class="charts-grid">' +
        '<div class="chart-box"><h3>Failure Root-Cause Clusters</h3>' + renderClustersSvg(t.Clusters) + '</div>' +
        '<div class="chart-box"><h3>VM Memory Timeline</h3>' + renderMemorySvg(DATA.MemorySamples) + '</div>' +
      '</div>' +
      '<div><h3 style="margin:0 0 10px;font-size:14px;">Open Apps Stack (' + apps.filter((a) => a.Status === 'installed').length + '/' + apps.length + ' installed)</h3>' + appCards + '</div>';
    }

    app.innerHTML =
      '<header class="topbar"><div>' +
        '<div class="title-row"><h1>' + esc(DATA.Title) + '</h1><span class="pill ' + pCls + '"><span class="dot ' + dCls + '"></span>' + esc(pTxt) + '</span>' +
        (t.RenewedScripts > 0 ? '<span class="pill pill--info">' + t.RenewedScripts + ' Scripts Renewed</span>' : '') + '</div>' +
        '<div class="meta-row">' +
          '<span>Source: <code>' + esc(t.Ref || t.Target) + '</code> @ <code>' + esc(String(t.Commit || '—').slice(0, 10)) + '</code></span>' +
          (t.AppVersion ? '<span>MJ <code>' + esc(t.AppVersion) + '</code></span>' : '') +
          '<span>Duration: <code>' + fmtDur(t.DurationSeconds) + '</code></span>' +
          (DATA.PeakMemory ? '<span>' + esc(DATA.PeakMemory) + '</span>' : '') +
        '</div></div>' +
        '<div class="controls"><div class="seg">' + targetBtns + '</div><button type="button" class="btn" id="theme-btn">' + (state.theme === 'dark' ? 'Light Mode' : 'Dark Mode') + '</button></div>' +
      '</header>' +
      '<section class="kpi-grid">' +
        '<div class="kpi"><div class="kpi-label">Effective Pass Rate</div><div class="kpi-val">' + passPct + '</div><div class="kpi-sub">' + (t.Totals.ScriptPassed + t.Totals.LlmRecovered) + ' passed of ' + runCount + ' run</div></div>' +
        '<div class="kpi"><div class="kpi-label">Script Lane</div><div class="kpi-val">' + (t.ScriptCounts ? t.Totals.ScriptPassed + ' / ' + (t.Totals.ScriptPassed + t.ScriptCounts.FailedTwice) : '—') + '</div><div class="kpi-sub">' + (t.ScriptCounts ? t.ScriptCounts.Passed + ' first-try · ' + t.ScriptCounts.PassedOnRetry + ' retry' : 'Did not run') + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">LLM Lane Recovery</div><div class="kpi-val">' + (t.LlmCounts ? t.Totals.LlmRecovered + ' / ' + (t.Totals.LlmRecovered + t.LlmCounts.FailedTwice) : '—') + '</div><div class="kpi-sub">' + t.RenewedScripts + ' renewed · ' + t.CoordinateOnly + ' coordinate-only</div></div>' +
        '<div class="kpi"><div class="kpi-label">Failed Twice</div><div class="kpi-val">' + t.Totals.FailedTwice + '</div><div class="kpi-sub">' + t.Clusters.length + ' cluster(s) · ' + t.Totals.NotRun + ' not run</div></div>' +
      '</section>' +
      '<section class="bar-card"><div class="stacked-bar">' +
        '<div style="width:' + pctOf(t.Totals.ScriptPassed) + '%;background:var(--ok);"></div>' +
        '<div style="width:' + pctOf(t.Totals.LlmRecovered) + '%;background:var(--primary);"></div>' +
        '<div style="width:' + pctOf(t.Totals.FailedTwice) + '%;background:var(--err);"></div>' +
        '<div style="width:' + pctOf(t.Totals.NotRun) + '%;background:var(--warn);"></div>' +
      '</div><div class="legend">' +
        '<span><i class="dot dot--ok"></i>Script passed (' + t.Totals.ScriptPassed + ')</span>' +
        '<span><i class="dot dot--info"></i>LLM recovered (' + t.Totals.LlmRecovered + ')</span>' +
        '<span><i class="dot dot--err"></i>Failed twice (' + t.Totals.FailedTwice + ')</span>' +
        '<span><i class="dot dot--warn"></i>Not run / skipped (' + t.Totals.NotRun + ')</span>' +
      '</div></section>' +
      '<nav class="nav-tabs">' +
        '<button type="button" class="nav-tab" data-mt="failures" aria-selected="' + (state.mainTab === 'failures') + '">Failures (' + t.Failures.length + ')</button>' +
        '<button type="button" class="nav-tab" data-mt="all" aria-selected="' + (state.mainTab === 'all') + '">All Tests (' + t.AllTests.length + ')</button>' +
        '<button type="button" class="nav-tab" data-mt="telemetry" aria-selected="' + (state.mainTab === 'telemetry') + '">Open Apps &amp; Telemetry</button>' +
      '</nav>' + tabHtml;

    app.querySelectorAll('[data-target]').forEach((b) => b.onclick = () => { state.target = b.dataset.target; state.cluster = 'all'; state.selectedFailure = null; render(); });
    app.querySelector('#theme-btn').onclick = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; saveStoredTheme(state.theme); document.documentElement.dataset.theme = state.theme; render(); };
    app.querySelectorAll('[data-mt]').forEach((b) => b.onclick = () => { state.mainTab = b.dataset.mt; render(); });
    app.querySelectorAll('[data-cluster]').forEach((b) => b.onclick = () => { state.cluster = b.dataset.cluster; render(); });
    const fs = app.querySelector('#fail-search'); if (fs) fs.oninput = (e) => { state.search = e.target.value; render(); app.querySelector('#fail-search')?.focus(); };
    app.querySelectorAll('[data-fail]').forEach((b) => b.onclick = () => { state.selectedFailure = b.dataset.fail; state.stepIdx = 0; state.runKey = 'run1'; render(); });
    app.querySelectorAll('[data-it]').forEach((b) => b.onclick = () => { state.inspTab = b.dataset.it; render(); });
    app.querySelectorAll('[data-run]').forEach((b) => b.onclick = () => { state.runKey = b.dataset.run; state.stepIdx = 0; render(); });
    app.querySelectorAll('[data-step]').forEach((b) => b.onclick = () => { state.stepIdx = Number(b.dataset.step); render(); });
    const shot = app.querySelector('#active-shot');
    if (shot) {
      const sel = filteredFailures(t).find((f) => f.Name === state.selectedFailure);
      const steps = sel ? (state.runKey === 'run2' ? sel.Runs.run2 : sel.Runs.run1) : [];
      shot.onclick = () => openLightbox(steps, state.stepIdx);
    }
    const cb = app.querySelector('#copy-brief');
    if (cb) cb.onclick = () => {
      const sel = filteredFailures(t).find((f) => f.Name === state.selectedFailure);
      if (sel && navigator.clipboard) {
        navigator.clipboard.writeText(buildAgentBrief(t, sel)).then(() => { cb.textContent = 'Copied!'; setTimeout(() => { cb.textContent = 'Copy Agent Brief'; }, 1400); });
      }
    };
    app.querySelectorAll('[data-af]').forEach((b) => b.onclick = () => { state.allFilter = b.dataset.af; render(); });
    const as = app.querySelector('#all-search'); if (as) as.oninput = (e) => { state.allSearch = e.target.value; render(); app.querySelector('#all-search')?.focus(); };
  }
  render();
})();
</script>
</body>
</html>
`;
}
