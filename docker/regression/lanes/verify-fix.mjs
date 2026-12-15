#!/usr/bin/env node
/**
 * Steps of the verify run that need no stack. `verify-fix.sh` calls them:
 *   needs   --fix <dir>                      exit code 0 when the fix needs a verify run, 3 when not
 *   overlay --sql <port> --api <port> --explorer <port>     prints the compose overlay
 *   record  --fix <dir> --test "<name>" --branch <name> --run <folder> [--results <file>]
 *                                            writes verify.json, adds the section to pr-body.md;
 *                                            exit code 0 when the test passed, 1 when not
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ReadVerdict } from './lib/fix.mjs';
import { ReadResults } from './lib/results.mjs';
import { BuildVerifyOverlay, BuildVerifySection, NeedsVerify, VerifyOutcome } from './lib/verify.mjs';

const NOT_NEEDED_EXIT = 3;

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
        fix: { type: 'string' }, test: { type: 'string' }, branch: { type: 'string' }, run: { type: 'string' },
        results: { type: 'string' }, sql: { type: 'string' }, api: { type: 'string' }, explorer: { type: 'string' },
    },
});

function readIfExists(path) {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

function writeVerify(fixDir, value) {
    writeFileSync(join(fixDir, 'verify.json'), `${JSON.stringify(value, null, 2)}\n`);
}

const commands = {
    needs: () => {
        const verdict = ReadVerdict(readIfExists(join(values.fix, 'verdict.json')));
        if (NeedsVerify(verdict, readIfExists(join(values.fix, 'changed-files.txt')) ?? '')) return 0;
        writeVerify(values.fix, { Verified: false, Status: 'not-needed', Reason: `Verdict ${verdict.verdict} with no change to verify.` });
        return NOT_NEEDED_EXIT;
    },
    overlay: () => {
        process.stdout.write(BuildVerifyOverlay({ Sql: values.sql, Api: values.api, Explorer: values.explorer }));
        return 0;
    },
    record: () => {
        const resultsText = values.results ? readIfExists(values.results) : undefined;
        const results = resultsText ? ReadResults(JSON.parse(resultsText)) : undefined;
        const outcome = VerifyOutcome(results, values.test);
        writeVerify(values.fix, { ...outcome, Test: values.test, Branch: values.branch, Run: values.run });
        appendFileSync(join(values.fix, 'pr-body.md'), BuildVerifySection(outcome, { testName: values.test, branch: values.branch, runDir: values.run }));
        console.log(outcome.Verified ? 'verified' : `not verified (${outcome.Status}): ${outcome.Reason}`);
        return outcome.Verified ? 0 : 1;
    },
};

const command = commands[positionals[0]];
if (!command) {
    console.error(`Usage: verify-fix.mjs <${Object.keys(commands).join('|')}> ...`);
    process.exit(2);
}
process.exit(command());
