/**
 * @fileoverview Pick suite tests by name
 * @module @memberjunction/testing-cli
 */

import { UUIDSet } from '@memberjunction/global';

/** The IDs of the named tests, and the names no test has. */
export interface SelectedSuiteTests {
    Ids: string[];
    Missing: string[];
}

/**
 * Find the tests with the given names. A name matches exactly, after the spaces around it are removed.
 * Empty names are ignored. The IDs come back in the order of `names`.
 */
export function SelectSuiteTestsByName(tests: ReadonlyArray<{ ID: string; Name: string }>, names: ReadonlyArray<string>): SelectedSuiteTests {
    const result: SelectedSuiteTests = { Ids: [], Missing: [] };
    for (const raw of names) {
        const name = raw.trim();
        if (!name) {
            continue;
        }
        const test = tests.find(t => t.Name === name);
        if (test) {
            result.Ids.push(test.ID);
        } else {
            result.Missing.push(name);
        }
    }
    return result;
}

/**
 * Resolves the subset of suite test IDs after applying optional `--test` inclusion and
 * `--exclude-test` exclusion filters. Returns `undefined` when neither filter specifies
 * any non-empty test names, meaning the whole suite should run.
 */
export function FilterSuiteTestsByNames(
    tests: ReadonlyArray<{ ID: string; Name: string }>,
    includeNames?: ReadonlyArray<string>,
    excludeNames?: ReadonlyArray<string>,
): string[] | undefined {
    const hasInclude = Boolean(includeNames?.some(n => n.trim().length > 0));
    const hasExclude = Boolean(excludeNames?.some(n => n.trim().length > 0));
    if (!hasInclude && !hasExclude) {
        return undefined;
    }

    let candidateIds: string[];
    if (hasInclude && includeNames) {
        const included = SelectSuiteTestsByName(tests, includeNames);
        if (included.Missing.length > 0) {
            throw new Error(`Not a test in this suite: ${included.Missing.join(', ')}`);
        }
        if (included.Ids.length === 0) {
            throw new Error('--test was given, but every name was empty');
        }
        const seen = new UUIDSet();
        candidateIds = [];
        for (const id of included.Ids) {
            if (!seen.Has(id)) {
                seen.Add(id);
                // Preserve exact `t.ID` casing because TestEngine.RunSuite compares `selectedIds` via Set.has.
                candidateIds.push(id);
            }
        }
    } else {
        candidateIds = tests.map(t => t.ID);
    }

    if (hasExclude && excludeNames) {
        const excluded = SelectSuiteTestsByName(tests, excludeNames);
        if (excluded.Missing.length > 0) {
            throw new Error(`Not a test in this suite: ${excluded.Missing.join(', ')}`);
        }
        const excludedIds = new UUIDSet(excluded.Ids);
        candidateIds = candidateIds.filter(id => !excludedIds.Has(id));
    }

    if (candidateIds.length === 0) {
        throw new Error('No suite tests remain after applying --test / --exclude-test filters.');
    }

    return candidateIds;
}
