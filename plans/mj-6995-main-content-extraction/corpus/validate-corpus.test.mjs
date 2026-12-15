import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const harnessRequire = createRequire(new URL('../harness/package.json', import.meta.url));
const { JSDOM, VirtualConsole } = harnessRequire('jsdom');

const DEFAULT_CORPUS_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = process.env.MJ_6995_CORPUS_DIR ? resolve(process.env.MJ_6995_CORPUS_DIR) : DEFAULT_CORPUS_DIR;
const MANIFEST_PATH = existsSync(join(CORPUS_DIR, 'manifest.json'))
    ? join(CORPUS_DIR, 'manifest.json')
    : join(DEFAULT_CORPUS_DIR, 'manifest.json');
const REQUIRED_CATEGORIES = ['association', 'news', 'documentation', 'forums', 'product'];
const MIN_CORPUS_SIZE = 50;
const MAX_CORPUS_SIZE = 100;
const MIN_NON_SEMANTIC_SHARE = 0.15;
const MIN_SNAPSHOT_BYTES = 1_500;

const BOT_INTERSTITIAL_PATTERNS = [
    /<title>\s*Just a moment\.\.\.\s*<\/title>/i,
    /<title>\s*One moment, please\s*<\/title>/i,
    /<title>\s*Attention Required!\s*\|\s*Cloudflare\s*<\/title>/i,
    /id="cf-challenge-running"/i,
    /Anubis Proof-of-Work/i,
];

function listHtmlFiles(dirPath) {
    const files = [];
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        const fullPath = join(dirPath, entry.name);
        if (entry.isDirectory()) {
            files.push(...listHtmlFiles(fullPath));
        } else if (entry.name.endsWith('.html')) {
            files.push(resolve(fullPath));
        }
    }
    return files;
}

function normalizeText(value) {
    return (value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseSnapshot(html) {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', () => {});
    const dom = new JSDOM(html, { virtualConsole });
    const doc = dom.window.document;

    const hasMainTag = doc.querySelector('main') !== null;
    const hasArticleTag = doc.querySelector('article') !== null;
    const metaTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute('content') ?? '';
    const headTitle = doc.querySelector('title')?.textContent ?? '';
    const h1Text = [...doc.querySelectorAll('h1')].map((el) => el.textContent ?? '').join(' ');

    doc.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
    const visibleText = normalizeText(doc.body?.textContent ?? '');
    const titleSignals = normalizeText(`${metaTitle} ${headTitle} ${h1Text}`);

    dom.window.close();
    return {
        hasMainTag,
        hasArticleTag,
        visibleText,
        titleSignals,
    };
}

function loadCorpus() {
    assert.ok(existsSync(MANIFEST_PATH), `Missing corpus manifest at ${MANIFEST_PATH}`);
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
    assert.ok(Array.isArray(manifest.pages), 'manifest.pages must be an array');

    const parsedPages = manifest.pages.map((entry) => {
        const snapshotAbsPath = resolve(CORPUS_DIR, entry.snapshotPath);
        assert.ok(existsSync(snapshotAbsPath), `Missing snapshot file for ${entry.id}: ${snapshotAbsPath}`);
        const html = readFileSync(snapshotAbsPath, 'utf8');
        const stats = statSync(snapshotAbsPath);
        const parsed = parseSnapshot(html);
        return { entry, snapshotAbsPath, html, stats, parsed };
    });

    return { manifest, parsedPages };
}

describe('MJ #6995 main content extraction corpus validation', () => {
    let manifest;
    let parsedPages;

    before(() => {
        ({ manifest, parsedPages } = loadCorpus());
    });

    it('corpus size and category coverage: 50-100 distinct pages across all 5 categories with non-empty snapshots', () => {
        const count = manifest.pages.length;
        assert.ok(
            count >= MIN_CORPUS_SIZE && count <= MAX_CORPUS_SIZE,
            `Expected ${MIN_CORPUS_SIZE}-${MAX_CORPUS_SIZE} pages, got ${count}`
        );
        assert.equal(manifest.totalCount, count, 'manifest.totalCount must equal manifest.pages.length');
        assert.deepEqual(manifest.categories, REQUIRED_CATEGORIES, 'manifest.categories must match required categories');

        const seenIds = new Set();
        const seenUrls = new Set();
        const seenPaths = new Set();
        const seenAbsPaths = new Set();
        const categoryCounts = new Map(REQUIRED_CATEGORIES.map((c) => [c, 0]));

        for (const { entry, snapshotAbsPath, html, stats } of parsedPages) {
            assert.ok(entry.id && typeof entry.id === 'string', 'Each entry must have a string id');
            assert.ok(!seenIds.has(entry.id), `Duplicate id: ${entry.id}`);
            seenIds.add(entry.id);

            assert.ok(entry.url && typeof entry.url === 'string', `Missing url on ${entry.id}`);
            const parsedUrl = new URL(entry.url);
            assert.ok(parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:', `Invalid protocol on ${entry.id}`);
            assert.ok(!seenUrls.has(entry.url), `Duplicate url: ${entry.url}`);
            seenUrls.add(entry.url);

            assert.ok(entry.snapshotPath && entry.snapshotPath.startsWith('pages/'), `Invalid snapshotPath on ${entry.id}`);
            assert.ok(!seenPaths.has(entry.snapshotPath), `Duplicate snapshotPath: ${entry.snapshotPath}`);
            seenPaths.add(entry.snapshotPath);
            seenAbsPaths.add(snapshotAbsPath);

            assert.ok(
                REQUIRED_CATEGORIES.includes(entry.category),
                `Unexpected category '${entry.category}' on ${entry.id}`
            );
            categoryCounts.set(entry.category, (categoryCounts.get(entry.category) ?? 0) + 1);

            assert.ok(stats.size >= MIN_SNAPSHOT_BYTES, `Snapshot too small (${stats.size} bytes) for ${entry.id}`);
            assert.ok(!html.includes('\r'), `Snapshot ${entry.id} contains CR/CRLF line endings (must be LF to match .gitattributes)`);
            assert.equal(entry.byteLength, Buffer.byteLength(html, 'utf8'), `byteLength mismatch for ${entry.id}`);
            assert.equal(entry.byteLength, stats.size, `File stat size mismatch for ${entry.id}`);

            const actualSha = createHash('sha256').update(html, 'utf8').digest('hex');
            assert.equal(entry.sha256, actualSha, `sha256 mismatch for ${entry.id}`);

            for (const pattern of BOT_INTERSTITIAL_PATTERNS) {
                assert.ok(!pattern.test(html), `Snapshot ${entry.id} appears to be a bot/interstitial page (${pattern})`);
            }
        }

        for (const category of REQUIRED_CATEGORIES) {
            const catCount = categoryCounts.get(category) ?? 0;
            assert.ok(catCount >= 8, `Category '${category}' must have substantial coverage (>= 8 pages), got ${catCount}`);
        }

        const diskHtmlFiles = listHtmlFiles(join(CORPUS_DIR, 'pages'));
        const orphanFiles = diskHtmlFiles.filter((filePath) => !seenAbsPaths.has(filePath));
        assert.deepEqual(orphanFiles, [], `Found snapshot files on disk not listed in manifest.json: ${orphanFiles.join(', ')}`);
    });

    it('pages without main or article landmarks: >= 15% non-semantic pages and DOM flag parity', () => {
        let actualNonSemanticCount = 0;

        for (const { entry, parsed } of parsedPages) {
            assert.equal(
                entry.hasMainTag,
                parsed.hasMainTag,
                `hasMainTag mismatch for ${entry.id}: manifest=${entry.hasMainTag}, dom=${parsed.hasMainTag}`
            );
            assert.equal(
                entry.hasArticleTag,
                parsed.hasArticleTag,
                `hasArticleTag mismatch for ${entry.id}: manifest=${entry.hasArticleTag}, dom=${parsed.hasArticleTag}`
            );
            if (!parsed.hasMainTag && !parsed.hasArticleTag) {
                actualNonSemanticCount++;
            }
        }

        assert.equal(
            manifest.nonSemanticLandmarkCount,
            actualNonSemanticCount,
            'manifest.nonSemanticLandmarkCount must match actual parsed count'
        );
        assert.equal(
            manifest.nonSemanticLandmarkRatio,
            Number((actualNonSemanticCount / parsedPages.length).toFixed(4)),
            'manifest.nonSemanticLandmarkRatio must match actual ratio'
        );

        const ratio = actualNonSemanticCount / parsedPages.length;
        assert.ok(
            ratio >= MIN_NON_SEMANTIC_SHARE,
            `Expected >= ${(MIN_NON_SEMANTIC_SHARE * 100).toFixed(0)}% pages without <main> or <article>, got ${actualNonSemanticCount}/${parsedPages.length} (${(ratio * 100).toFixed(1)}%)`
        );
    });

    it('ground-truth probes and metadata annotations: verified must-keep, boilerplate, and metadata on every entry', () => {
        let pagesWithBoilerplate = 0;

        for (const { entry, html, parsed } of parsedPages) {
            const visibleLower = parsed.visibleText.toLowerCase();
            const normalizedHtmlLower = normalizeText(html).toLowerCase();

            assert.ok(
                Array.isArray(entry.mustKeepPhrases) && entry.mustKeepPhrases.length >= 2,
                `${entry.id} must define at least 2 mustKeepPhrases`
            );
            const seenKeep = new Set();
            for (const phrase of entry.mustKeepPhrases) {
                assert.equal(typeof phrase, 'string', `${entry.id} mustKeepPhrase must be string`);
                const normPhrase = normalizeText(phrase);
                assert.ok(normPhrase.length >= 15, `${entry.id} mustKeepPhrase too short: '${phrase}'`);
                assert.ok(!seenKeep.has(normPhrase.toLowerCase()), `${entry.id} duplicate mustKeepPhrase: '${phrase}'`);
                seenKeep.add(normPhrase.toLowerCase());
                assert.ok(
                    visibleLower.includes(normPhrase.toLowerCase()),
                    `${entry.id} mustKeepPhrase not found in visible HTML text: '${phrase}'`
                );
            }

            assert.ok(Array.isArray(entry.boilerplatePhrases), `${entry.id} boilerplatePhrases must be an array`);
            if (entry.boilerplatePhrases.length > 0) {
                pagesWithBoilerplate++;
            }
            for (const bp of entry.boilerplatePhrases) {
                assert.equal(typeof bp, 'string', `${entry.id} boilerplatePhrase must be string`);
                const normBp = normalizeText(bp);
                assert.ok(normBp.length >= 5, `${entry.id} boilerplatePhrase too short: '${bp}'`);
                assert.ok(
                    visibleLower.includes(normBp.toLowerCase()),
                    `${entry.id} boilerplatePhrase not found in visible HTML text: '${bp}'`
                );
                for (const keep of entry.mustKeepPhrases) {
                    const normKeep = normalizeText(keep).toLowerCase();
                    const normBpLower = normBp.toLowerCase();
                    assert.ok(
                        !normKeep.includes(normBpLower) && !normBpLower.includes(normKeep),
                        `${entry.id} overlapping keep/boilerplate probes: '${keep}' vs '${bp}'`
                    );
                }
            }

            assert.ok(
                entry.expectedMetadata && typeof entry.expectedMetadata === 'object',
                `${entry.id} missing expectedMetadata`
            );
            const { title, author, publishedDate } = entry.expectedMetadata;
            assert.ok(typeof title === 'string' && normalizeText(title).length >= 3, `${entry.id} missing expectedMetadata.title`);
            assert.ok(
                author === null || (typeof author === 'string' && normalizeText(author).length > 0),
                `${entry.id} expectedMetadata.author must be non-empty string or null`
            );
            assert.ok(
                publishedDate === null || (typeof publishedDate === 'string' && normalizeText(publishedDate).length > 0),
                `${entry.id} expectedMetadata.publishedDate must be non-empty string or null`
            );

            const normTitleLower = normalizeText(title).toLowerCase();
            const titleInDoc =
                parsed.titleSignals.toLowerCase().includes(normTitleLower) || visibleLower.includes(normTitleLower);
            assert.ok(titleInDoc, `${entry.id} expectedMetadata.title '${title}' not grounded in document title/h1/text`);

            if (author !== null) {
                assert.ok(
                    normalizedHtmlLower.includes(normalizeText(author).toLowerCase()),
                    `${entry.id} expectedMetadata.author '${author}' not grounded in snapshot HTML`
                );
            }
            if (publishedDate !== null) {
                assert.ok(
                    normalizedHtmlLower.includes(normalizeText(publishedDate).toLowerCase()),
                    `${entry.id} expectedMetadata.publishedDate '${publishedDate}' not grounded in snapshot HTML`
                );
            }
        }

        const boilerplateCoverage = pagesWithBoilerplate / parsedPages.length;
        assert.ok(
            boilerplateCoverage >= 0.9,
            `Expected >= 90% of pages to include boilerplatePhrases, got ${pagesWithBoilerplate}/${parsedPages.length}`
        );
    });
});
