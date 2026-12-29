import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { BaseRealtimeModel, RealtimeProxyRegistry, IRealtimeSession, RealtimeSessionParams, type RealtimeConfigRecord } from '@memberjunction/ai';
import { CreateRealtimeSdpBrokerRouter, createOpenAILiveBrokerRouter, RequireTicket } from '../rest/RealtimeSdpBrokerHandler.js';

@RegisterClass(BaseRealtimeModel, 'MockOpenAILiveForBrokerTest', 10)
class MockOpenAILiveForBrokerTest extends BaseRealtimeModel {
    public static LastSessionConfig: RealtimeConfigRecord | undefined;

    public override async StartSession(_params: RealtimeSessionParams): Promise<IRealtimeSession> {
        throw new Error('Not needed in broker test');
    }

    public override async ExchangeWebRtcSdp(
        offerSdp: string,
        sessionConfig?: RealtimeConfigRecord
    ): Promise<{ answerSdp: string; sessionId: string; prebillSeconds: number }> {
        MockOpenAILiveForBrokerTest.LastSessionConfig = sessionConfig;
        if (offerSdp === 'trigger_error') {
            throw new Error('Upstream OpenAI internal error details');
        }
        return {
            answerSdp: `mock_answer_for_${offerSdp}`,
            sessionId: 'sess_mock_123',
            prebillSeconds: 15,
        };
    }

    public override async CreateInstantConnectTicket(
        offerSdp: string,
        sessionConfig?: RealtimeConfigRecord
    ) {
        MockOpenAILiveForBrokerTest.LastSessionConfig = sessionConfig;
        return {
            TicketId: `conn_for_${offerSdp}`,
            ExpiresAt: 1800000000,
            AnswerSdp: `instant_answer_for_${offerSdp}`,
        };
    }

    public override async RefreshInstantConnectTicket(
        ticketId: string,
        offerSdp: string,
        sessionConfig?: RealtimeConfigRecord
    ) {
        MockOpenAILiveForBrokerTest.LastSessionConfig = sessionConfig;
        if (offerSdp === 'replace') {
            return { Status: 'replaced' as const, TicketId: `${ticketId}_v2`, ExpiresAt: 1800007200, AnswerSdp: 'new_answer' };
        }
        return { Status: 'kept' as const, TicketId: ticketId, ExpiresAt: 1800003600 };
    }
}

function makeMockReqRes(query: Record<string, string>, body: unknown): {
    req: Request;
    res: Response;
    getStatus: () => number;
    getJson: () => Record<string, unknown>;
    getHeader: (name: string) => string | undefined;
} {
    let statusCode = 200;
    let jsonBody: Record<string, unknown> = {};
    const headers = new Map<string, string>();

    const res = {
        locals: {} as Record<string, unknown>,
        setHeader(name: string, value: string): Response {
            headers.set(name.toLowerCase(), value);
            return res as unknown as Response;
        },
        status(code: number): Response {
            statusCode = code;
            return res as unknown as Response;
        },
        json(data: Record<string, unknown>): Response {
            jsonBody = data;
            return res as unknown as Response;
        },
    };

    const req = {
        method: 'POST',
        url: '/',
        query,
        body,
        headers: {},
        _body: true,
    };

    return {
        req: req as unknown as Request,
        res: res as unknown as Response,
        getStatus: () => statusCode,
        getJson: () => jsonBody,
        getHeader: (name: string) => headers.get(name.toLowerCase()),
    };
}

describe('RealtimeSdpBrokerHandler', () => {
    let router: ReturnType<typeof CreateRealtimeSdpBrokerRouter>;

    beforeEach(() => {
        router = CreateRealtimeSdpBrokerRouter();
    });

    it('createOpenAILiveBrokerRouter is backwards-compatible alias', () => {
        expect(createOpenAILiveBrokerRouter).toBe(CreateRealtimeSdpBrokerRouter);
    });

    it('requireTicket middleware rejects missing ticket without calling next()', () => {
        const { req, res, getStatus, getJson } = makeMockReqRes({}, {});
        const next = vi.fn();
        RequireTicket(req, res, next as NextFunction);
        expect(getStatus()).toBe(401);
        expect(getJson().error).toContain('missing ticket');
        expect(next).not.toHaveBeenCalled();
    });

    it('requireTicket middleware rejects invalid ticket without calling next()', () => {
        const { req, res, getStatus, getJson } = makeMockReqRes({ ticket: 'non-existent-ticket' }, {});
        const next = vi.fn();
        RequireTicket(req, res, next as NextFunction);
        expect(getStatus()).toBe(401);
        expect(getJson().error).toContain('invalid or expired ticket');
        expect(next).not.toHaveBeenCalled();
    });

    it('rejects missing ticket with 401', async () => {
        const { req, res, getStatus, getJson } = makeMockReqRes({}, { sdp: 'v=0...' });
        // @ts-expect-error reaching the route handler directly
        await router.handle(req, res, () => {});
        expect(getStatus()).toBe(401);
        expect(getJson().error).toContain('missing ticket');
    });

    it('rejects invalid or expired ticket with 401', async () => {
        const { req, res, getStatus, getJson } = makeMockReqRes({ ticket: 'non-existent-ticket' }, { sdp: 'v=0...' });
        // @ts-expect-error reaching the route handler directly
        await router.handle(req, res, () => {});
        expect(getStatus()).toBe(401);
        expect(getJson().error).toContain('invalid or expired ticket');
    });

    it('rejects missing sdp in request body with 400', async () => {
        const ticket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: 'https://api.openai.com/v1/live/sessions',
            UpstreamAuthHeader: 'test-key',
            DriverClass: 'MockOpenAILiveForBrokerTest',
            TTLSeconds: 60,
        });

        const { req, res, getStatus, getJson } = makeMockReqRes({ ticket: ticket.ID }, {});
        // @ts-expect-error reaching the route handler directly
        await router.handle(req, res, () => {});
        expect(getStatus()).toBe(400);
        expect(getJson().error).toContain('Missing or invalid sdp');
    });

    it('exchanges SDP offer for answer with a valid ticket and consumes the ticket', async () => {
        const serverConfig = { model: 'gpt-live-1', authoritative: true };
        const ticket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: 'https://api.openai.com/v1/live/sessions',
            UpstreamAuthHeader: 'test-key',
            DriverClass: 'MockOpenAILiveForBrokerTest',
            SessionConfig: serverConfig,
            TTLSeconds: 60,
        });

        // Client attempts to pass its own session config
        const clientAttemptedSession = { model: 'tampered-model' };
        const { req, res, getStatus, getJson } = makeMockReqRes(
            { ticket: ticket.ID },
            { sdp: 'offer_123', session: clientAttemptedSession }
        );
        // @ts-expect-error reaching the route handler directly
        await router.handle(req, res, () => {});

        expect(getStatus()).toBe(200);
        const json = getJson();
        expect(json.answerSdp).toBe('mock_answer_for_offer_123');
        expect(json.sessionId).toBe('sess_mock_123');
        expect(json.prebillSeconds).toBe(15);
        // Verify server's authoritative session config was passed, not the client's
        expect(MockOpenAILiveForBrokerTest.LastSessionConfig).toEqual(serverConfig);

        // Ticket is single-use: consuming again should fail
        const reused = makeMockReqRes({ ticket: ticket.ID }, { sdp: 'offer_123' });
        // @ts-expect-error reaching the route handler directly
        await router.handle(reused.req, reused.res, () => {});
        expect(reused.getStatus()).toBe(401);
    });

    it('rejects ticket without upstream auth header with 500', async () => {
        const ticket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: 'https://api.openai.com/v1/live/sessions',
            DriverClass: 'MockOpenAILiveForBrokerTest',
            TTLSeconds: 60,
        });

        const { req, res, getStatus, getJson } = makeMockReqRes({ ticket: ticket.ID }, { sdp: 'offer_123' });
        // @ts-expect-error reaching the route handler directly
        await router.handle(req, res, () => {});
        expect(getStatus()).toBe(500);
        expect(getJson().error).toContain('missing upstream credentials');
    });

    it('sanitizes 502 error when upstream exchange throws without leaking internal error', async () => {
        const ticket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: 'https://api.openai.com/v1/live/sessions',
            UpstreamAuthHeader: 'test-key',
            DriverClass: 'MockOpenAILiveForBrokerTest',
            TTLSeconds: 60,
        });

        const { req, res, getStatus, getJson } = makeMockReqRes({ ticket: ticket.ID }, { sdp: 'trigger_error' });
        // @ts-expect-error reaching the route handler directly
        await router.handle(req, res, () => {});
        expect(getStatus()).toBe(502);
        expect(getJson().error).toBe('Realtime WebRTC handshake failed');
    });

    it('creates Instant Connect ticket with 201 and Cache-Control: private, no-store', async () => {
        const ticket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: 'https://api.openai.com/v1/live/sessions',
            UpstreamAuthHeader: 'test-key',
            DriverClass: 'MockOpenAILiveForBrokerTest',
            SessionConfig: { model: 'gpt-live-1.2' },
            TTLSeconds: 60,
        });

        const { req, res, getStatus, getJson, getHeader } = makeMockReqRes(
            { ticket: ticket.ID },
            { sdp: 'offer_ic', instantConnect: true }
        );
        // @ts-expect-error reaching the route handler directly
        await router.handle(req, res, () => {});
        expect(getStatus()).toBe(201);
        expect(getHeader('cache-control')).toBe('private, no-store');
        expect(getJson()).toEqual({
            id: 'conn_for_offer_ic',
            expires_at: 1800000000,
            transport: { type: 'webrtc', sdp: 'instant_answer_for_offer_ic' },
        });
    });

    it('refreshes Instant Connect ticket returning 200 kept and 201 replaced', async () => {
        const keptTicket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: 'https://api.openai.com/v1/live/sessions',
            UpstreamAuthHeader: 'test-key',
            DriverClass: 'MockOpenAILiveForBrokerTest',
            TTLSeconds: 60,
        });
        const kept = makeMockReqRes({ ticket: keptTicket.ID }, { sdp: 'keep', refreshTicketId: 'conn_1' });
        // @ts-expect-error reaching the route handler directly
        await router.handle(kept.req, kept.res, () => {});
        expect(kept.getStatus()).toBe(200);
        expect(kept.getJson()).toEqual({ status: 'kept', id: 'conn_1', expires_at: 1800003600 });

        const replacedTicket = RealtimeProxyRegistry.Instance.Issue({
            UpstreamUrl: 'https://api.openai.com/v1/live/sessions',
            UpstreamAuthHeader: 'test-key',
            DriverClass: 'MockOpenAILiveForBrokerTest',
            TTLSeconds: 60,
        });
        const replaced = makeMockReqRes({ ticket: replacedTicket.ID }, { sdp: 'replace', refreshTicketId: 'conn_1' });
        // @ts-expect-error reaching the route handler directly
        await router.handle(replaced.req, replaced.res, () => {});
        expect(replaced.getStatus()).toBe(201);
        expect(replaced.getJson()).toEqual({
            status: 'replaced',
            id: 'conn_1_v2',
            expires_at: 1800007200,
            transport: { type: 'webrtc', sdp: 'new_answer' },
        });
    });
});
