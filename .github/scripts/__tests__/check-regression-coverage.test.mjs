import { describe, it, expect } from 'vitest';
import { ExplorerUiPaths, RegressionTestPaths, UiAreas, CoverageAdvice } from '../check-regression-coverage.mjs';

const TESTS = [
    { path: 'metadata-optional/regression-test/tests/regression/.T020-lists-create.json', name: 'T020 - Lists Create', priority: 'P1', tags: ['lists'], goal: 'Open the Lists app and create a list', description: '', startUrl: '' },
    { path: 'metadata-optional/regression-test/tests/regression/.T001-login.json', name: 'T001 - Login', priority: 'P0', tags: ['auth'], goal: 'Log in', description: '', startUrl: '' },
];

describe('ExplorerUiPaths', () => {
    it('keeps Angular package files and MJExplorer source files', () => {
        const paths = [
            'packages/Angular/Explorer/dashboards/src/Lists/lists.component.ts',
            'packages/MJExplorer/src/app/app.component.html',
            'packages/MJCore/src/index.ts',
        ];
        expect(ExplorerUiPaths(paths)).toEqual(paths.slice(0, 2));
    });

    it('drops generated files, tests, changelogs and docs', () => {
        expect(ExplorerUiPaths([
            'packages/MJExplorer/src/app/generated/forms.ts',
            'packages/Angular/Generic/grid/src/__tests__/grid.test.ts',
            'packages/Angular/Generic/grid/CHANGELOG.md',
            'packages/Angular/Generic/grid/README.md',
            'packages/Angular/Generic/grid/package.json',
            'packages/MJExplorer/angular.json',
        ])).toEqual([]);
    });
});

describe('RegressionTestPaths', () => {
    it('keeps only files under the regression tests folder', () => {
        expect(RegressionTestPaths([
            'metadata-optional/regression-test/tests/regression/.T020-lists-create.json',
            'metadata-optional/regression-test/tests/regression/scripts/t020-lists-create.json',
            'metadata-optional/regression-test/README.md',
        ])).toHaveLength(2);
    });
});

describe('UiAreas', () => {
    it('counts the changed files by folder, largest first', () => {
        expect(UiAreas([
            'packages/Angular/Explorer/dashboards/src/Lists/a.ts',
            'packages/Angular/Explorer/dashboards/src/Lists/b.html',
            'packages/Angular/Generic/grid/src/grid.ts',
        ])).toEqual([
            { Folder: 'packages/Angular/Explorer/dashboards/src/Lists', Files: 2 },
            { Folder: 'packages/Angular/Generic/grid/src', Files: 1 },
        ]);
    });
});

describe('CoverageAdvice', () => {
    const ui = ['packages/Angular/Explorer/dashboards/src/Lists/lists.component.ts'];

    it('gives no text when no UI file changed', () => {
        expect(CoverageAdvice({ changed: ['packages/MJCore/src/index.ts'], tests: TESTS, base: 'origin/next' })).toBeNull();
    });

    it('gives no text when a regression test changed with the UI', () => {
        const changed = [...ui, 'metadata-optional/regression-test/tests/regression/.T020-lists-create.json'];
        expect(CoverageAdvice({ changed, tests: TESTS, base: 'origin/next' })).toBeNull();
    });

    it('names the changed area and the related tests when only the UI changed', () => {
        const text = CoverageAdvice({ changed: ui, tests: TESTS, base: 'origin/next' });
        expect(text).toContain('packages/Angular/Explorer/dashboards/src/Lists');
        expect(text).toContain('T020 - Lists Create');
        expect(text).not.toContain('T001 - Login');
    });

    it('names the two ways to add a test and says that it does not block the merge', () => {
        const text = CoverageAdvice({ changed: ui, tests: TESTS, base: 'origin/next' });
        expect(text).toContain('author-regression-test');
        expect(text).toContain('bash .github/scripts/generate-regression-test.sh --base origin/next');
        expect(text).toContain('does not block the merge');
    });

    it('says so when no related test is found', () => {
        const text = CoverageAdvice({ changed: ui, tests: [TESTS[1]], base: 'origin/next' });
        expect(text).toContain('No related test was found');
    });

    it('lists at most five related tests', () => {
        const many = Array.from({ length: 8 }, (_, i) => ({ ...TESTS[0], name: `T02${i} - Lists ${i}` }));
        const text = CoverageAdvice({ changed: ui, tests: many, base: 'origin/next' });
        expect(text.match(/^- `T02/gm)).toHaveLength(5);
    });
});
