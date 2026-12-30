/**
 * Post-publish back-merge entry point: main -> next, then refresh pnpm-lock.yaml with the
 * @memberjunction/* versions publish.yml just pushed to npm.
 *
 * Includes a bounded push retry loop (fetching the latest remote `next` and re-running the
 * merge if a parallel LTS release pushed a `release-lines.json` bookkeeping commit to `next`
 * between fetch and push). Never force-pushes.
 */
import { simpleGit } from 'simple-git';
import { mergeMainIntoNext, refreshLockfile, LOCKFILE, nextPushRemote } from './back-merge.mjs';

const MAX_PUSH_ATTEMPTS = 3;

async function main() {
    const git = simpleGit();
    const remote = nextPushRemote();

    for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
        console.log(`Fetching and merging main branch (attempt ${attempt}/${MAX_PUSH_ATTEMPTS})...`);
        const { lockfileConflicted, manifestsResolved, metadataResolved } = await mergeMainIntoNext(git);
        if (lockfileConflicted) {
            console.log(`${LOCKFILE} conflicted — regenerating it from the merged manifests.`);
        }
        if (manifestsResolved.length > 0) {
            console.log(`Resolved ${manifestsResolved.length} version-only package.json conflict(s) — ${LOCKFILE} must follow them.`);
        }
        if (metadataResolved.length > 0) {
            console.log(`Resolved ${metadataResolved.length} metadata JSON conflict(s) cleanly.`);
        }

        await refreshLockfile(git, { required: lockfileConflicted || manifestsResolved.length > 0 });

        console.log(`\nPushing to ${remote}/next...`);
        try {
            await git.push(remote, 'HEAD:next');
            console.log(`Successfully merged main and updated ${LOCKFILE} in next branch`);
            return;
        } catch (pushErr) {
            const msg = String(pushErr?.message ?? pushErr);
            // R2-L2: Match only non-fast-forward / fetch-first races (never ruleset denials),
            // and only reset --hard inside CI so a local developer never loses uncommitted work.
            const isNonFastForward = /non-fast-forward|fetch first/i.test(msg);
            if (!isNonFastForward || !process.env.CI || attempt === MAX_PUSH_ATTEMPTS) {
                throw pushErr;
            }
            console.warn(
                `Push to ${remote}/next raced with another commit on next (attempt ${attempt}/${MAX_PUSH_ATTEMPTS}) — resetting to latest origin/next and retrying...`
            );
            await git.fetch('origin', 'next');
            await git.reset(['--hard', 'origin/next']);
        }
    }
}

main().catch((err) => {
    console.error(`FAIL ${err.message}`);
    process.exit(1);
});
