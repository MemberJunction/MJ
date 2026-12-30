/**
 * Non-Compensatory Release Clearance Scorecard Evaluator (v2.2 Rubric).
 *
 * Enforces strict AND-gate release clearance (`PASS` | `DIAGNOSTIC_PASS` | `HOLD`):
 *   - Rejects negative, non-integer, zero-executed, failed, malformed, or inconsistent counts.
 *   - Rejects partial/narrowed DAG runs, empty DAGs, missing required profile nodes, missing
 *     security-harness coverage receipts, and incomplete downstream PostgreSQL migration parity.
 *   - Only an unabridged `full` certification with 0 blocking reasons can earn `PASS` and `releaseClearance: true`.
 */

const SHARED_DB_PATTERNS = [
    /^master$/i,
    /^model$/i,
    /^msdb$/i,
    /^tempdb$/i,
    /^postgres$/i,
    /^template[01]$/i,
    /^mj_dev$/i,
    /^mj_an_dev_/i,
    /^mj_prod/i,
];

const ISOLATED_CERT_DB_PATTERN = /(?:rel[_-]?cert|cert[_-]?ci|ephemeral|sandbox)/i;
const FORBIDDEN_ENV_TOKENS = /(?:prod|staging|stage|live|shared)/i;

/** Safety guard preventing certification from mutating a shared, staging, production, or system database (H-09). */
export function AssertIsolatedDatabaseName(dbName, label = 'database') {
    const trimmed = String(dbName ?? '').trim();
    if (!trimmed) {
        throw new Error(`Refusing certification: ${label} name is empty`);
    }
    for (const pattern of SHARED_DB_PATTERNS) {
        if (pattern.test(trimmed)) {
            throw new Error(
                `Refusing certification against shared/system ${label} '${trimmed}'. Provide a dedicated isolated database name (e.g. MJ_RelCert_<tag>).`
            );
        }
    }
    if (FORBIDDEN_ENV_TOKENS.test(trimmed) || !ISOLATED_CERT_DB_PATTERN.test(trimmed)) {
        throw new Error(
            `Refusing certification against non-isolated ${label} '${trimmed}'. Certification databases MUST follow the isolated naming policy (contain 'RelCert', 'rel_cert', 'cert_ci', 'ephemeral', or 'sandbox' and never 'prod'/'staging'/'shared').`
        );
    }
    return trimmed;
}

function isNonNegativeInt(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Validate a single verification layer independently of its self-reported status string. */
function evaluateLayer(label, layer, required, blockingReasons, warnings) {
    if (!layer) {
        if (required) {
            blockingReasons.push(`${label}: missing execution receipt`);
        }
        return false;
    }
    if (layer.status === 'skipped') {
        if (required) {
            blockingReasons.push(`${label}: skipped (${layer.reason || 'required gate did not run'})`);
        } else {
            warnings.push(`${label}: skipped (${layer.reason || 'diagnostic skip'})`);
        }
        return false;
    }
    if (layer.malformedReceipt) {
        blockingReasons.push(`${label}: malformed or unparseable execution receipt${layer.reason ? ` (${layer.reason})` : ''}`);
        return false;
    }

    const executed = layer.executed;
    const passed = layer.passed;
    const failed = layer.failed ?? 0;
    const skipped = layer.skipped ?? 0;

    if (!isNonNegativeInt(executed) || !isNonNegativeInt(passed) || !isNonNegativeInt(failed) || !isNonNegativeInt(skipped)) {
        blockingReasons.push(
            `${label}: invalid counts in receipt (executed=${String(executed)}, passed=${String(passed)}, failed=${String(failed)}, skipped=${String(skipped)})`
        );
        return false;
    }
    if (failed > 0) {
        blockingReasons.push(`${label}: ${failed} failure(s) recorded${layer.reason ? ` — ${layer.reason}` : ''}`);
        return false;
    }
    if (layer.status !== 'passed') {
        blockingReasons.push(`${label}: status '${layer.status}'${layer.reason ? ` — ${layer.reason}` : ''}`);
        return false;
    }
    if (executed <= 0 || passed <= 0) {
        blockingReasons.push(`${label}: zero-test regression guard tripped (executed=${executed}, passed=${passed})`);
        return false;
    }
    if (passed + failed !== executed) {
        blockingReasons.push(`${label}: inconsistent receipt totals (passed=${passed} + failed=${failed} !== executed=${executed})`);
        return false;
    }
    if (Array.isArray(layer.missingRequiredSpecs) && layer.missingRequiredSpecs.length > 0) {
        blockingReasons.push(`${label}: missing or unexecuted required spec(s): ${layer.missingRequiredSpecs.join(', ')}`);
        return false;
    }
    return true;
}

/** Validate downstream unit test receipt strictly (R2-06). */
function validateDownstreamUnitReceipt(appLabel, unit, blockingReasons) {
    if (!unit || unit.malformedReceipt) {
        blockingReasons.push(`${appLabel}: missing or malformed downstream unit test receipt`);
        return false;
    }
    const { executed, passed, failed } = unit;
    if (!isNonNegativeInt(executed) || !isNonNegativeInt(passed) || !isNonNegativeInt(failed)) {
        blockingReasons.push(`${appLabel}: invalid downstream unit test counts`);
        return false;
    }
    if (failed > 0 || executed <= 0 || passed <= 0 || passed + failed !== executed) {
        blockingReasons.push(`${appLabel}: downstream unit suite failed or had inconsistent counts (executed=${executed}, passed=${passed}, failed=${failed})`);
        return false;
    }
    return true;
}

/** Validate every DAG app stage and reconcile against expected profile node IDs (R2-04, R2-05, R2-06, R2-07). */
function evaluateDagApps(
    dagApps,
    { isFullCertification, expectedDagAppIds, requireAllDagRepos, requireDownstreamPgParity },
    blockingReasons,
    warnings
) {
    if (isFullCertification && dagApps.length === 0) {
        blockingReasons.push('DAG Walk: empty DAG execution receipt in full certification');
        return { downstreamCount: 0, allDownstreamVerified: false };
    }

    const seenIds = new Set(dagApps.map((a) => a.id));
    if (Array.isArray(expectedDagAppIds) && expectedDagAppIds.length > 0) {
        const omitted = expectedDagAppIds.filter((id) => !seenIds.has(id));
        if (omitted.length > 0) {
            if (isFullCertification || requireAllDagRepos) {
                blockingReasons.push(`DAG Walk: omitted required profile node(s): ${omitted.join(', ')}`);
            } else {
                warnings.push(`DAG Walk: omitted profile node(s): ${omitted.join(', ')}`);
            }
        }
    }

    let allDownstreamVerified = true;
    let downstreamCount = 0;

    for (const app of dagApps) {
        const appLabel = `DAG Layer ${app.layer} (${app.id})`;
        if (app.id !== 'mj') {
            downstreamCount++;
        }
        if (app.status === 'failed') {
            allDownstreamVerified = false;
            blockingReasons.push(`${appLabel}: failed — ${app.reason || 'check stage details'}`);
            continue;
        }
        if (app.status === 'missing') {
            allDownstreamVerified = false;
            if (requireAllDagRepos) {
                blockingReasons.push(`${appLabel}: required repository checkout missing`);
            } else {
                warnings.push(`${appLabel}: repository not present (diagnostic allow-missing)`);
            }
            continue;
        }
        // H-04: Validate migrationParity for EVERY applicable node (including core mj) and reject incomplete/empty objects
        const enforcePgParity = app.id === 'mj' ? isFullCertification : requireDownstreamPgParity;
        const mp = app.migrationParity;
        const hasValidMp =
            mp &&
            isNonNegativeInt(mp.sqlMigrations) &&
            isNonNegativeInt(mp.pgMigrations);
        if (!hasValidMp) {
            if (app.id !== 'mj') allDownstreamVerified = false;
            if (enforcePgParity) {
                blockingReasons.push(`${appLabel}: missing or invalid SQL/PG migration parity evidence`);
            } else {
                warnings.push(`${appLabel}: missing or invalid SQL/PG migration parity evidence`);
            }
        } else {
            const hasGap = mp.pgParityGap === true || (mp.sqlMigrations > 0 && mp.pgMigrations < mp.sqlMigrations);
            if (hasGap) {
                if (app.id !== 'mj') allDownstreamVerified = false;
                const msg = `${appLabel}: PostgreSQL migration parity gap (${mp.sqlMigrations} SQL / ${mp.pgMigrations} PG)`;
                if (enforcePgParity) {
                    blockingReasons.push(msg);
                } else {
                    warnings.push(msg);
                }
            }
        }

        if (app.id !== 'mj') {
            if (app.manifestValid !== true) {
                allDownstreamVerified = false;
                blockingReasons.push(`${appLabel}: missing or invalid mj-app.json manifest`);
            }
            if (!validateDownstreamUnitReceipt(appLabel, app.unit, blockingReasons)) {
                allDownstreamVerified = false;
            }
        }
    }

    const expectedOmitted =
        Array.isArray(expectedDagAppIds) && expectedDagAppIds.some((id) => !seenIds.has(id));
    return {
        downstreamCount,
        allDownstreamVerified: downstreamCount > 0 && allDownstreamVerified && !expectedOmitted,
    };
}

/** Evaluate all stage results into a non-compensatory Release Clearance Scorecard. */
export function EvaluateReleaseScorecard(input) {
    const blockingReasons = [];
    const warnings = [];
    const certificationScope = input.certificationScope === 'diagnostic' ? 'diagnostic' : 'full';
    const isFullCertification = certificationScope === 'full';
    const requireAllDagRepos = input.requireAllDagRepos ?? isFullCertification;
    const requireDownstreamPgParity = input.requireDownstreamPgParity ?? isFullCertification;

    const layers = input.layers ?? {};
    const okBoot = evaluateLayer('Dual-DB Bootstrap & Parity', layers.bootstrapDualDb, true, blockingReasons, warnings);
    const okL1 = evaluateLayer('Layer 1 — Unit & Guards', layers.layer1Unit, true, blockingReasons, warnings);
    const okSql = evaluateLayer('Layer 2 — SQL Server Integration', layers.layer2SqlServer, isFullCertification || layers.layer2SqlServer?.status !== 'skipped', blockingReasons, warnings);
    const okPg = evaluateLayer('Layer 2 — PostgreSQL Integration', layers.layer2PostgreSql, isFullCertification || layers.layer2PostgreSql?.status !== 'skipped', blockingReasons, warnings);
    const okSec = evaluateLayer('Layer 2 — Security/RLS Check Harness', layers.layer2SecurityChecks, true, blockingReasons, warnings);
    const okL3 = evaluateLayer('Layer 3 — Armed Playwright E2E & UI Regression', layers.layer3Browser, isFullCertification || input.requireBrowser !== false, blockingReasons, warnings);

    // R2-03: Fail closed on missing or incomplete security harness file coverage in full certification mode
    if (isFullCertification) {
        const cov = layers.layer2SecurityChecks?.coverage;
        if (!cov || !isNonNegativeInt(cov.totalRegisteredFiles) || cov.totalRegisteredFiles <= 0) {
            blockingReasons.push('Layer 2 — Security/RLS Check Harness: missing or empty registered-file coverage receipt');
        } else if (!isNonNegativeInt(cov.executedFiles) || cov.executedFiles < cov.totalRegisteredFiles || (cov.missingFiles?.length ?? 0) > 0) {
            blockingReasons.push(
                `Layer 2 — Security/RLS Check Harness: incomplete file coverage (${cov.executedFiles}/${cov.totalRegisteredFiles} distinct files executed; missing: ${(cov.missingFiles || []).length})`
            );
        }
    }

    // SQL vs PG parity evaluation
    const parity = input.dbParity;
    if (!parity && isFullCertification) {
        blockingReasons.push('Dual-DB Parity: missing SQL Server vs PostgreSQL parity metrics');
    } else if (parity) {
        if (parity.entityCountDelta !== 0 || !isNonNegativeInt(parity.sqlEntityCount) || parity.sqlEntityCount <= 0) {
            blockingReasons.push(
                `SQL/PG parity drift: SQL Server has ${parity.sqlEntityCount} entities vs PostgreSQL ${parity.pgEntityCount} (delta=${parity.entityCountDelta})`
            );
        }
        if ((parity.pgUnexpectedFailures ?? 0) > 0) {
            blockingReasons.push(`PostgreSQL integration has ${parity.pgUnexpectedFailures} unexpected failure(s)`);
        }
    }

    const dagApps = Array.isArray(input.dagApps) ? input.dagApps : [];
    const dagEval = evaluateDagApps(
        dagApps,
        {
            isFullCertification,
            expectedDagAppIds: input.expectedDagAppIds,
            requireAllDagRepos,
            requireDownstreamPgParity,
        },
        blockingReasons,
        warnings
    );

    if (!isFullCertification) {
        warnings.push(
            `Diagnostic scope (${(input.diagnosticReasons || ['partial selection']).join('; ')}): cannot grant autonomous release clearance.`
        );
    }

    let verdict = 'HOLD';
    let releaseClearance = false;
    if (blockingReasons.length === 0) {
        if (isFullCertification) {
            verdict = 'PASS';
            releaseClearance = true;
        } else {
            verdict = 'DIAGNOSTIC_PASS';
            releaseClearance = false;
        }
    }

    const readinessLevel = computeReadinessLevel({
        verdict,
        isFullCertification,
        okBoot,
        okL1,
        okSql,
        okPg,
        okSec,
        okL3,
        dagEval,
    });

    return {
        schemaVersion: '2.2.0',
        generatedAt: input.generatedAt ?? new Date().toISOString(),
        verdict,
        releaseClearance,
        certificationScope,
        diagnosticReasons: input.diagnosticReasons ?? [],
        readinessLevel,
        candidate: input.candidate ?? {},
        mode: input.mode ?? 'full-report',
        profile: input.profile ?? 'core',
        totalDurationMs: input.totalDurationMs ?? 0,
        blockingReasons,
        warnings,
        dbParity: parity ?? null,
        layers,
        dagApps,
        totals: aggregateTotals(layers, dagApps),
    };
}

function computeReadinessLevel({ verdict, isFullCertification, okBoot, okL1, okSql, okPg, okSec, okL3, dagEval }) {
    if (verdict === 'PASS' && isFullCertification) {
        if (dagEval.allDownstreamVerified) {
            return 'L4-Release-Certified';
        }
        return 'L3-Core-Certified';
    }
    if (!okL1) {
        return 'L1-Inventoried';
    }
    if (!okBoot || !okSql || !okPg || !okSec) {
        return 'L2-Unit-Verified';
    }
    if (!okL3 || !isFullCertification) {
        return 'L3-Integration-Verified';
    }
    return 'L3-Integration-Verified';
}

function aggregateTotals(layers, dagApps) {
    let executed = 0;
    let passed = 0;
    let failed = 0;
    let skipped = 0;

    for (const layer of Object.values(layers)) {
        if (!layer) continue;
        executed += Number(layer.executed ?? 0);
        passed += Number(layer.passed ?? 0);
        failed += Number(layer.failed ?? 0);
        skipped += Number(layer.skipped ?? 0);
    }

    return {
        checksExecuted: executed,
        checksPassed: passed,
        checksFailed: failed,
        checksSkipped: skipped,
        dagAppsTotal: dagApps.length,
        dagAppsPassed: dagApps.filter((a) => a.status === 'passed').length,
        dagAppsFailed: dagApps.filter((a) => a.status === 'failed').length,
        dagAppsMissing: dagApps.filter((a) => a.status === 'missing').length,
    };
}

/** Render a Release Clearance Scorecard to human/PR-friendly Markdown. */
export function RenderScorecardMarkdown(scorecard) {
    const lines = [
        `# MemberJunction Full-Stack Release Clearance Scorecard`,
        ``,
        `- **Verdict:** **\`${scorecard.verdict}\`** (${scorecard.readinessLevel} · releaseClearance=\`${scorecard.releaseClearance}\`)`,
        `- **Scope:** \`${scorecard.certificationScope}\`${scorecard.diagnosticReasons?.length ? ` (${scorecard.diagnosticReasons.join(', ')})` : ''}`,
        `- **Generated:** ${scorecard.generatedAt}`,
        `- **Candidate SHA:** \`${scorecard.candidate?.sha || 'unknown'}\` (branch: \`${scorecard.candidate?.branch || 'unknown'}\`)`,
        `- **Profile / Mode:** \`${scorecard.profile}\` / \`${scorecard.mode}\``,
        `- **Total Duration:** ${(scorecard.totalDurationMs / 1000).toFixed(1)}s`,
        ``,
        `## Verification Layers`,
        ``,
        `| Layer | Status | Executed | Passed | Failed | Skipped | Duration | Notes |`,
        `|---|---|---:|---:|---:|---:|---:|---|`,
    ];

    for (const [key, layer] of Object.entries(scorecard.layers ?? {})) {
        if (!layer) continue;
        const dur = layer.durationMs != null ? `${(layer.durationMs / 1000).toFixed(1)}s` : '—';
        lines.push(
            `| \`${key}\` | **${String(layer.status).toUpperCase()}** | ${layer.executed ?? 0} | ${layer.passed ?? 0} | ${layer.failed ?? 0} | ${layer.skipped ?? 0} | ${dur} | ${layer.summary || layer.reason || ''} |`
        );
    }

    if (scorecard.dbParity) {
        const p = scorecard.dbParity;
        lines.push(
            ``,
            `## Dual-DBMS Parity (SQL Server vs PostgreSQL)`,
            ``,
            `- **Entities:** SQL Server \`${p.sqlEntityCount}\` vs PostgreSQL \`${p.pgEntityCount}\` (delta: \`${p.entityCountDelta}\`)`,
            `- **Tables:** SQL \`${p.sqlTableCount ?? 'n/a'}\` / PG \`${p.pgTableCount ?? 'n/a'}\``,
            `- **PG RLS Policies Compiled:** \`${p.pgRlsPolicyCount ?? 'n/a'}\``,
            `- **PG Unexpected Integration Failures:** \`${p.pgUnexpectedFailures ?? 0}\``
        );
    }

    if (scorecard.dagApps && scorecard.dagApps.length > 0) {
        lines.push(
            ``,
            `## 7-Layer BizApps OpenApp DAG Walk`,
            ``,
            `| Layer | App | Status | Manifest | Unit (P/F) | SQL/PG Migrations | Duration | Notes |`,
            `|---:|---|---|---|---|---:|---:|---|`
        );
        for (const app of scorecard.dagApps) {
            const mig = app.migrationParity
                ? `${app.migrationParity.sqlMigrations} / ${app.migrationParity.pgMigrations}${app.migrationParity.pgParityGap ? ' (GAP)' : ''}`
                : '—';
            const unitStr = app.unit ? `${app.unit.passed}/${app.unit.failed}` : '—';
            const manifestStr = app.id === 'mj' ? 'core' : app.manifestValid ? 'valid' : 'MISSING';
            const dur = app.durationMs != null ? `${(app.durationMs / 1000).toFixed(1)}s` : '—';
            lines.push(
                `| L${app.layer} | \`${app.id}\` | **${String(app.status).toUpperCase()}** | ${manifestStr} | ${unitStr} | ${mig} | ${dur} | ${app.summary || app.reason || ''} |`
            );
        }
    }

    if (scorecard.blockingReasons.length > 0) {
        lines.push(``, `## Blocking Reasons (Release HOLD)`, ``);
        for (const reason of scorecard.blockingReasons) {
            lines.push(`- ${reason}`);
        }
    }

    if (scorecard.warnings.length > 0) {
        lines.push(``, `## Warnings / Advisory Signals`, ``);
        for (const warn of scorecard.warnings) {
            lines.push(`- ${warn}`);
        }
    }

    lines.push('');
    return lines.join('\n');
}
