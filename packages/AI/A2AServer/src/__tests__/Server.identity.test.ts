/**
 * The A2A server never picks an arbitrary user to act as. Whichever user happens to be first in
 * the user cache is not an identity: work done on behalf of a caller runs as that caller, and
 * server-internal work names the identity it runs as.
 *
 * Server.ts starts the HTTP server and connects to the database when imported, so this guard reads
 * its source instead.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const source = readFileSync(fileURLToPath(new URL('../Server.ts', import.meta.url)), 'utf8');

describe('A2A Server identity', () => {
    it('never falls back to the first cached user', () => {
        expect(source).not.toMatch(/Users\s*\[\s*0\s*\]/);
    });

    it('builds the task handlers from the caller resolved from the user cache', () => {
        // CreateTaskOperations is tested by execution in TaskOperations.test.ts.
        expect(source).toMatch(/CreateTaskOperations\(\s*authenticatedUser\s*,\s*UserCache\.Instance\.Users\s*,\s*provider\s*\)/);
    });

    it('never builds an entity or agent handler itself, outside CreateTaskOperations', () => {
        expect(source).not.toMatch(/new (EntityOperations|AgentOperations)\(/);
    });
});

describe('A2A Server API key principal', () => {
    it('resolves the request user through ResolveA2ARequestUser and stops when it refuses', () => {
        // ResolveA2ARequestUser is tested by execution in A2APrincipal.test.ts.
        const start = source.search(/async function authenticateRequest\b/);
        const body = source.slice(start, source.indexOf('\n}\n', start));
        const resolveAt = body.search(/ResolveA2ARequestUser\(\s*validationResult\.User/);
        const refuseAt = body.search(/if \(!hydratedUser\)\s*\{[\s\S]*?status\(401\)[\s\S]*?return;/);
        const assignAt = body.indexOf('authenticatedUser = hydratedUser');
        expect(resolveAt).toBeGreaterThan(0);
        expect(refuseAt).toBeGreaterThan(resolveAt);
        expect(assignAt).toBeGreaterThan(refuseAt);
    });
});

describe('A2A Server task access', () => {
    it('looks up an existing task only through the caller-scoped accessor', () => {
        expect(source).not.toMatch(/tasks\.(get|Get)\(/);
        expect(source).toMatch(/tasks\.GetForUser\(/);
    });

    it('never echoes a caller-supplied task ID in an error (CodeQL #755)', () => {
        expect(source).not.toMatch(/Task with ID \$\{/);
        expect(source).toMatch(/TASK_NOT_FOUND_MESSAGE/);
    });
});

describe('A2A agent card identity', () => {
    /** The source of one top-level function, from its declaration to its closing brace. */
    function functionSource(name: string): string {
        const start = source.search(new RegExp(`function ${name}\\b`));
        expect(start).toBeGreaterThanOrEqual(0);
        const end = source.indexOf('\n}\n', start);
        return source.slice(start, end);
    }

    it('never builds the public card as the system user', () => {
        expect(functionSource('generateAgentCard')).not.toMatch(/GetSystemUser/);
        expect(source).not.toMatch(/function resolveServiceUser/);
    });

    it('serves the minimal card when no service identity is configured', () => {
        expect(functionSource('generateAgentCard')).toMatch(/ResolveAgentCardIdentity\(/);
        expect(functionSource('generateAgentCard')).toMatch(/BuildAgentCard\(a2aServerSettings\)/);
    });
});
