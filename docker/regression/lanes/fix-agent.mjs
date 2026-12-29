#!/usr/bin/env node
/**
 * Steps of the fix agent that need no agent. `fix-agent.sh` calls them:
 *   branch  --test "<name>"                                  prints the branch name
 *   prompt  --test "<name>" --package <dir> --output <dir> --worktree <dir> --source <dir> [--dirty]
 *                                                            prints the prompt
 *   verdict --output <dir>                                   prints the verdict as one line
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BuildFixPrompt, FixBranchName, ReadVerdict } from './lib/fix.mjs';

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
        test: { type: 'string' }, package: { type: 'string' }, output: { type: 'string' },
        worktree: { type: 'string' }, source: { type: 'string' }, dirty: { type: 'boolean' },
    },
});

const commands = {
    branch: () => console.log(FixBranchName(values.test)),
    prompt: () => console.log(BuildFixPrompt({
        testName: values.test, packageDir: values.package, outputDir: values.output,
        worktree: values.worktree, sourceCheckout: values.source, sourceIsDirty: values.dirty === true,
    })),
    verdict: () => {
        const path = join(values.output, 'verdict.json');
        const verdict = ReadVerdict(existsSync(path) ? readFileSync(path, 'utf8') : undefined);
        console.log(`${verdict.verdict}: ${verdict.summary}`);
    },
};

const command = commands[positionals[0]];
if (!command) {
    console.error(`Usage: fix-agent.mjs <${Object.keys(commands).join('|')}> ...`);
    process.exit(2);
}
command();
