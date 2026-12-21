/**
 * Unit tests for the public Slack agent icon route.
 */
import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { UUIDsEqual } from '@memberjunction/global';
import type { AgentIconRequest, AgentIcons } from '@memberjunction/teams-app-manifest';
import {
    AgentIconBaseURL,
    AgentIconURL,
    CreateAgentIconHandler,
    type AgentIconAgent,
    type AgentIconRouteDeps,
} from '../slack/slack-agent-icon-route.js';

const SAGE: AgentIconAgent = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', LogoURL: null, IconClass: 'fa-solid fa-brain' };

describe('AgentIconBaseURL', () => {
    it('builds the icon route URL under the public URL', () => {
        expect(AgentIconBaseURL('https://mj.example.org/api', '/api', '/api/webhook/slack')).toBe('https://mj.example.org/api/webhook/slack/agent-icons');
        expect(AgentIconBaseURL('https://mj.example.org/', '', '/webhook/slack')).toBe('https://mj.example.org/webhook/slack/agent-icons');
    });

    it('returns null when the public URL is not https', () => {
        expect(AgentIconBaseURL('http://localhost:4001', '', '/webhook/slack')).toBeNull();
        expect(AgentIconBaseURL(undefined, '', '/webhook/slack')).toBeNull();
    });
});

describe('AgentIconURL', () => {
    it('adds the agent ID and the cache key', () => {
        expect(AgentIconURL('https://mj.example.org/webhook/slack/agent-icons', SAGE, null))
            .toMatch(/^https:\/\/mj\.example\.org\/webhook\/slack\/agent-icons\/AAAAAAAA-0000-0000-0000-000000000001\.png\?v=[0-9a-f]{16}$/);
    });
});

describe('CreateAgentIconHandler', () => {
    interface FakeResponse {
        StatusCode: number;
        Headers: Record<string, string>;
        Body: Buffer | null;
        Ended: boolean;
    }

    function createDeps(): AgentIconRouteDeps & { GetIcons: ReturnType<typeof vi.fn<(request: AgentIconRequest) => Promise<AgentIcons>>> } {
        return {
            FindActiveAgent: (agentID: string) => (UUIDsEqual(agentID, SAGE.ID) ? SAGE : null),
            AccentColor: () => null,
            GetIcons: vi.fn(async (_request: AgentIconRequest): Promise<AgentIcons> => ({ Color: new Uint8Array([1, 2, 3]), Outline: new Uint8Array([4]), Source: 'FontAwesome' })),
        };
    }

    /** Calls the handler with a fake `req`/`res` and returns what it answered. */
    async function callHandler(deps: AgentIconRouteDeps, file: string): Promise<FakeResponse> {
        const result: FakeResponse = { StatusCode: 0, Headers: {}, Body: null, Ended: false };
        const res = {
            status(code: number) { result.StatusCode = code; return this; },
            set(headers: Record<string, string>) { Object.assign(result.Headers, headers); return this; },
            send(body: Buffer) { result.Body = body; result.Ended = true; return this; },
            end() { result.Ended = true; return this; },
        };
        const req = { params: { file }, query: {} } as unknown as Request;
        const next: NextFunction = vi.fn();
        await CreateAgentIconHandler(deps)(req, res as unknown as Response, next);
        return result;
    }

    it('returns the color PNG with a cache header for an active agent', async () => {
        const deps = createDeps();
        const result = await callHandler(deps, `${SAGE.ID}.png`);

        expect(result.StatusCode).toBe(200);
        expect(result.Headers['Content-Type']).toBe('image/png');
        expect(result.Headers['Cache-Control']).toBe('public, max-age=86400');
        expect(result.Body ? [...result.Body] : null).toEqual([1, 2, 3]);
        expect(deps.GetIcons).toHaveBeenCalledWith({
            AgentID: SAGE.ID, AgentName: 'Sage', LogoURL: null, IconClass: 'fa-solid fa-brain', AccentColor: null,
        });
    });

    it('sends a short max-age when the icon comes from a lower source than the agent asks for', async () => {
        const deps = createDeps();
        deps.FindActiveAgent = () => ({ ...SAGE, LogoURL: 'https://cdn.example.org/sage.png' });
        const result = await callHandler(deps, `${SAGE.ID}.png`);

        expect(result.StatusCode).toBe(200);
        expect(result.Headers['Cache-Control']).toBe('public, max-age=300');
    });

    it('sends the one-day max-age when the icon comes from the best source', async () => {
        const deps = createDeps();
        deps.FindActiveAgent = () => ({ ...SAGE, LogoURL: 'https://cdn.example.org/sage.png' });
        deps.GetIcons.mockResolvedValueOnce({ Color: new Uint8Array([1]), Outline: new Uint8Array([2]), Source: 'Logo' });
        const result = await callHandler(deps, `${SAGE.ID}.png`);

        expect(result.Headers['Cache-Control']).toBe('public, max-age=86400');
    });

    it('returns 404 for an unknown or inactive agent', async () => {
        const deps = createDeps();
        const result = await callHandler(deps, 'BBBBBBBB-0000-0000-0000-000000000002.png');

        expect(result.StatusCode).toBe(404);
        expect(result.Ended).toBe(true);
        expect(result.Body).toBeNull();
        expect(deps.GetIcons).not.toHaveBeenCalled();
    });

    it('returns 404 for a file name that is not <uuid>.png', async () => {
        const deps = createDeps();
        for (const file of ['abc.png', `${SAGE.ID}.jpg`, SAGE.ID, `../${SAGE.ID}.png`]) {
            const result = await callHandler(deps, file);
            expect(result.StatusCode).toBe(404);
            expect(result.Body).toBeNull();
        }
        expect(deps.GetIcons).not.toHaveBeenCalled();
    });
});
