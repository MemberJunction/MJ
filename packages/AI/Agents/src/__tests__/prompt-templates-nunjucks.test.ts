import * as fs from 'node:fs';
import * as path from 'node:path';
import nunjucks from 'nunjucks';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const TEMPLATE_DIRS = [
    path.join(REPO_ROOT, 'metadata/prompts/templates/agent-manager'),
    path.join(REPO_ROOT, 'metadata/prompts/templates/workflow'),
    path.join(REPO_ROOT, 'metadata/prompts/templates/workflow-demos'),
];

function collectTemplateFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...collectTemplateFiles(fullPath));
        } else if (entry.name.endsWith('.template.md')) {
            results.push(fullPath);
        }
    }
    return results.sort();
}

describe('Agent Manager and Workflow prompt templates Nunjucks syntax', () => {
    const env = new nunjucks.Environment(null, { autoescape: false });
    const files = TEMPLATE_DIRS.flatMap((dir) => collectTemplateFiles(dir));

    it('discovers agent-manager and workflow template files', () => {
        expect(files.length).toBeGreaterThan(0);
        expect(files.some((f) => f.endsWith(path.join('agent-manager', 'agent-manager.template.md')))).toBe(true);
    });

    it('compiles every agent-manager, workflow, and workflow-demos .template.md with Nunjucks without parse errors', () => {
        const failures: string[] = [];
        for (const filePath of files) {
            const source = fs.readFileSync(filePath, 'utf8');
            try {
                nunjucks.compile(source, env);
            } catch (error) {
                const rel = path.relative(REPO_ROOT, filePath);
                const msg = error instanceof Error ? error.message : String(error);
                failures.push(`${rel}: ${msg}`);
            }
        }
        expect(failures, failures.join('\n')).toEqual([]);
    });
});
