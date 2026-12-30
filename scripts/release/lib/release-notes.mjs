/**
 * Step 8: Deterministic Release Notes Extraction & Communications Renderer.
 *
 * Extracts newly consumed changesets strictly from the `.changeset/pre.json` diff between
 * `prevTag` and `targetRef` (zero truncation cap — fixing the Edge pre-mode bug where
 * `.changeset/` retains hundreds of prior changesets!) plus the `prevTag..targetRef` git
 * commit range.
 *
 * Generates:
 *   1. Canonical `releases/v<version>.md` draft conforming to `releases/README.md` and
 *      `.github/scripts/check-release-notes-shape.mjs` (H1, `## TL;DR`, BUSL 1.1 line for 6.x,
 *      Edge prerelease standing line when applicable, populated sections only).
 *   2. Ready-to-post Release Chat summary and Dev Group summary!
 *
 * Treats commit messages and changeset prose strictly as untrusted data (strips control chars
 * and neutralizes heading injection). Pure Node.js stdlib.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const BUSL_6X_STANDING_LINE =
    '> MemberJunction 6.x is released under the [Business Source License 1.1](https://github.com/MemberJunction/MJ/blob/next/LICENSE); ' +
    '5.x and earlier stay ISC. What the licence grants, and what needs certification, is in the ' +
    '[licence section of the v6 upgrade guide](https://github.com/MemberJunction/MJ/blob/next/UPGRADE-v6.0.md#license-change--read-this-first).';

function sanitizeSingleLine(text) {
    return String(text ?? '')
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .replace(/^#+\s*/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Extract the summary body (everything after the closing `---` frontmatter fence) from a
 * `.changeset/*.md` file.
 * @param {string} raw
 */
export function extractChangesetBody(raw) {
    const lines = String(raw ?? '').split(/\r?\n/);
    if (lines[0]?.trim() !== '---') return sanitizeSingleLine(raw);
    let endIdx = -1;
    for (let i = 1; i < lines.length; i++) {
        if (lines[i].trim() === '---') {
            endIdx = i;
            break;
        }
    }
    if (endIdx === -1) return '';
    const bodyLines = lines
        .slice(endIdx + 1)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    return sanitizeSingleLine(bodyLines.join(' '));
}

/**
 * Classify a single changeset/commit summary into a release-notes section.
 * @param {string} text
 * @returns {'features' | 'improvements' | 'fixes' | 'upgrade'}
 */
export function classifyNoteCategory(text) {
    const lower = text.toLowerCase();
    if (/\b(breaking|migration required|upgrade note|removed|deprecated|rename[ds]?\s+config)\b/.test(lower)) {
        return 'upgrade';
    }
    if (/^(fix|bug|hotfix|security|cve|patch|resolve[ds]?|prevent[ds]?)\b|\bfix(es|ed)?\b|\bsecurity\b/.test(lower)) {
        return 'fixes';
    }
    if (/^(feat|feature|add|introduce|support|new)\b|\bnew feature\b|\badds?\s+/.test(lower)) {
        return 'features';
    }
    return 'improvements';
}

function tryGit(repoRoot, args) {
    try {
        return execFileSync('git', args, {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            maxBuffer: 16 * 1024 * 1024,
        });
    } catch {
        return null;
    }
}

/**
 * Compute newly active/consumed changesets from `.changeset/pre.json` diff (zero cap!)
 * and fallback to git range `prevTag..targetRef` when not in pre-mode.
 *
 * @param {{ repoRoot: string, prevTag?: string | null, targetRef?: string }} opts
 */
export function collectReleaseNotesContext({
    repoRoot,
    prevTag = null,
    targetRef = 'HEAD',
    includePendingChangesets = false,
}) {
    const changesetDir = join(repoRoot, '.changeset');
    // A-M10: Always read `pre.json` from `targetRef` in git first (never blindly from working tree
    // when inspecting a historical/pinned tag!), falling back to disk only during pre-bump rehearsal.
    let currentPre = null;
    const targetPreRaw = tryGit(repoRoot, ['show', `${targetRef}:.changeset/pre.json`]);
    if (targetPreRaw) {
        try {
            currentPre = JSON.parse(targetPreRaw);
        } catch {
            currentPre = null;
        }
    } else if (includePendingChangesets) {
        const currentPrePath = join(changesetDir, 'pre.json');
        if (existsSync(currentPrePath)) {
            try {
                currentPre = JSON.parse(readFileSync(currentPrePath, 'utf8'));
            } catch {
                currentPre = null;
            }
        }
    }

    let prevPre = null;
    if (prevTag) {
        const prevPreRaw = tryGit(repoRoot, ['show', `${prevTag}:.changeset/pre.json`]);
        if (prevPreRaw) {
            try {
                prevPre = JSON.parse(prevPreRaw);
            } catch {
                prevPre = null;
            }
        }
    }

    const prevConsumed = new Set(Array.isArray(prevPre?.changesets) ? prevPre.changesets : []);
    const currentConsumed = new Set(Array.isArray(currentPre?.changesets) ? currentPre.changesets : []);

    // A-M10: Select strictly newly consumed changesets between prevTag and targetRef.
    // Only include unconsumed pending changesets from `targetRef` (or disk) during explicit pre-bump rehearsal!
    const selectedIds = new Set();
    for (const id of currentConsumed) {
        if (!prevConsumed.has(id)) selectedIds.add(id);
    }

    if (includePendingChangesets) {
        const treeListRaw = tryGit(repoRoot, ['ls-tree', '--name-only', `${targetRef}:.changeset`]);
        const candidateFiles = treeListRaw
            ? treeListRaw.split('\n').filter((f) => f.endsWith('.md') && f !== 'README.md').sort()
            : existsSync(changesetDir)
                ? readdirSync(changesetDir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort()
                : [];
        for (const fileName of candidateFiles) {
            const id = fileName.replace(/\.md$/, '');
            if (!currentConsumed.has(id) && !prevConsumed.has(id)) {
                selectedIds.add(id);
            }
        }
    }

    const changesets = [];
    for (const id of [...selectedIds].sort()) {
        let raw = tryGit(repoRoot, ['show', `${targetRef}:.changeset/${id}.md`]);
        if (!raw && includePendingChangesets) {
            const full = join(changesetDir, `${id}.md`);
            if (existsSync(full)) raw = readFileSync(full, 'utf8');
        }
        if (!raw) continue;
        const summary = extractChangesetBody(raw);
        if (!summary) continue;
        changesets.push({
            id,
            summary,
            category: classifyNoteCategory(summary),
        });
    }

    // Collect git commit subjects in prevTag..targetRef (bounded only by actual range, never head -50)
    const rangeSpec = prevTag ? `${prevTag}..${targetRef}` : `${targetRef}~20..${targetRef}`;
    const logOut = tryGit(repoRoot, ['log', '--no-merges', '--format=%h\t%s', rangeSpec]) ?? '';
    const commits = logOut
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [sha, ...rest] = line.split('\t');
            const subject = sanitizeSingleLine(rest.join('\t'));
            return { sha, subject, category: classifyNoteCategory(subject) };
        })
        .filter((c) => c.subject.length > 0);

    return {
        prevTag,
        targetRef,
        preMode: currentPre?.mode === 'pre',
        priorConsumedCount: prevConsumed.size,
        currentConsumedCount: currentConsumed.size,
        selectedChangesetCount: changesets.length,
        commitCount: commits.length,
        changesets,
        commits,
    };
}

/**
 * Render canonical `releases/v<version>.md` markdown conforming to `releases/README.md`
 * and `.github/scripts/check-release-notes-shape.mjs`, plus Release Chat & Dev Group summaries.
 *
 * @param {{
 *   version: string,
 *   mode: string,
 *   line: string,
 *   context: ReturnType<typeof collectReleaseNotesContext>,
 *   repoUrl?: string,
 * }} input
 */
export function renderReleaseNotesAndComms({
    version,
    mode,
    line,
    context,
    repoUrl = 'https://github.com/MemberJunction/MJ',
}) {
    const cleanVersion = version.replace(/^v/, '');
    const major = Number(cleanVersion.split('.')[0] || 0);
    const isEdge = cleanVersion.includes('-edge.');
    const isCyber = mode === 'lts-cyber-fast-track';

    const items =
        context.changesets.length > 0
            ? context.changesets.map((c) => ({ text: c.summary, category: c.category }))
            : context.commits.map((c) => ({ text: `${c.subject} (\`${c.sha}\`)`, category: c.category }));

    const buckets = {
        features: [],
        improvements: [],
        fixes: [],
        upgrade: [],
    };
    const seen = new Set();
    for (const item of items) {
        const key = item.text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        buckets[item.category].push(item.text);
    }

    // C2: Keep pre-disclosure titles neutral so embargoed release artifacts never announce CVEs before latest is live.
    const h1 = isEdge
        ? `# MemberJunction v${cleanVersion} Edge Release`
        : `# MemberJunction v${cleanVersion} Maintenance Release`;

    const parts = [];
    if (buckets.features.length > 0) parts.push(`${buckets.features.length} new feature(s)`);
    if (buckets.improvements.length > 0) parts.push(`${buckets.improvements.length} improvement(s)`);
    if (buckets.fixes.length > 0) parts.push(`${buckets.fixes.length} bug fix(es)`);
    const countPhrase = parts.length > 0 ? parts.join(', ') : 'targeted release engineering updates';

    const tldrSentence = isCyber
        ? `MemberJunction v${cleanVersion} delivers targeted maintenance fixes on \`${line}\` covering ${countPhrase}.`
        : `MemberJunction v${cleanVersion} ships ${countPhrase} from ${context.selectedChangesetCount} changeset(s) on \`${line}\`.`;

    const mdLines = [h1, '', '## TL;DR', tldrSentence];
    if (buckets.upgrade.length > 0) {
        mdLines.push('', '**Upgrade Notes apply:** Review the Upgrade Notes section before deploying.');
    }
    if (isEdge) {
        mdLines.push('', 'Edge builds are prereleases published under the `edge` npm dist-tag.');
    }
    if (major >= 6) {
        mdLines.push('', BUSL_6X_STANDING_LINE);
    }

    if (buckets.features.length > 0) {
        mdLines.push('', '## New Features');
        for (const f of buckets.features) mdLines.push(`- ${f}`);
    }
    if (buckets.improvements.length > 0) {
        mdLines.push('', '## Improvements');
        for (const imp of buckets.improvements) mdLines.push(`- ${imp}`);
    }
    if (buckets.fixes.length > 0) {
        mdLines.push('', '## Bug Fixes');
        for (const fix of buckets.fixes) mdLines.push(`- ${fix}`);
    }
    if (buckets.upgrade.length > 0) {
        mdLines.push('', '## Upgrade Notes');
        for (const u of buckets.upgrade) mdLines.push(`- ${u}`);
    }
    // Guarantee at least one body section beyond TL;DR if a dry-run repo has 0 changesets & 0 commits
    if (
        buckets.features.length === 0 &&
        buckets.improvements.length === 0 &&
        buckets.fixes.length === 0 &&
        buckets.upgrade.length === 0
    ) {
        mdLines.push('', '## Improvements', `- Release hygiene and packaging verification for v${cleanVersion}.`);
    }

    const markdown = `${mdLines.join('\n')}\n`;
    const releaseTagUrl = `${repoUrl}/releases/tag/v${cleanVersion}`;

    const releaseChatSummary = [
        `**MemberJunction v${cleanVersion} Published** (\`${line}\`)`,
        tldrSentence,
        `GitHub Release: ${releaseTagUrl}`,
        `Canonical Notes: \`releases/v${cleanVersion}.md\``,
    ].join('\n');

    const devGroupSummary = [
        `### MemberJunction v${cleanVersion} — Engineering Summary`,
        '',
        tldrSentence,
        '',
        `- **Changesets Included:** ${context.selectedChangesetCount} (pre.json delta; zero truncation cap)`,
        `- **Breakdown:** ${buckets.features.length} feature(s), ${buckets.improvements.length} improvement(s), ${buckets.fixes.length} fix(es), ${buckets.upgrade.length} upgrade note(s)`,
        `- **Release Link:** ${releaseTagUrl}`,
    ].join('\n');

    return {
        targetFilePath: `releases/v${cleanVersion}.md`,
        markdown,
        releaseChatSummary,
        devGroupSummary,
        counts: {
            features: buckets.features.length,
            improvements: buckets.improvements.length,
            fixes: buckets.fixes.length,
            upgrade: buckets.upgrade.length,
        },
    };
}

/**
 * Execute Step 8: Release Notes & Comms.
 */
export async function runReleaseNotesAndComms({
    repoRoot,
    version,
    mode,
    line,
    prevTag = null,
    targetRef = 'HEAD',
    outputDir = null,
    includePendingChangesets = false,
}) {
    let resolvedPrevTag = prevTag;
    if (!resolvedPrevTag) {
        // A-M7: Describe from `targetRef^` first when targetRef itself is tagged so we find the
        // PREVIOUS release tag instead of `targetRef` itself (which yields 0 changesets!).
        const exactTagAtTarget = tryGit(repoRoot, ['describe', '--tags', '--exact-match', '--match', 'v*', targetRef]);
        const baseRef = exactTagAtTarget ? `${targetRef}^` : targetRef;
        const desc = tryGit(repoRoot, ['describe', '--tags', '--abbrev=0', '--match', 'v*', baseRef]);
        if (desc) resolvedPrevTag = desc.trim();
    }

    const context = collectReleaseNotesContext({
        repoRoot,
        prevTag: resolvedPrevTag,
        targetRef,
        includePendingChangesets,
    });
    const rendered = renderReleaseNotesAndComms({ version, mode, line, context });

    let writtenPath = null;
    if (outputDir) {
        writtenPath = join(outputDir, `v${version.replace(/^v/, '')}.md`);
        mkdirSync(dirname(writtenPath), { recursive: true, mode: 0o700 });
        writeFileSync(writtenPath, rendered.markdown, { encoding: 'utf8', mode: 0o600 });
        writeFileSync(join(outputDir, 'release-chat-summary.md'), `${rendered.releaseChatSummary}\n`, { encoding: 'utf8', mode: 0o600 });
        writeFileSync(join(outputDir, 'dev-group-summary.md'), `${rendered.devGroupSummary}\n`, { encoding: 'utf8', mode: 0o600 });
    }

    return {
        status: 'passed',
        ok: true,
        targetFilePath: rendered.targetFilePath,
        writtenPath,
        prevTag: resolvedPrevTag,
        contextSummary: {
            preMode: context.preMode,
            priorConsumedCount: context.priorConsumedCount,
            currentConsumedCount: context.currentConsumedCount,
            selectedChangesetCount: context.selectedChangesetCount,
            commitCount: context.commitCount,
        },
        counts: rendered.counts,
        releaseChatSummary: rendered.releaseChatSummary,
        devGroupSummary: rendered.devGroupSummary,
        markdownPreview: rendered.markdown.slice(0, 1200),
        summary:
            `Rendered ${rendered.targetFilePath} (${context.selectedChangesetCount} changeset(s), ` +
            `${rendered.counts.features} feat / ${rendered.counts.improvements} imp / ${rendered.counts.fixes} fix) + Release Chat & Dev Group summaries`,
    };
}
