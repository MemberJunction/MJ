import fs from 'node:fs';
import path from 'node:path';
import type { ScenarioRunSummary } from './types';

/** Renders a human-readable Markdown verification report from a completed scenario run summary. */
export function FormatScenarioMarkdownReport(summary: ScenarioRunSummary): string {
    const lines: string[] = [
        '# Chief of Staff — Multi-Week CEO Scenario Verification Report',
        '',
        `- **Run Marker:** \`${summary.runMarker}\``,
        `- **Started (UTC):** ${summary.startedAtIso}`,
        `- **Completed (UTC):** ${summary.completedAtIso}`,
        `- **CEO Persona:** Alex Mercer (\`${summary.ceoEmail}\`)`,
        `- **Personalized Agent Instance:** ${summary.agentInstanceName} (\`${summary.agentInstanceId}\`, derived from \`Chief of Staff\` template \`${summary.baseTemplateAgentId}\`)`,
        `- **Durable Home Thread ID:** \`${summary.homeConversationId}\``,
        `- **BizApps Tasks Schema Detected:** ${summary.bizAppsTasksInstalled ? 'Yes (`__mj_BizAppsTasks`)' : 'No (MJ Core fallback mode)'}`,
        `- **Total Assertions:** ${summary.passedCount} passed / ${summary.failedCount} failed (${summary.assertions.length} total)`,
        `- **Total Real LLM Spend:** \\$${summary.totalLlmCostUSD.toFixed(4)}`,
        `- **Non-CEO RLS Isolation Verified:** ${summary.rlsIsolationVerified ? 'PASS' : 'FAIL'}`,
        '',
        '---',
        '',
        '## 1. Assertion Pass / Fail Ledger (Days 1–21)',
        '',
        '| ID | Day | Category | Status | Description | Detail |',
        '|---|---|---|---|---|---|',
    ];

    for (const item of summary.assertions) {
        const status = item.passed ? 'PASS' : 'FAIL';
        const safeDesc = item.description.replace(/\|/g, '\\|');
        const safeDetail = item.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${item.id} | Day ${item.day} | ${item.category} | **${status}** | ${safeDesc} | ${safeDetail} |`);
    }

    lines.push(
        '',
        '---',
        '',
        '## 2. Real LLM & Sub-Agent Execution Ledger',
        '',
        '| Day | Step | Agent | Models Used | Cost (USD) | Duration (ms) | Run ID |',
        '|---|---|---|---|---|---|---|'
    );

    for (const run of summary.llmExecutions) {
        const models = run.modelNames.length > 0 ? run.modelNames.join(', ') : '(resolved by provider)';
        lines.push(
            `| Day ${run.day} | ${run.stepName} | ${run.agentName} | ${models} | \\$${run.totalCostUSD.toFixed(4)} | ${run.durationMs} | \`${run.agentRunId ?? 'n/a'}\` |`
        );
    }

    lines.push(
        '',
        '---',
        '',
        '## 3. Proactive Research Delegation — US Association Market Brief Excerpt',
        '',
        '### Auto-Dispatched Brief (`AutoWithinBounds`)',
        '',
        summary.researchBriefExcerpt || '_(No brief recorded)_',
        ''
    );

    if (summary.researchBriefCitations.length > 0) {
        lines.push('### Citations Captured', '');
        for (const cite of summary.researchBriefCitations) {
            lines.push(cite.url ? `- ${cite.title}: ${cite.url}` : `- ${cite.title}`);
        }
        lines.push('');
    }

    lines.push(
        '### Propose-Mode 1-Click Card (`Propose`, \\$0 Sub-Agent Spend)',
        '',
        summary.researchProposalExcerpt || '_(No proposal recorded)_',
        '',
        '---',
        '',
        '## 4. Days 14–21 Strategic Plan Divergence Alert Excerpt',
        ''
    );

    if (summary.divergenceReport) {
        lines.push(
            `- **Overall Severity:** ${summary.divergenceReport.overallSeverity}`,
            `- **Signals Analyzed:** ${summary.divergenceReport.totalSignalsAnalyzed}`,
            `- **Unaligned Effort Share:** ${summary.divergenceReport.unalignedEffortSharePct}%`,
            `- **Findings Triggered:** ${summary.divergenceReport.findings.map((f) => f.code).join(', ')}`,
            ''
        );
    }

    lines.push(
        summary.strategicDivergenceAlertExcerpt || '_(No divergence alert recorded)_',
        ''
    );

    if (summary.compoundSmsAlertBody || summary.compoundSmsBriefExcerpt) {
        lines.push(
            '---',
            '',
            '## 5. Compound Unread Multi-Email → Proactive SMS Escalation',
            '',
            '### Outbound Owner SMS Alert (<= 300 chars)',
            '',
            summary.compoundSmsAlertBody ? `> ${summary.compoundSmsAlertBody}` : '_(No SMS alert recorded)_',
            '',
            '### Mirrored Home Thread Compound Brief',
            '',
            summary.compoundSmsBriefExcerpt || '_(No compound brief recorded)_',
            ''
        );
    }

    return lines.join('\n');
}

/** Writes JSON and/or Markdown reports to disk if output paths were configured. */
export function WriteScenarioReports(
    summary: ScenarioRunSummary,
    markdownPath?: string | null,
    jsonPath?: string | null
): void {
    if (markdownPath) {
        fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
        fs.writeFileSync(markdownPath, FormatScenarioMarkdownReport(summary), 'utf8');
    }
    if (jsonPath) {
        fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
        fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2), 'utf8');
    }
}
