import { DatabaseProviderBase } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
vi.mock('@memberjunction/actions-base', () => ({ CheckActionRunAuthorization: vi.fn() }));
vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { GetSystemUser: () => ({ ID: 'reader' }), FindUser: vi.fn() } },
}));
/**
 * Unit tests for `MJUserRoutineEntityServer` — the server-side UserRoutine gate:
 *   - Validate(): rejects invalid cron expressions, cron/timezone combos that cannot compute
 *     a next occurrence, and a TargetType without a TargetID; enforces the ownership defense
 *     (non-Owner-type users may only save routines they own, compared against the PRE-save owner).
 *   - Save(): defaults UserID to the context user on first save; recomputes NextRunAt when the
 *     schedule inputs changed or NextRunAt was never computed — but ALWAYS respects an
 *     explicitly-set (dirty) NextRunAt (the dispatcher's claim path).
 *
 * The heavy generated base (`MJUserRoutineEntity`) is mocked to a settable stub with
 * configurable per-field Dirty/OldValue state; `@memberjunction/scheduling-engine` is mocked
 * with lightweight fakes that emulate the cron helper CONTRACT (sentinel 'BAD CRON' /
 * 'Bad/Zone' inputs fail) — real cron behavior is covered by the scheduling-engine package's
 * own UserRoutineProcessor tests.
 */
import { describe, it, expect, vi } from 'vitest';
import { ValidationResult } from '@memberjunction/global';

// Neutralize the class-factory registration decorator; keep UUIDsEqual real.
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual };
});

// Contract-level fakes for the cron helper — sentinel inputs fail, everything else computes
// a deterministic next occurrence that respects the StartAt floor.
vi.mock('@memberjunction/scheduling-engine', () => ({
    CronExpressionHelper: {
        ValidateExpression: (expr: string): ValidationResult => {
            const r = new ValidationResult();
            if (expr === 'BAD CRON' || !expr) {
                r.Success = false;
                r.Errors.push({
                    Source: 'CronExpression',
                    Message: 'Invalid cron expression',
                    Value: expr,
                    Type: 'Failure',
                } as ValidationResult['Errors'][number]);
            } else {
                r.Success = true;
            }
            return r;
        },
    },
    ComputeRoutineNextRunAt: (expr: string, tz: string, from: Date, startAt?: Date | null): Date => {
        if (expr === 'BAD CRON') throw new Error('Invalid cron expression');
        if (tz === 'Bad/Zone') throw new Error('Invalid timezone');
        const base = startAt != null && startAt.getTime() > from.getTime() ? startAt : from;
        return new Date(base.getTime() + 3_600_000); // "next hour" — deterministic stand-in
    },
}));

interface FieldState {
    Dirty?: boolean;
    OldValue?: unknown;
}

// Settable base standing in for the generated `MJUserRoutineEntity`, with configurable
// per-field Dirty/OldValue state so the subclass's GetFieldByName-driven logic is testable.
vi.mock('@memberjunction/core-entities', () => {
    class MockMJUserRoutineEntity {
        public UserID: string | null = null;
        public CronExpression = '0 0 * * * *';
        public Timezone = 'UTC';
        public StartAt: Date | null = null;
        public EndAt: Date | null = null;
        public TargetType: string | null = 'Action';
        public TargetID: string | null = 'AAAAAAAA-0000-0000-0000-000000000001';
        public NextRunAt: Date | null = null;
        public ID = 'RRRRRRRR-0000-0000-0000-00000000000R';
        public IsSaved = false;
        public ContextCurrentUser: { ID: string; Type: string | null } | null = null;
        public SuperSaveCalled = false;
        public SuperDeleteCalled = false;
        public ProviderToUse: unknown = {};
        public RunViewProviderToUse: unknown = {};
        private fieldState: Record<string, FieldState> = {};
        public SetFieldState(name: string, state: FieldState): void {
            this.fieldState[name] = state;
        }
        public GetFieldByName(name: string): FieldState {
            return this.fieldState[name] ?? { Dirty: false, OldValue: null };
        }
        public async ValidateAsync(): Promise<ValidationResult> { return this.Validate(); }
        public Validate(): ValidationResult {
            const r = new ValidationResult();
            r.Success = true;
            return r;
        }
        public async Save(): Promise<boolean> {
            this.SuperSaveCalled = true;
            return true;
        }
        public async Delete(): Promise<boolean> {
            this.SuperDeleteCalled = true;
            return true;
        }
    }
    return { MJUserRoutineEntity: MockMJUserRoutineEntity };
});

import { RunView } from '@memberjunction/core';
import { MJUserRoutineEntityServer } from '../custom/MJUserRoutineEntityServer.server';

/** The mock base's extra test hooks, layered over the subclass's typed surface. */
interface MockHooks {
    IsSaved: boolean;
    ContextCurrentUser: { ID: string; Type: string | null } | null;
    SuperSaveCalled: boolean;
    SuperDeleteCalled: boolean;
    TargetID: string | null;
    SetFieldState(name: string, state: FieldState): void;
}

function makeEntity(): MJUserRoutineEntityServer & MockHooks {
    return new MJUserRoutineEntityServer() as MJUserRoutineEntityServer & MockHooks;
}

describe('MJUserRoutineEntityServer.Validate', () => {
    it('rejects an invalid cron expression', () => {
        const e = makeEntity();
        e.CronExpression = 'BAD CRON';
        const result = e.Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors.some(err => err.Source === 'CronExpression')).toBe(true);
    });

    it('rejects a valid cron with a timezone that cannot compute a next occurrence', () => {
        const e = makeEntity();
        e.Timezone = 'Bad/Zone';
        const result = e.Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors.some(err => err.Source === 'CronExpression' && err.Message.includes('Bad/Zone'))).toBe(true);
    });

    it('rejects a TargetType without a TargetID', () => {
        const e = makeEntity();
        e.TargetID = null;
        const result = e.Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors.some(err => err.Source === 'TargetID')).toBe(true);
    });

    it('passes for a valid schedule + target', () => {
        const e = makeEntity();
        expect(e.Validate().Success).toBe(true);
    });

    describe('ownership defense', () => {
        it('blocks a non-Owner-type user from saving a routine they do not own', () => {
            const e = makeEntity();
            e.UserID = 'AAAAAAAA-0000-0000-0000-00000000000A'; // someone else's routine
            e.ContextCurrentUser = { ID: 'BBBBBBBB-0000-0000-0000-00000000000B', Type: 'User' };
            const result = e.Validate();
            expect(result.Success).toBe(false);
            expect(result.Errors.some(err => err.Source === 'UserID')).toBe(true);
        });

        it('compares against the PRE-save owner — reassigning UserID cannot bypass the gate', () => {
            const e = makeEntity();
            e.UserID = 'BBBBBBBB-0000-0000-0000-00000000000B'; // attacker sets themselves as owner
            e.SetFieldState('UserID', { Dirty: true, OldValue: 'AAAAAAAA-0000-0000-0000-00000000000A' });
            e.ContextCurrentUser = { ID: 'BBBBBBBB-0000-0000-0000-00000000000B', Type: 'User' };
            const result = e.Validate();
            expect(result.Success).toBe(false);
            expect(result.Errors.some(err => err.Source === 'UserID')).toBe(true);
        });

        it('keeps a saved routine with its owner when a non-Owner-type user sets another UserID', () => {
            const e = makeEntity();
            e.IsSaved = true;
            e.UserID = 'AAAAAAAA-0000-0000-0000-00000000000A';
            e.SetFieldState('UserID', { Dirty: true, OldValue: 'BBBBBBBB-0000-0000-0000-00000000000B' });
            e.ContextCurrentUser = { ID: 'BBBBBBBB-0000-0000-0000-00000000000B', Type: 'User' };
            const result = e.Validate();
            expect(result.Success).toBe(false);
            expect(result.Errors.some(err => err.Source === 'UserID')).toBe(true);
        });

        it('creates a routine for a non-Owner-type user only with themselves as UserID', () => {
            const e = makeEntity();
            e.IsSaved = false;
            // After NewRecord() the first write becomes OldValue; a later write changes UserID.
            e.UserID = 'AAAAAAAA-0000-0000-0000-00000000000A';
            e.SetFieldState('UserID', { Dirty: true, OldValue: 'BBBBBBBB-0000-0000-0000-00000000000B' });
            e.ContextCurrentUser = { ID: 'BBBBBBBB-0000-0000-0000-00000000000B', Type: 'User' };
            const result = e.Validate();
            expect(result.Success).toBe(false);
            expect(result.Errors.some(err => err.Source === 'UserID')).toBe(true);
        });

        it('allows the owner to save their own routine (case-insensitive UUID comparison)', () => {
            const e = makeEntity();
            e.UserID = 'aaaaaaaa-0000-0000-0000-00000000000a';
            e.ContextCurrentUser = { ID: 'AAAAAAAA-0000-0000-0000-00000000000A', Type: 'User' };
            expect(e.Validate().Success).toBe(true);
        });

        it('exempts Owner-type users (admins + the scheduler system user)', () => {
            const e = makeEntity();
            e.UserID = 'AAAAAAAA-0000-0000-0000-00000000000A';
            e.ContextCurrentUser = { ID: 'BBBBBBBB-0000-0000-0000-00000000000B', Type: 'Owner' };
            expect(e.Validate().Success).toBe(true);
        });

        it('skips the gate when there is no context user (system path)', () => {
            const e = makeEntity();
            e.UserID = 'AAAAAAAA-0000-0000-0000-00000000000A';
            e.ContextCurrentUser = null;
            expect(e.Validate().Success).toBe(true);
        });
    });
});

describe('MJUserRoutineEntityServer.Save', () => {
    it('defaults UserID to the context user on first save when unset', async () => {
        const e = makeEntity();
        e.IsSaved = false;
        e.ContextCurrentUser = { ID: 'CCCCCCCC-0000-0000-0000-00000000000C', Type: 'User' };
        await e.Save();
        expect(e.UserID).toBe('CCCCCCCC-0000-0000-0000-00000000000C');
        expect(e.SuperSaveCalled).toBe(true);
    });

    it('computes NextRunAt when it was never set', async () => {
        const e = makeEntity();
        e.NextRunAt = null;
        const before = Date.now();
        await e.Save();
        expect(e.NextRunAt).not.toBeNull();
        expect(e.NextRunAt!.getTime()).toBeGreaterThan(before);
    });

    it('recomputes NextRunAt when a schedule field of a SAVED routine is dirty', async () => {
        const e = makeEntity();
        e.IsSaved = true; // editing an existing routine's cron; on an unsaved record a set NextRunAt is explicit
        const stale = new Date('2020-01-01T00:00:00.000Z');
        e.NextRunAt = stale;
        e.SetFieldState('CronExpression', { Dirty: true, OldValue: '0 0 0 * * *' });
        await e.Save();
        expect(e.NextRunAt!.getTime()).not.toBe(stale.getTime());
    });

    it('respects the StartAt floor when recomputing', async () => {
        const e = makeEntity();
        e.NextRunAt = null;
        e.StartAt = new Date(Date.now() + 7 * 24 * 3_600_000); // window opens in a week
        await e.Save();
        expect(e.NextRunAt!.getTime()).toBeGreaterThanOrEqual(e.StartAt.getTime());
    });

    it('NEVER overrides an explicitly-set (dirty) NextRunAt — the dispatcher claim path', async () => {
        const e = makeEntity();
        const explicit = new Date('2020-01-01T00:00:00.000Z');
        e.NextRunAt = explicit;
        e.SetFieldState('NextRunAt', { Dirty: true, OldValue: null });
        e.SetFieldState('CronExpression', { Dirty: true, OldValue: 'x' }); // even with the schedule dirty
        await e.Save();
        expect(e.NextRunAt!.getTime()).toBe(explicit.getTime());
    });

    it('computes NextRunAt on create even when a NULL NextRunAt arrived dirty — the GraphQL create path marks every provided field dirty', async () => {
        const e = makeEntity();
        e.IsSaved = false;
        e.NextRunAt = null;
        e.SetFieldState('NextRunAt', { Dirty: true, OldValue: null }); // client sent its untouched null
        const before = Date.now();
        await e.Save();
        expect(e.NextRunAt).not.toBeNull();
        expect(e.NextRunAt!.getTime()).toBeGreaterThan(before);
    });

    it('keeps an explicit NextRunAt on a NEW record whose schedule fields were changed before the first save', async () => {
        // After NewRecord(), a field's FIRST write also becomes its OldValue, so a later write makes it
        // Dirty while a single write does not. A one-shot built with a default cron that is then cleared
        // reads as "schedule changed, NextRunAt not explicit"; recomputing yields null (no cron, no
        // StartAt) and the dispatcher's roll-up then disables the routine. On an unsaved record a
        // non-null NextRunAt is the caller's explicit time.
        const e = makeEntity();
        e.IsSaved = false;
        const when = new Date('2030-01-01T15:00:00Z');
        (e as unknown as { ScheduleMode: string }).ScheduleMode = 'OneShot';
        e.CronExpression = null as unknown as string;
        e.NextRunAt = when;
        e.SetFieldState('NextRunAt', { Dirty: false, OldValue: when });
        e.SetFieldState('CronExpression', { Dirty: true, OldValue: '0 0 * * * *' });
        await e.Save();
        expect(e.NextRunAt).toBe(when);
    });

    it('leaves NextRunAt untouched when nothing schedule-related changed', async () => {
        const e = makeEntity();
        const existing = new Date('2030-06-01T00:00:00.000Z');
        e.NextRunAt = existing;
        await e.Save();
        expect(e.NextRunAt!.getTime()).toBe(existing.getTime());
    });

    it('leaves NextRunAt null (and still saves) when the cron helper throws — Validate() owns the rejection', async () => {
        const e = makeEntity();
        e.CronExpression = 'BAD CRON';
        e.NextRunAt = null;
        await e.Save();
        expect(e.NextRunAt).toBeNull();
        expect(e.SuperSaveCalled).toBe(true);
    });
});

describe('MJUserRoutineEntityServer.Delete', () => {
    /** A dependent row (recipient/run) whose Delete outcome is scripted. */
    function dependent(deleteResult: boolean): { Delete: () => Promise<boolean>; DeleteCalls: () => number } {
        let calls = 0;
        return {
            Delete: async () => {
                calls++;
                return deleteResult;
            },
            DeleteCalls: () => calls,
        };
    }

    function stubDependents(recipients: Array<{ Delete(): Promise<boolean> }>, runs: Array<{ Delete(): Promise<boolean> }>): void {
        vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValue([
            { Success: true, Results: recipients },
            { Success: true, Results: runs },
        ] as unknown as Awaited<ReturnType<RunView['RunViews']>>);
    }

    it('cascades recipients + run bookkeeping BEFORE the routine row (FK cleanup)', async () => {
        const r1 = dependent(true);
        const u1 = dependent(true);
        const u2 = dependent(true);
        stubDependents([r1], [u1, u2]);
        const e = makeEntity();
        const ok = await e.Delete();
        expect(ok).toBe(true);
        expect(r1.DeleteCalls()).toBe(1);
        expect(u1.DeleteCalls()).toBe(1);
        expect(u2.DeleteCalls()).toBe(1);
        expect(e.SuperDeleteCalled).toBe(true);
        vi.restoreAllMocks();
    });

    it('aborts (routine row untouched) when a dependent delete fails', async () => {
        const failing = dependent(false);
        stubDependents([], [failing]);
        const e = makeEntity();
        const ok = await e.Delete();
        expect(ok).toBe(false);
        expect(e.SuperDeleteCalled).toBe(false);
        vi.restoreAllMocks();
    });

    it('deletes cleanly when there are no dependents at all', async () => {
        stubDependents([], []);
        const e = makeEntity();
        const ok = await e.Delete();
        expect(ok).toBe(true);
        expect(e.SuperDeleteCalled).toBe(true);
        vi.restoreAllMocks();
    });
});

it('validates the prospective target as its owner even for an administrator save', async () => {
    const routine = makeEntity();
    const owner = { ID: 'AAAAAAAA-0000-4000-8000-00000000000A', IsActive: true };
    routine.ContextCurrentUser = { ID: 'admin', Type: 'Owner' };
    routine.UserID = owner.ID;
    routine.TargetType = 'Action';
    routine.TargetID = 'BBBBBBBB-0000-4000-8000-00000000000B';
    const provider = Object.create(DatabaseProviderBase.prototype, {
        GetEntityObject: { value: async () => ({ Load: async () => true, Status: 'Active', ID: routine.TargetID }) },
    });
    Reflect.set(routine, 'ProviderToUse', provider);
    vi.mocked(UserCache.Instance.FindUser).mockResolvedValue(owner as NonNullable<Awaited<ReturnType<typeof UserCache.Instance.FindUser>>>);
    const check = vi.mocked(CheckActionRunAuthorization).mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ActionID: routine.TargetID, Reason: 'revoked' });
    expect((await routine.ValidateAsync()).Success).toBe(true);
    expect(check).toHaveBeenCalledWith([routine.TargetID], owner, provider, { ID: 'reader' });
    expect((await routine.ValidateAsync()).Success).toBe(false);
});

it.each(['Status', 'NextRunAt', 'LastRunAt'])('allows a routine lifecycle update to %s after revocation', async field => {
    const routine = makeEntity();
    routine.IsSaved = true;
    routine.UserID = 'AAAAAAAA-0000-4000-8000-00000000000A';
    routine.ContextCurrentUser = { ID: routine.UserID, Type: 'User' };
    routine.SetFieldState(field, { Dirty: true });
    const check = vi.mocked(CheckActionRunAuthorization).mockClear();
    expect((await routine.ValidateAsync()).Success).toBe(true);
    expect(check).not.toHaveBeenCalled();
});
