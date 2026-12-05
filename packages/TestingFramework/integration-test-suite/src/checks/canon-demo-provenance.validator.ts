/**
 * @fileoverview Deterministic provenance validator for Canon D75 optional golden demonstration
 * documents (`metadata-optional/canon-eval-demo/documents/`).
 *
 * Enforces Slice 7.4 / D75 acceptance rules:
 * 1. Every `public-*.md` file MUST carry Source URL, Author/Attribution, Retrieval Date (`YYYY-MM-DD`),
 *    and License (`CC BY-SA`). Any missing field fails loudly with an explicit diagnostic.
 * 2. Every `org-*.md` file MUST carry a fictional-organization / non-seeded provenance notice.
 * 3. Default `metadata/` MUST contain ZERO references to `CWRS Wildlife Rescue Canon` or any demo file.
 *
 * @module @memberjunction/integration-test-suite
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DemoProvenanceIssue {
    readonly FileName: string;
    readonly Reason: string;
}

export interface DemoProvenanceValidationResult {
    readonly Valid: boolean;
    readonly PublicFilesChecked: number;
    readonly OrgFilesChecked: number;
    readonly Issues: readonly DemoProvenanceIssue[];
}

const SOURCE_URL_PATTERN = /Source URL:\*{0,2}[ \t]*https?:\/\/\S+/i;
const RETRIEVAL_DATE_PATTERN = /Retrieval Date:\*{0,2}[ \t]*\d{4}-\d{2}-\d{2}/i;
const ATTRIBUTION_PATTERN = /Author[ \t]*\/[ \t]*Attribution:\*{0,2}[ \t]*\S+/i;

function hasCcBySaLicenseLine(content: string): boolean {
    for (const line of content.split(/\r?\n/)) {
        const lower = line.toLowerCase();
        const licIdx = lower.indexOf('license:');
        if (licIdx === -1) continue;
        const rest = lower.slice(licIdx + 'license:'.length);
        if (rest.includes('cc by-sa') || rest.includes('cc-by-sa')) {
            return true;
        }
    }
    return false;
}

/**
 * Validates the provenance metadata of a single public demonstration Markdown document (D75).
 * Returns an array of missing-provenance issues (empty array means valid).
 */
export function ValidatePublicDemoDocumentText(fileName: string, content: string): DemoProvenanceIssue[] {
    const issues: DemoProvenanceIssue[] = [];
    if (!SOURCE_URL_PATTERN.test(content)) {
        issues.push({ FileName: fileName, Reason: 'Missing required "Source URL: http(s)://..." provenance header (D75).' });
    }
    if (!ATTRIBUTION_PATTERN.test(content)) {
        issues.push({ FileName: fileName, Reason: 'Missing required "Author / Attribution:" provenance header (D75).' });
    }
    if (!RETRIEVAL_DATE_PATTERN.test(content)) {
        issues.push({ FileName: fileName, Reason: 'Missing required "Retrieval Date: YYYY-MM-DD" provenance header (D75).' });
    }
    if (!hasCcBySaLicenseLine(content)) {
        issues.push({ FileName: fileName, Reason: 'Missing required CC BY-SA "License:" provenance header (D75).' });
    }
    return issues;
}

/**
 * Validates all demonstration Markdown documents in `documentsDir` (default
 * `metadata-optional/canon-eval-demo/documents`).
 */
export function ValidateDemoDocumentProvenance(documentsDir: string): DemoProvenanceValidationResult {
    if (!existsSync(documentsDir)) {
        return {
            Valid: false,
            PublicFilesChecked: 0,
            OrgFilesChecked: 0,
            Issues: [{ FileName: documentsDir, Reason: 'Demonstration documents directory does not exist.' }],
        };
    }

    const entries = readdirSync(documentsDir).filter((f) => f.endsWith('.md')).sort();
    const issues: DemoProvenanceIssue[] = [];
    let publicCount = 0;
    let orgCount = 0;

    for (const fileName of entries) {
        const text = readFileSync(join(documentsDir, fileName), 'utf8');
        if (fileName.startsWith('public-')) {
            publicCount += 1;
            issues.push(...ValidatePublicDemoDocumentText(fileName, text));
        } else if (fileName.startsWith('org-')) {
            orgCount += 1;
            if (!text.toLowerCase().includes('fictional')) {
                issues.push({
                    FileName: fileName,
                    Reason: 'Fictional organization demo document must state that it is fictional (D51/D75).',
                });
            }
        }
    }

    if (publicCount === 0) {
        issues.push({ FileName: documentsDir, Reason: 'Expected at least one public-*.md reference document (D75).' });
    }

    return {
        Valid: issues.length === 0,
        PublicFilesChecked: publicCount,
        OrgFilesChecked: orgCount,
        Issues: issues,
    };
}

/**
 * Scans default `metadata/` recursively and asserts NONE of the optional D75 demonstration
 * graph or document markers appear in the default seed.
 */
export function FindDemoMetadataLeaksInDefaultMetadata(metadataRootDir: string): string[] {
    const leaks: string[] = [];
    if (!existsSync(metadataRootDir)) {
        return leaks;
    }
    const forbiddenMarkers = [
        'CWRS Wildlife Rescue Canon',
        'D7500001-C4B0-4F1A-8E2B-100000000001',
        'public-snow-leopard.md',
        'org-policy-cwrs-intake-and-release.md',
    ];
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === '.backups' || entry.name === 'node_modules') continue;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && (entry.name.endsWith('.json') || entry.name.endsWith('.md'))) {
                const content = readFileSync(full, 'utf8');
                for (const marker of forbiddenMarkers) {
                    if (content.includes(marker)) {
                        leaks.push(`${full} contains optional demo marker '${marker}'`);
                    }
                }
            }
        }
    };
    walk(metadataRootDir);
    return leaks;
}
