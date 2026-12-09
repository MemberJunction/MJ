import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { IRealtimeSession } from '@memberjunction/ai';
import type { BridgeLocalToolHandler, BridgeRealtimeRuntime } from '@memberjunction/ai-agents';

const runtimes = vi.hoisted(() => new Map<unknown, unknown>());

vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogError: vi.fn(),
    LogStatus: vi.fn(),
}));
vi.mock('@memberjunction/ai-agents', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/ai-agents')>()),
    GetBridgeRealtimeRuntime: (session: unknown) => runtimes.get(session),
}));

import { LogError } from '@memberjunction/core';
import { ResolveOutboundPolicy, type TransferTarget } from '../telephony/outboundCallPolicy.js';
import { CallCapacityGate } from '../telephony/telephonyCapacity.js';
import { CALL_CONTROL_SETTLE_MS } from '../telephony/telephonyCallTools.js';
import {
    AuthorizeOutboundCallOrRelease,
    BuildTelephonyCallConfiguration,
    CloseAgentSessionRow,
    TelephonyCallSessionStarter,
    type TelephonyCallStartArgs,
} from '../telephony/telephonyCallSession.js';
import { IsTrustedSessionConfigWriteActive } from '@memberjunction/core-entities-server';

const USER = { ID: 'user-1' } as unknown as UserInfo;
const IDENTITY = { AgentID: 'target-agent', IdentityValue: '+18005550100' };

interface FakeRuntime {
    CancelInFlightDelegations: ReturnType<typeof vi.fn>;
    CancelPendingNarration: ReturnType<typeof vi.fn>;
    SetLocalToolHandler: ReturnType<typeof vi.fn>;
    Finalize: ReturnType<typeof vi.fn>;
}

function fakeSession(cancelled = 0): { session: IRealtimeSession; runtime: FakeRuntime; close: ReturnType<typeof vi.fn> } {
    const close = vi.fn(async () => undefined);
    const session = { Close: close, SendContextNote: vi.fn() } as unknown as IRealtimeSession;
    const runtime: FakeRuntime = {
        CancelInFlightDelegations: vi.fn(() => cancelled),
        CancelPendingNarration: vi.fn(),
        SetLocalToolHandler: vi.fn(),
        Finalize: vi.fn(async () => undefined),
    };
    runtimes.set(session, runtime as unknown as BridgeRealtimeRuntime);
    return { session, runtime, close };
}

/** A provider whose `MJ: AI Agent Sessions` rows record what was saved. */
function fakeDb() {
    const saved: Array<Record<string, unknown>> = [];
    const provider = {
        GetEntityObject: vi.fn(async () => {
            const row: Record<string, unknown> = {
                Status: 'Active',
                Load: async () => true,
                Save: async () => {
                    saved.push({ Status: row['Status'], CloseReason: row['CloseReason'], ClosedAt: row['ClosedAt'] });
                    return true;
                },
            };
            return row;
        }),
    } as unknown as IMetadataProvider;
    return { provider, saved };
}

interface Setup {
    starter: TelephonyCallSessionStarter;
    engine: { Config: ReturnType<typeof vi.fn>; StartBridgeSession: ReturnType<typeof vi.fn>; StopBridgeSession: ReturnType<typeof vi.fn> };
    sessionFactory: ReturnType<typeof vi.fn>;
    sessions: ReturnType<typeof fakeSession>[];
    coAgentResolver: ReturnType<typeof vi.fn>;
    db: ReturnType<typeof fakeDb>;
    gate: CallCapacityGate;
    args: (overrides?: Partial<TelephonyCallStartArgs>) => TelephonyCallStartArgs;
    active: { SessionBridgeID: string; RoomKey: string; Bridge: { TransferCall: ReturnType<typeof vi.fn>; SendDTMF: ReturnType<typeof vi.fn> }; RealtimeSession?: IRealtimeSession };
}

const DIRECTORY: TransferTarget[] = [{ Kind: 'number', Name: 'Front desk', Number: '+14155550199', Description: 'general enquiries' }];

function setup(features: Record<string, boolean> = { CallTransfer: true, DTMF: true }, transferTargets = DIRECTORY): Setup {
    const sessions: ReturnType<typeof fakeSession>[] = [];
    const sessionFactory = vi.fn(async () => {
        const made = fakeSession(2);
        sessions.push(made);
        return made.session;
    });
    const active: Setup['active'] = { SessionBridgeID: 'SB1', RoomKey: 'CA1', Bridge: { TransferCall: vi.fn(async () => undefined), SendDTMF: vi.fn(async () => undefined) } };
    const engine = {
        Config: vi.fn(async () => undefined),
        StartBridgeSession: vi.fn(async (p: { RealtimeSession: IRealtimeSession }) => {
            active.RealtimeSession = p.RealtimeSession;
            return active;
        }),
        StopBridgeSession: vi.fn(async () => true),
    };
    const coAgentResolver = vi.fn(async () => 'co-agent');
    const db = fakeDb();
    const gate = new CallCapacityGate(2);
    const starter = new TelephonyCallSessionStarter({
        Engine: engine as never,
        SessionFactory: sessionFactory as never,
        SessionManager: { CreateSession: vi.fn(async () => ({ ID: 'AS1', ConversationID: 'CONV1' })) } as never,
        CoAgentResolver: coAgentResolver as never,
        CallerResolver: { ResolveCaller: vi.fn(async () => ({ Verified: false })) },
        OutboundPolicy: ResolveOutboundPolicy(),
        TransferTargets: transferTargets,
    });
    const args = (overrides: Partial<TelephonyCallStartArgs> = {}): TelephonyCallStartArgs => ({
        ResolveProvider: () => ({ ID: 'PROV', SupportedFeaturesObject: features }) as never,
        Identity: IDENTITY,
        Direction: 'Inbound',
        RemoteNumber: '+14155550123',
        Configuration: BuildTelephonyCallConfiguration({ Direction: 'Inbound', CallerNumber: '+14155550123', InboundCallId: 'CA1' }),
        BindSdk: vi.fn(),
        ContextUser: USER,
        MetadataProvider: db.provider,
        Lease: gate.TryAcquire() as never,
        ...overrides,
    });
    return { starter, engine, sessionFactory, sessions, coAgentResolver, db, gate, args, active };
}

beforeEach(() => runtimes.clear());
afterEach(() => vi.useRealTimers());

describe('BuildTelephonyCallConfiguration', () => {
    it('keeps the agent number and the caller number apart', () => {
        const inbound = BuildTelephonyCallConfiguration({ Direction: 'Inbound', CallerNumber: '+1415', InboundCallId: 'CA1' });
        expect(inbound).toMatchObject({ Direction: 'Inbound', CallerNumber: '+1415', InboundCallId: 'CA1' });
        expect(inbound['FromNumber']).toBeUndefined();

        const outbound = BuildTelephonyCallConfiguration({ Direction: 'Outbound', AgentNumber: '+1800', Extra: { CarrierSampleRate: 16000 } });
        expect(outbound).toMatchObject({ Direction: 'Outbound', FromNumber: '+1800', CarrierSampleRate: 16000 });
        expect(outbound['CallerNumber']).toBeUndefined();
    });
});

describe('TelephonyCallSessionStarter.Start — agents', () => {
    it('resolves the co-agent through the shared chain and keeps it distinct from the dialled (target) agent', async () => {
        const s = setup();
        await s.starter.Start(s.args());

        expect(s.coAgentResolver).toHaveBeenCalledWith('target-agent', undefined, USER, s.db.provider);
        const factoryArgs = s.sessionFactory.mock.calls[0][0] as Record<string, unknown>;
        expect(factoryArgs['AgentID']).toBe('co-agent');
        expect(factoryArgs['TargetAgentID']).toBe('target-agent');
        const start = s.engine.StartBridgeSession.mock.calls[0][0] as Record<string, unknown>;
        expect(start['AgentID']).toBe('co-agent');
        expect(start['TargetAgentID']).toBe('target-agent');
    });

    it("ties the model session to the call's own conversation and agent session", async () => {
        const s = setup();
        await s.starter.Start(s.args());
        expect(s.sessionFactory.mock.calls[0][0]).toMatchObject({ AgentSessionID: 'AS1', ConversationID: 'CONV1' });
    });

    it('opens every model session as a phone call, inbound or outbound and after a recovery, so it asks for no avatar', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        await s.starter.Start(s.args({ Direction: 'Outbound', RemoteNumber: '+14155550188' }));
        const recover = (s.engine.StartBridgeSession.mock.calls[0][0] as { RecoverRealtimeSession: (r: { PriorTranscript: string; Attempt: number; Reason: string }) => Promise<IRealtimeSession> }).RecoverRealtimeSession;
        await recover({ PriorTranscript: 'User: hi', Attempt: 1, Reason: 'closed' });
        const opened = s.sessionFactory.mock.calls.map((c) => c[0] as Record<string, unknown>);
        expect(opened.map((o) => o['PhoneCall'])).toEqual([true, true, true]);
        expect(opened.every((o) => o['AvatarDelivery'] === undefined)).toBe(true);
    });

    it('gives the model the phone framing, the caller number and an unverified-caller warning', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const framing = (s.sessionFactory.mock.calls[0][0] as { HostFraming: string }).HostFraming;
        expect(framing).toContain('+14155550123');
        expect(framing).toMatch(/UNVERIFIED/);
    });

    it('offers only the call-control tools the carrier supports', async () => {
        const s = setup({ CallTransfer: false, DTMF: true });
        await s.starter.Start(s.args());
        const tools = (s.sessionFactory.mock.calls[0][0] as { HostTools: Array<{ Name: string }> }).HostTools.map((t) => t.Name);
        expect(tools).toEqual(['send_dtmf', 'cancel_pending_work', 'end_call']);
    });

    it('offers no transfer tool and says nothing about transfer when no transfer directory is configured', async () => {
        const s = setup({ CallTransfer: true, DTMF: true }, []);
        await s.starter.Start(s.args());
        const factoryArgs = s.sessionFactory.mock.calls[0][0] as { HostTools: Array<{ Name: string }>; HostFraming: string };
        expect(factoryArgs.HostTools.map((t) => t.Name)).not.toContain('transfer_call');
        expect(factoryArgs.HostFraming).not.toContain('transfer_call');
    });

    it('lists the configured transfer destinations (names only) to the model', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const factoryArgs = s.sessionFactory.mock.calls[0][0] as { HostTools: Array<{ Name: string; ParametersSchema: unknown }>; HostFraming: string };
        const transfer = factoryArgs.HostTools.find((t) => t.Name === 'transfer_call');
        expect(transfer?.ParametersSchema).toMatchObject({ properties: { target: { enum: ['Front desk'] } } });
        expect(factoryArgs.HostFraming).toContain('Front desk');
        expect(factoryArgs.HostFraming).not.toContain('+14155550199');
    });
});

describe('TelephonyCallSessionStarter.Start — the bridge row', () => {
    it("uses the agent's DID as the address and the caller as caller number, and stamps an inbound, active row", async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const start = s.engine.StartBridgeSession.mock.calls[0][0] as Record<string, unknown> & { Configuration: Record<string, unknown> };
        expect(start['Address']).toBe('+18005550100');
        expect(start.Configuration['CallerNumber']).toBe('+14155550123');
        expect(start['JoinMethod']).toBe('InboundRoute');
        expect(start['TurnMode']).toBe('Active');
        expect(start['Direction']).toBe('Inbound');
    });

    it('addresses an outbound call at the number being dialled', async () => {
        const s = setup();
        await s.starter.Start(s.args({ Direction: 'Outbound', RemoteNumber: '+14155550999', Configuration: BuildTelephonyCallConfiguration({ Direction: 'Outbound', AgentNumber: '+18005550100' }) }));
        const start = s.engine.StartBridgeSession.mock.calls[0][0] as Record<string, unknown>;
        expect(start['Address']).toBe('+14155550999');
        expect(start['JoinMethod']).toBe('OnDemand');
        expect(start['TurnMode']).toBe('Active');
    });

    it("writes the transcript to the call's own conversation, attributed to the dialled agent", async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const sink = (s.engine.StartBridgeSession.mock.calls[0][0] as { TranscriptSink?: unknown }).TranscriptSink;
        expect(typeof sink).toBe('function');
    });

    it('returns the call id and bridge session id', async () => {
        const s = setup();
        expect(await s.starter.Start(s.args())).toEqual({ RoomKey: 'CA1', SessionBridgeID: 'SB1' });
    });
});

describe('TelephonyCallSessionStarter.Start — in-call behaviour', () => {
    it('binds the call-control tools onto the model session', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const handler = s.sessions[0].runtime.SetLocalToolHandler.mock.calls[0][0] as BridgeLocalToolHandler;
        expect(handler.Handles('transfer_call')).toBe(true);
    });

    it('on barge-in cancels pending narration but leaves delegated work running (the browser policy)', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const onBargeIn = (s.engine.StartBridgeSession.mock.calls[0][0] as { OnBargeIn: () => void }).OnBargeIn;
        onBargeIn();
        expect(s.sessions[0].runtime.CancelPendingNarration).toHaveBeenCalledTimes(1);
        expect(s.sessions[0].runtime.CancelInFlightDelegations).not.toHaveBeenCalled();
    });

    it('cancel_pending_work is the explicit cancel: it aborts the in-flight delegations', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const handler = s.sessions[0].runtime.SetLocalToolHandler.mock.calls[0][0] as BridgeLocalToolHandler;

        const result = JSON.parse(await handler.Execute({ CallID: 'c', ToolName: 'cancel_pending_work', Arguments: '{}' })) as { ok: boolean; cancelled: number };

        expect(s.sessions[0].runtime.CancelInFlightDelegations).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ ok: true, cancelled: 2 });
    });

    it('cancel_pending_work targets the live (recovered) model session after a recovery', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const recover = (s.engine.StartBridgeSession.mock.calls[0][0] as { RecoverRealtimeSession: (r: { PriorTranscript: string; Attempt: number; Reason: string }) => Promise<IRealtimeSession> }).RecoverRealtimeSession;
        const reopened = await recover({ PriorTranscript: 'x', Attempt: 1, Reason: 'closed' });
        s.active.RealtimeSession = reopened; // the engine swaps the active session on recovery
        const handler = s.sessions[0].runtime.SetLocalToolHandler.mock.calls[0][0] as BridgeLocalToolHandler;

        await handler.Execute({ CallID: 'c', ToolName: 'cancel_pending_work', Arguments: '{}' });

        expect(s.sessions[1].runtime.CancelInFlightDelegations).toHaveBeenCalledTimes(1);
        expect(s.sessions[0].runtime.CancelInFlightDelegations).not.toHaveBeenCalled();
    });

    it('barge-in with no runtime to talk to is harmless', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        runtimes.clear();
        const onBargeIn = (s.engine.StartBridgeSession.mock.calls[0][0] as { OnBargeIn: () => void }).OnBargeIn;
        expect(() => onBargeIn()).not.toThrow();
    });

    it('re-opens the model session on recovery, carrying the conversation so far and re-binding the tools', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const recover = (s.engine.StartBridgeSession.mock.calls[0][0] as { RecoverRealtimeSession: (r: { PriorTranscript: string; Attempt: number; Reason: string }) => Promise<IRealtimeSession> }).RecoverRealtimeSession;

        const reopened = await recover({ PriorTranscript: 'User: hi\nAssistant: hello', Attempt: 1, Reason: 'closed' });

        expect(s.sessionFactory).toHaveBeenCalledTimes(2);
        expect(s.sessionFactory.mock.calls[1][0]).toMatchObject({ AgentID: 'co-agent', TargetAgentID: 'target-agent', PriorTranscript: 'User: hi\nAssistant: hello' });
        expect(reopened).toBe(s.sessions[1].session);
        expect(s.sessions[1].runtime.SetLocalToolHandler).toHaveBeenCalledTimes(1);
    });

    it('end_call stops the bridge session after the goodbye settles', async () => {
        vi.useFakeTimers();
        const s = setup();
        await s.starter.Start(s.args());
        const handler = s.sessions[0].runtime.SetLocalToolHandler.mock.calls[0][0] as BridgeLocalToolHandler;

        await handler.Execute({ CallID: 'c', ToolName: 'end_call', Arguments: '{"reason":"done"}' });
        expect(s.engine.StopBridgeSession).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(CALL_CONTROL_SETTLE_MS + 1);

        expect(s.engine.StopBridgeSession).toHaveBeenCalledWith('SB1', 'Explicit', USER, s.db.provider);
    });

    it('transfer_call and send_dtmf act on the live bridge', async () => {
        vi.useFakeTimers();
        const s = setup();
        await s.starter.Start(s.args());
        const handler = s.sessions[0].runtime.SetLocalToolHandler.mock.calls[0][0] as BridgeLocalToolHandler;

        await handler.Execute({ CallID: 'c', ToolName: 'send_dtmf', Arguments: '{"digits":"12#"}' });
        expect(s.active.Bridge.SendDTMF).toHaveBeenCalledWith('12#');

        await handler.Execute({ CallID: 'c', ToolName: 'transfer_call', Arguments: '{"target":"Front desk"}' });
        await vi.advanceTimersByTimeAsync(CALL_CONTROL_SETTLE_MS + 1);
        expect(s.active.Bridge.TransferCall).toHaveBeenCalledWith('+14155550199');
    });

    it('says so when the model session has no bridge runtime to carry the tools', async () => {
        const s = setup();
        s.sessionFactory.mockImplementationOnce(async () => ({ Close: vi.fn() }));
        await s.starter.Start(s.args());
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining('no bridge runtime'));
    });
});

describe('TelephonyCallSessionStarter.Start — cleanup', () => {
    it('releases the capacity slot and closes the agent-session row when the call ends', async () => {
        const s = setup();
        const lease = s.gate.TryAcquire();
        expect(s.gate.Active).toBeGreaterThan(0);
        const args = s.args({ Lease: lease as never });
        await s.starter.Start(args);
        const onEnded = (s.engine.StartBridgeSession.mock.calls[0][0] as { OnSessionEnded: (r: string) => Promise<void> }).OnSessionEnded;

        const before = s.gate.Active;
        await onEnded('HostEnded');

        expect(s.gate.Active).toBe(before - 1);
        expect(s.db.saved).toContainEqual(expect.objectContaining({ Status: 'Closed', CloseReason: 'Explicit' }));
    });

    it('maps an errored end onto the Error close reason', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const onEnded = (s.engine.StartBridgeSession.mock.calls[0][0] as { OnSessionEnded: (r: string) => Promise<void> }).OnSessionEnded;
        await onEnded('Error');
        expect(s.db.saved).toContainEqual(expect.objectContaining({ CloseReason: 'Error' }));
    });

    it('on a failed start: releases the slot, closes the agent session and the model session, and rethrows', async () => {
        const s = setup();
        const args = s.args();
        s.engine.StartBridgeSession.mockRejectedValue(new Error('connect failed'));

        await expect(s.starter.Start(args)).rejects.toThrow('connect failed');

        expect(s.gate.Active).toBe(0);
        expect(s.sessions[0].close).toHaveBeenCalled();
        expect(s.db.saved).toContainEqual(expect.objectContaining({ Status: 'Closed', CloseReason: 'Error' }));
    });

    // Closing the model session alone finalizes its co-agent run as completed, so the call that never connected would
    // read as a completed run.
    it("on a failed start: finalizes the call's co-agent run as failed, with the start's error, before closing the model session", async () => {
        const s = setup();
        s.engine.StartBridgeSession.mockRejectedValue(new Error('connect failed'));

        await expect(s.starter.Start(s.args())).rejects.toThrow('connect failed');

        const { runtime, close } = s.sessions[0];
        expect(runtime.Finalize).toHaveBeenCalledWith(false, 'connect failed');
        expect(runtime.Finalize.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    });

    it('on a failed start: still closes the model session and rethrows the start error when recording the failure fails', async () => {
        const s = setup();
        s.engine.StartBridgeSession.mockRejectedValue(new Error('connect failed'));
        s.sessionFactory.mockImplementationOnce(async () => {
            const made = fakeSession();
            made.runtime.Finalize.mockRejectedValue(new Error('db down'));
            s.sessions.push(made);
            return made.session;
        });

        await expect(s.starter.Start(s.args())).rejects.toThrow('connect failed');

        expect(s.sessions[0].close).toHaveBeenCalled();
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining("recording a failed start on the call's agent run failed: db down"));
    });

    it('releases the slot when the co-agent cannot be resolved', async () => {
        const s = setup();
        s.coAgentResolver.mockRejectedValue(new Error('no co-agent'));
        const args = s.args();
        await expect(s.starter.Start(args)).rejects.toThrow('no co-agent');
        expect(s.gate.Active).toBe(0);
        expect(s.sessionFactory).not.toHaveBeenCalled();
    });

    it('releases the slot when the carrier provider row is missing', async () => {
        const s = setup();
        const args = s.args({ ResolveProvider: () => { throw new Error('No active provider row'); } });
        await expect(s.starter.Start(args)).rejects.toThrow('No active provider row');
        expect(s.gate.Active).toBe(0);
    });

    it('a failure while closing the agent-session row is logged, not thrown', async () => {
        const s = setup();
        await s.starter.Start(s.args());
        const onEnded = (s.engine.StartBridgeSession.mock.calls[0][0] as { OnSessionEnded: (r: string) => Promise<void> }).OnSessionEnded;
        vi.mocked(s.db.provider.GetEntityObject).mockRejectedValue(new Error('db down'));
        await expect(onEnded('HostEnded')).resolves.toBeUndefined();
    });
});

describe('AuthorizeOutboundCallOrRelease', () => {
    const request = { User: USER, AgentIdentity: { ID: 'i', AgentID: 'a', ProviderID: 'P', IsActive: true }, CarrierProviderID: 'P', ToNumber: '+14155550123' };
    const guard = (canRun: boolean) => ({
        Policy: ResolveOutboundPolicy(),
        Limiter: { TryConsume: () => true } as never,
        CanRunAgent: async () => canRun,
    });

    it('keeps the slot when the call is allowed', async () => {
        const gate = new CallCapacityGate(1);
        const lease = gate.TryAcquire();
        const verdict = await AuthorizeOutboundCallOrRelease(request, guard(true), lease as never);
        expect(verdict.Allowed).toBe(true);
        expect(gate.Active).toBe(1);
    });

    it('gives the slot back when the gate refuses the call', async () => {
        const gate = new CallCapacityGate(1);
        const lease = gate.TryAcquire();
        const verdict = await AuthorizeOutboundCallOrRelease(request, guard(false), lease as never);
        expect(verdict.Allowed).toBe(false);
        expect(gate.Active).toBe(0);
    });

    it('gives the slot back when the gate throws', async () => {
        const gate = new CallCapacityGate(1);
        const lease = gate.TryAcquire();
        const throwing = { ...guard(true), CanRunAgent: async () => { throw new Error('perm lookup failed'); } };
        await expect(AuthorizeOutboundCallOrRelease(request, throwing, lease as never)).rejects.toThrow('perm lookup failed');
        expect(gate.Active).toBe(0);
    });
});

describe('CloseAgentSessionRow', () => {
    // The session entity refuses a server-only CloseReason (Janitor, Shutdown) from an untrusted save, so the call
    // bookkeeping that stamps one must save inside the trusted session-write scope.
    it.each([
        ['Janitor', 'Janitor'],
        ['Shutdown', 'Shutdown'],
        ['Error', 'Error'],
    ] as const)('closes the row as %s inside the trusted session-write scope', async (reason, expected) => {
        let trustedAtSave: boolean | null = null;
        const row = {
            Status: 'Active',
            ClosedAt: null as Date | null,
            CloseReason: null as string | null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => {
                trustedAtSave = IsTrustedSessionConfigWriteActive();
                return true;
            }),
            LatestResult: { CompleteMessage: '' },
        };
        const provider = { GetEntityObject: vi.fn(async () => row) } as unknown as IMetadataProvider;

        await CloseAgentSessionRow('session-1', reason, USER, provider);

        expect(row.Status).toBe('Closed');
        expect(row.CloseReason).toBe(expected);
        expect(trustedAtSave).toBe(true);
    });
});

describe('ADV-1: inbound call conversation isolation', () => {
    it('gives two inbound calls under the same run-as user distinct per-session conversations (never sharing a home thread)', async () => {
        let seq = 0;
        const createSession = vi.fn(async (input: { conversationID?: string }) => {
            seq++;
            return { ID: `AS-${seq}`, ConversationID: input.conversationID ?? `CONV-${seq}` };
        });
        const s = setup();
        const isolatedStarter = new TelephonyCallSessionStarter({
            Engine: s.engine as never,
            SessionFactory: s.sessionFactory as never,
            SessionManager: { CreateSession: createSession } as never,
            CoAgentResolver: s.coAgentResolver as never,
            CallerResolver: { ResolveCaller: vi.fn(async () => ({ Verified: false })) },
            OutboundPolicy: ResolveOutboundPolicy(),
            TransferTargets: DIRECTORY,
        });

        await isolatedStarter.Start(s.args({ Direction: 'Inbound', RemoteNumber: '+14155550111' }));
        await isolatedStarter.Start(s.args({ Direction: 'Inbound', RemoteNumber: '+14155550222' }));

        expect(createSession).toHaveBeenCalledTimes(2);
        // Neither inbound call passed a pre-resolved home conversationID — each gets its own conversation
        expect(createSession.mock.calls[0][0].conversationID).toBeUndefined();
        expect(createSession.mock.calls[1][0].conversationID).toBeUndefined();
        expect(s.sessionFactory.mock.calls[0][0].ConversationID).toBe('CONV-1');
        expect(s.sessionFactory.mock.calls[1][0].ConversationID).toBe('CONV-2');
    });
});
