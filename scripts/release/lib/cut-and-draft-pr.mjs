/**
 * Step 2 (Step 3 in sequence after cyber ordering): Cut Prep Branch & Open Draft Release PR.
 *
 * Security / Embargo & Idempotency Guarantees:
 *   - For `lts-cyber-fast-track` on the production `latest` line (Wave #1 under embargo),
 *     NEVER pushes a public prep branch or opens a public PR (which would disclose the security
 *     fix before `latest` is live!). Instead records `embargoPrivateAdvisoryMode: true` and
 *     instructs merging straight from the private GitHub Security Advisory fork.
 *   - For post-embargo cyber waves, uses neutral branch and PR names (`release/vX.Y.Z-prep`,
 *     `chore(release): vX.Y.Z`) so no public string leaks security metadata prematurely.
 *   - Idempotent on repeat/`--resume`: verifies any pre-existing local prep branch points at
 *     `verifiedSha` (failing closed on SHA mismatch!) and reuses an already-open PR for that head.
 *
 * Pure Node.js stdlib.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkMixedChangesets } from './mixed-changeset-guard.mjs';
import { loadCanonicalReleaseLinesWithMeta } from './release-lines-loader.mjs';

const RX_EDGE = /^(\d+)\.(\d+)\.(\d+)-edge\.(\d+)$/;
const RX_SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function computeReleaseTarget({ repoRoot, mode, line, strictOriginNext = false }) {
    const { doc: releaseLines, source: ledgerSource, sourceCommitSha: ledgerCommitSha } =
        loadCanonicalReleaseLinesWithMeta(repoRoot, { strictOriginNext });
    const preJsonPath = join(repoRoot, '.changeset', 'pre.json');
    const preJson = existsSync(preJsonPath) ? JSON.parse(readFileSync(preJsonPath, 'utf8')) : null;
    const serverPkgPath = join(repoRoot, 'packages', 'MJServer', 'package.json');
    const fallbackPkgPath = join(repoRoot, 'package.json');
    const currentPkg = existsSync(serverPkgPath)
        ? JSON.parse(readFileSync(serverPkgPath, 'utf8'))
        : existsSync(fallbackPkgPath)
            ? JSON.parse(readFileSync(fallbackPkgPath, 'utf8'))
            : { version: '0.0.0' };

    const isLtsLine = line.startsWith('lts/');
    let targetVersion;
    let distTag;
    let baseBranch;
    let prepBranch;
    let prevVersion;
    let ownsLatest = false;

    if (isLtsLine) {
        const lineSuffix = line.slice('lts/'.length);
        let lineKey = null;
        if (releaseLines?.lines) {
            if (releaseLines.lines[lineSuffix] && releaseLines.lines[lineSuffix].status !== 'eol') {
                lineKey = lineSuffix;
            } else {
                const candidates = Object.entries(releaseLines.lines)
                    .filter(([k, meta]) => (k === lineSuffix || k.startsWith(`${lineSuffix}.`)) && meta?.status !== 'eol')
                    .map(([k]) => k)
                    .sort((a, b) => {
                        const pa = a.split('.').map(Number);
                        const pb = b.split('.').map(Number);
                        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
                            const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
                            if (diff !== 0) return diff;
                        }
                        return 0;
                    });
                if (candidates.length > 0) {
                    lineKey = candidates[0];
                } else {
                    const matchedAny = Object.keys(releaseLines.lines).filter(
                        (k) => k === lineSuffix || k.startsWith(`${lineSuffix}.`) 
                    );
                    if (matchedAny.length > 0) {
                        throw new Error(
                            `line "${line}" is EOL in release-lines.json (${matchedAny.join(', ')}) — refusing to plan a release on an EOL line`
                        );
                    }
                }
            }
        }
        const lineMeta = lineKey ? releaseLines?.lines?.[lineKey] : null;
        prevVersion = lineMeta?.newest ?? currentPkg.version;
        const m = RX_SEMVER.exec(prevVersion);
        if (!m) {
            throw new Error(`cannot derive next LTS patch version from "${prevVersion}" on line "${line}"`);
        }
        targetVersion = `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
        ownsLatest = lineMeta?.status === 'certified';
        distTag = ownsLatest ? 'latest' : `lts-${lineSuffix}`;
        baseBranch = line;
        // Neutral branch name (never advertise security/cyber status on public branches)
        prepBranch = `release/v${targetVersion}-prep`;
    } else {
        const csCheck = checkMixedChangesets({ repoRoot, line });
        const csSummaryEarly = csCheck.summary;
        const pkgVer = typeof currentPkg.version === 'string' ? currentPkg.version : '';
        const pkgSem = RX_SEMVER.exec(pkgVer);
        const pkgEdge = RX_EDGE.exec(pkgVer);
        const ledgerEdgeNewest = releaseLines?.edge?.newest ?? null;
        const ledgerEdge = ledgerEdgeNewest ? RX_EDGE.exec(ledgerEdgeNewest) : null;

        // Read pre-mode base versions from .changeset/pre.json so major/minor escalation matches
        // @changesets/assemble-release-plan (which bumps relative to initialVersions rather than
        // incrementing the current prerelease major on every subsequent major changeset).
        const preInitialVer =
            preJson?.mode === 'pre' && preJson?.initialVersions && typeof preJson.initialVersions === 'object'
                ? (typeof currentPkg.name === 'string' && typeof preJson.initialVersions[currentPkg.name] === 'string'
                      ? preJson.initialVersions[currentPkg.name]
                      : typeof preJson.initialVersions['@memberjunction/server'] === 'string'
                        ? preJson.initialVersions['@memberjunction/server']
                        : typeof preJson.initialVersions['@memberjunction/core'] === 'string'
                          ? preJson.initialVersions['@memberjunction/core']
                          : Object.values(preJson.initialVersions).find((v) => typeof v === 'string' && RX_SEMVER.test(v)) ?? null)
                : null;
        const preInitialSem = preInitialVer ? RX_SEMVER.exec(preInitialVer) : null;

        const computeNextEdgeFromActive = (edgeMatch) => {
            const curMaj = Number(edgeMatch[1]);
            const curMin = Number(edgeMatch[2]);
            const curPat = Number(edgeMatch[3]);
            const nextEdgeNum = Number(edgeMatch[4]) + 1;
            if (csSummaryEarly.major > 0) {
                const targetMaj = preInitialSem
                    ? Math.max(curMaj, Number(preInitialSem[1]) + 1)
                    : (curMin === 0 && curPat === 0 ? curMaj : curMaj + 1);
                return {
                    targetVersion: `${targetMaj}.0.0-edge.${nextEdgeNum}`,
                    prepBranch: `release/v${targetMaj}.0-edge${nextEdgeNum}-prep`,
                };
            }
            if (
                preInitialSem &&
                csSummaryEarly.minor > 0 &&
                curMaj === Number(preInitialSem[1]) &&
                curMin === Number(preInitialSem[2]) &&
                curPat > 0
            ) {
                const targetMin = curMin + 1;
                return {
                    targetVersion: `${curMaj}.${targetMin}.0-edge.${nextEdgeNum}`,
                    prepBranch: `release/v${curMaj}.${targetMin}-edge${nextEdgeNum}-prep`,
                };
            }
            return {
                targetVersion: `${curMaj}.${curMin}.${curPat}-edge.${nextEdgeNum}`,
                prepBranch: `release/v${curMaj}.${curMin}-edge${nextEdgeNum}-prep`,
            };
        };

        // Right after a candidate cut (`candidate-cut.mjs reenter`), the workspace manifests
        // carry the cut stable version `X.Y.0` and `.changeset/pre.json` is freshly re-entered
        // (`mode: 'pre'`, `changesets: []`), while `release-lines.json` still lists the closed
        // stream's `X.Y.0-edge.N`. Compute the NEW stream `X.(Y+1).0-edge.0` (or major/patch
        // matching active unconsumed changesets) instead of targeting the closed stream!
        const freshPreAfterCut =
            preJson?.mode === 'pre' &&
            Boolean(pkgSem) &&
            (!ledgerEdge || (Number(ledgerEdge[1]) === Number(pkgSem[1]) && Number(ledgerEdge[2]) <= Number(pkgSem[2])));

        if (freshPreAfterCut) {
            prevVersion = pkgVer;
            const maj = Number(pkgSem[1]);
            const min = Number(pkgSem[2]);
            const pat = Number(pkgSem[3]);
            if (csSummaryEarly.major > 0) {
                targetVersion = `${maj + 1}.0.0-edge.0`;
                prepBranch = `release/v${maj + 1}.0-edge0-prep`;
            } else if (csSummaryEarly.minor > 0 || csSummaryEarly.patch === 0) {
                targetVersion = `${maj}.${min + 1}.0-edge.0`;
                prepBranch = `release/v${maj}.${min + 1}-edge0-prep`;
            } else {
                targetVersion = `${maj}.${min}.${pat + 1}-edge.0`;
                prepBranch = `release/v${maj}.${min}-edge0-prep`;
            }
        } else if (
            pkgEdge &&
            (!ledgerEdge ||
                Number(pkgEdge[1]) > Number(ledgerEdge[1]) ||
                (Number(pkgEdge[1]) === Number(ledgerEdge[1]) && Number(pkgEdge[2]) > Number(ledgerEdge[2])))
        ) {
            prevVersion = pkgVer;
            const next = computeNextEdgeFromActive(pkgEdge);
            targetVersion = next.targetVersion;
            prepBranch = next.prepBranch;
        } else {
            prevVersion = ledgerEdgeNewest ?? pkgVer;
            const edgeMatch = RX_EDGE.exec(prevVersion);
            if (edgeMatch) {
                const next = computeNextEdgeFromActive(edgeMatch);
                targetVersion = next.targetVersion;
                prepBranch = next.prepBranch;
            } else {
                const sem = RX_SEMVER.exec(prevVersion);
                if (!sem) {
                    throw new Error(`cannot derive next Edge version from "${prevVersion}"`);
                }
                const nextMinor = Number(sem[2]) + 1;
                targetVersion = `${sem[1]}.${nextMinor}.0-edge.0`;
                prepBranch = `release/v${sem[1]}.${nextMinor}-edge0-prep`;
            }
        }
        distTag = preJson?.mode === 'pre' && preJson?.tag ? preJson.tag : 'edge';
        baseBranch = 'main';
    }

    const csSummary = checkMixedChangesets({ repoRoot, line }).summary;
    const embargoPrivateAdvisoryMode = mode === 'lts-cyber-fast-track' && ownsLatest;
    return {
        mode,
        line,
        prevVersion,
        targetVersion,
        tagName: `v${targetVersion}`,
        distTag,
        ownsLatest,
        embargoPrivateAdvisoryMode,
        baseBranch,
        prepBranch,
        isPrerelease: targetVersion.includes('-edge.'),
        ledgerSource,
        ledgerCommitSha,
        activeChangesetsSummary: csSummary,
    };
}

function countCommitsAheadOfBase(repoRoot, baseBranch, headRef) {
    for (const candidate of [`origin/${baseBranch}`, baseBranch]) {
        try {
            const out = execFileSync('git', ['rev-list', '--count', `${candidate}..${headRef}`], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            }).trim();
            const n = Number(out);
            if (Number.isFinite(n)) return n;
        } catch {
            // Try next candidate
        }
    }
    return null;
}

export function buildDraftPrBody({ target, pinnedSha, runId, preflightPassed }) {
    const preflightBox = preflightPassed ? '[x]' : '[ ]';
    return [
        `## Release Prep: \`${target.tagName}\``,
        '',
        `- **Line:** \`${target.line}\` -> \`${target.baseBranch}\``,
        `- **Pinned Source SHA:** \`${pinnedSha}\``,
        `- **Target npm dist-tag:** \`${target.distTag}\``,
        `- **Release Train Run ID:** \`${runId}\``,
        '',
        '### Automated Checklist',
        `- ${preflightBox} Preflight checks (hygiene, live parallel npm inventory, mixed-changeset guard, AI models)`,
        '- [x] Draft PR opened immediately at cut time (triggers real `changes.yml` early)',
        '- [ ] Pre-publish version bump & immutable `pre-publish-checkpoint.json` verified',
        '- [ ] Isolated worktree back-merge rehearsal clean (0 unresolvable conflicts)',
        '- [ ] Full validation & dual-DB integration checks green on final prep SHA',
        '- [ ] Human release team approval (`release-approval` environment / PR review)',
    ].join('\n');
}

export async function runCutAndDraftPr({
    repoRoot,
    mode,
    line,
    pinnedSha,
    runId,
    dryRun,
    preflightPassed = false,
    verifiedEmbargoPublished = false,
    persistedTarget = null,
    persistedEmbargoObligation = false,
}) {
    // Reuse persistedTarget on resume so advancing the ledger after private publish
    // NEVER bumps 6.2.9 -> 6.2.10 or drops an active embargo obligation when ownership flips!
    const computed = persistedTarget
        ? structuredClone(persistedTarget)
        : computeReleaseTarget({ repoRoot, mode, line, strictOriginNext: !dryRun });
    const target = {
        ...computed,
        embargoPrivateAdvisoryMode: Boolean(computed.embargoPrivateAdvisoryMode || persistedEmbargoObligation),
    };

    const verifiedSha = execFileSync('git', ['rev-parse', '--verify', `${pinnedSha}^{commit}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

    // C2 & Under embargo (lts-cyber-fast-track on production `latest` line), NEVER push a
    // public prep branch, NEVER open a public PR, and NEVER merge the private advisory fork into
    // public GitHub BEFORE npm `latest` is verified live!
    if (target.embargoPrivateAdvisoryMode) {
        const embargoCommands = [
            '# Embargo active for production `latest` line — DO NOT push a public prep branch, open a public PR, or merge into public GitHub BEFORE npm latest is live.',
            `# 1. Build, verify, and publish ${target.tagName} to npm 'latest' from the private Security Advisory fork / private publishing channel.`,
            `# 2. Verify @memberjunction/core@${target.targetVersion} is live under npm dist-tag 'latest'.`,
            `# 3. ONLY AFTER npm 'latest' is live, merge the advisory fork into public ${target.baseBranch} and re-run with --verified-embargo-published.`,
        ];
        if (!dryRun && !verifiedEmbargoPublished) {
            return {
                status: 'reconciling',
                ok: true,
                dryRun: false,
                embargoPrivateAdvisoryMode: true,
                embargoHandoffRequired: true,
                handoffAction: 'PRIVATE_PUBLICATION_HANDOFF',
                target,
                pinnedSha: verifiedSha,
                draftPr: null,
                plannedCommands: embargoCommands,
                summary:
                    `EMBARGO HANDOFF REQUIRED for ${target.tagName} (${target.line} owns latest): halted before any public push/merge. ` +
                    `Publish ${target.tagName} from the private Security Advisory channel and verify npm 'latest' is live FIRST, then resume with --verified-embargo-published.`,
            };
        }
        return {
            status: 'passed',
            ok: true,
            dryRun,
            embargoPrivateAdvisoryMode: true,
            embargoHandoffRequired: !verifiedEmbargoPublished,
            postPublishDirectReconcile: Boolean(verifiedEmbargoPublished),
            handoffAction: verifiedEmbargoPublished ? 'POST_PUBLISH_PUBLIC_SYNC' : 'PRIVATE_PUBLICATION_HANDOFF',
            target,
            pinnedSha: verifiedSha,
            draftPr: null,
            plannedCommands: embargoCommands,
            summary: verifiedEmbargoPublished
                ? `Embargo verified published for ${target.tagName} (${target.line}): cleared for post-publish reconciliation (no re-versioning)`
                : `[dry-run] Embargo guard active for ${target.tagName} (${target.line} owns latest): halted at PRIVATE_PUBLICATION_HANDOFF (0 public branches/PRs/merges until npm latest is live)`,
        };
    }

    let existingBranchSha = null;
    try {
        existingBranchSha = execFileSync('git', ['rev-parse', '--verify', `refs/heads/${target.prepBranch}`], {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
    } catch {
        existingBranchSha = null;
    }

    // Fail closed if an existing local prep branch points at a different SHA than pinnedSha
    if (existingBranchSha && existingBranchSha !== verifiedSha) {
        return {
            status: 'failed',
            ok: false,
            dryRun,
            target,
            pinnedSha: verifiedSha,
            existingBranchSha,
            summary:
                `Prep branch "${target.prepBranch}" already exists locally at ${existingBranchSha.slice(0, 10)}, ` +
                `which differs from pinnedSha ${verifiedSha.slice(0, 10)} — refusing to push mismatched branch`,
        };
    }

    // Neutral PR title (C2: never advertise "cyber fast-track" or "security" in public PR titles)
    const prTitle = `chore(release): ${target.tagName} (${target.line} -> ${target.baseBranch})`;
    const prBody = buildDraftPrBody({ target, pinnedSha: verifiedSha, runId, preflightPassed });

    // On LTS lines (or cyber Edge cut from origin/main), prep starts at the exact tip of
    // baseBranch (0 commits ahead), so GitHub rejects `gh pr create` with "No commits between...".
    // Defer Draft PR creation until prep-version-and-checkpoint pushes the version bump commit!
    const commitsAheadOfBase = countCommitsAheadOfBase(repoRoot, target.baseBranch, verifiedSha);
    const prDeferredUntilBump = commitsAheadOfBase === 0;

    if (dryRun) {
        const plannedCommands = [
            `git checkout --no-track -b ${target.prepBranch} ${verifiedSha}`,
            `git push -u origin ${target.prepBranch}`,
            ...(prDeferredUntilBump
                ? [`# Draft PR deferred until prep-version-and-checkpoint pushes version bump (0 commits ahead of ${target.baseBranch})`]
                : [`gh pr create --draft --base ${target.baseBranch} --head ${target.prepBranch} --title "${prTitle}"`]),
        ];
        return {
            status: 'passed',
            ok: true,
            dryRun: true,
            embargoPrivateAdvisoryMode: false,
            prDeferredUntilBump,
            commitsAheadOfBase,
            target,
            pinnedSha: verifiedSha,
            branchExistsLocally: Boolean(existingBranchSha),
            plannedCommands,
            draftPr: {
                draft: true,
                deferredUntilBump: prDeferredUntilBump,
                base: target.baseBranch,
                head: target.prepBranch,
                title: prTitle,
                bodyPreview: prBody,
                url: null,
            },
            summary: prDeferredUntilBump
                ? `[dry-run] Planned prep branch "${target.prepBranch}" from ${verifiedSha.slice(0, 10)} (Draft PR into "${target.baseBranch}" deferred until version bump commit)`
                : `[dry-run] Planned prep branch "${target.prepBranch}" from ${verifiedSha.slice(0, 10)} and Draft PR into "${target.baseBranch}" for ${target.tagName}`,
        };
    }

    if (!existingBranchSha) {
        execFileSync('git', ['checkout', '--no-track', '-b', target.prepBranch, verifiedSha], {
            cwd: repoRoot,
            stdio: 'inherit',
        });
    } else {
        execFileSync('git', ['checkout', target.prepBranch], { cwd: repoRoot, stdio: 'inherit' });
    }
    execFileSync('git', ['push', '-u', 'origin', target.prepBranch], { cwd: repoRoot, stdio: 'inherit' });

    if (prDeferredUntilBump) {
        return {
            status: 'passed',
            ok: true,
            dryRun: false,
            embargoPrivateAdvisoryMode: false,
            prDeferredUntilBump: true,
            commitsAheadOfBase,
            target,
            pinnedSha: verifiedSha,
            branchExistsLocally: Boolean(existingBranchSha),
            draftPr: {
                draft: true,
                deferredUntilBump: true,
                base: target.baseBranch,
                head: target.prepBranch,
                title: prTitle,
                url: null,
            },
            summary: `Cut & pushed "${target.prepBranch}" from ${verifiedSha.slice(0, 10)} (0 commits ahead of ${target.baseBranch}; Draft PR will open after prep-version-and-checkpoint pushes bump)`,
        };
    }

    const prUrl = ensureDraftReleasePr({
        repoRoot,
        baseBranch: target.baseBranch,
        prepBranch: target.prepBranch,
        prTitle,
        prBody,
    });

    return {
        status: 'passed',
        ok: true,
        dryRun: false,
        embargoPrivateAdvisoryMode: false,
        prDeferredUntilBump: false,
        commitsAheadOfBase,
        target,
        pinnedSha: verifiedSha,
        branchExistsLocally: Boolean(existingBranchSha),
        draftPr: {
            draft: true,
            deferredUntilBump: false,
            base: target.baseBranch,
            head: target.prepBranch,
            title: prTitle,
            url: prUrl,
        },
        summary: `Cut "${target.prepBranch}" from ${verifiedSha.slice(0, 10)} and ensured Draft PR ${prUrl}`,
    };
}

/**
 * Idempotently create or reuse an open Draft Release PR for `prepBranch -> baseBranch`.
 */
export function ensureDraftReleasePr({ repoRoot, baseBranch, prepBranch, prTitle, prBody }) {
    try {
        const existingJson = execFileSync(
            'gh',
            ['pr', 'list', '--head', prepBranch, '--base', baseBranch, '--state', 'open', '--json', 'url'],
            { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const existingPrs = JSON.parse(existingJson);
        if (Array.isArray(existingPrs) && existingPrs.length > 0 && existingPrs[0].url) {
            return existingPrs[0].url;
        }
    } catch {
        // Fall through to create PR
    }

    return execFileSync(
        'gh',
        [
            'pr',
            'create',
            '--draft',
            '--base',
            baseBranch,
            '--head',
            prepBranch,
            '--title',
            prTitle,
            '--body',
            prBody,
        ],
        { cwd: repoRoot, encoding: 'utf8' }
    ).trim();
}
