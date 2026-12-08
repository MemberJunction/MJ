/**
 * Unit tests for `MJEntityActionEntityServer`: only an Owner may set or change an entity action's
 * `RunAsUserID`, the user its record events run as.
 *
 * The extended base (`MJEntityActionEntityExtended`) is mocked to a settable stub with per-field
 * Dirty state and a `Save()` that mirrors `BaseEntity.Save()`'s two relevant behaviours — an ordinary
 * save runs `Validate()`, a `ReplayOnly` save skips it — as MJUserEntityServer.test.ts does.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/actions-base', () => {
    class StubEntityActionEntity {
        public RunAsUserID: string | null = null;
        public IsSaved = true;
        public ContextCurrentUser: { ID: string; Type: string } | null = null;
        public SuperSaveCalled = false;
        public Results: Array<{ Message: string }> = [];
        private dirty = new Set<string>();

        public MarkDirty(name: string): void {
            this.dirty.add(name);
        }
        public GetFieldByName(name: string): { Dirty: boolean } {
            return { Dirty: this.dirty.has(name) };
        }
        protected get ActiveUser(): { ID: string; Type: string } | null {
            return this.ContextCurrentUser;
        }
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }
        public async Save(options?: { ReplayOnly?: boolean }): Promise<boolean> {
            this.SuperSaveCalled = true;
            return options?.ReplayOnly ? true : this.Validate().Success;
        }
        public RegisterResultHistoryEntry(result: { Message: string }): void {
            this.Results.push(result);
        }
    }
    return { MJEntityActionEntityExtended: StubEntityActionEntity };
});

import { MJEntityActionEntityServer, RUN_AS_USER_OWNER_ONLY_MESSAGE } from '../custom/MJEntityActionEntityServer.server.js';

interface StubHooks {
    MarkDirty(name: string): void;
    SuperSaveCalled: boolean;
    Results: Array<{ Message: string }>;
    ContextCurrentUser: { ID: string; Type: string } | null;
    IsSaved: boolean;
}

const OWNER = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner          ' };
const DEVELOPER = { ID: '22222222-2222-2222-2222-222222222222', Type: 'User           ' };
const PRINCIPAL_ID = '5E000000-0000-0000-0000-000000000009';

function binding(caller: { ID: string; Type: string } | null, saved: boolean): MJEntityActionEntityServer & StubHooks {
    const e = new MJEntityActionEntityServer() as MJEntityActionEntityServer & StubHooks;
    e.IsSaved = saved;
    e.ContextCurrentUser = caller;
    return e;
}

describe('MJEntityActionEntityServer — RunAsUserID is Owner-only', () => {
    it('REJECTS a non-Owner creating a binding that names a principal', () => {
        const e = binding(DEVELOPER, false);
        e.RunAsUserID = PRINCIPAL_ID;

        const result = e.Validate();

        expect(result.Success).toBe(false);
        expect((result.Errors[0] as { Source: string; Message: string }).Source).toBe('RunAsUserID');
        expect((result.Errors[0] as { Message: string }).Message).toBe(RUN_AS_USER_OWNER_ONLY_MESSAGE);
    });

    it('REJECTS a non-Owner changing or clearing the principal on a saved binding', () => {
        for (const value of [PRINCIPAL_ID, null]) {
            const e = binding(DEVELOPER, true);
            e.RunAsUserID = value;
            e.MarkDirty('RunAsUserID');
            expect(e.Validate().Success).toBe(false);
        }
    });

    it('ALLOWS a non-Owner to save a binding without touching RunAsUserID, even one that has a principal', () => {
        const created = binding(DEVELOPER, false);
        expect(created.Validate().Success).toBe(true);

        const edited = binding(DEVELOPER, true);
        edited.RunAsUserID = PRINCIPAL_ID; // loaded with it, not changed
        edited.MarkDirty('Status');
        expect(edited.Validate().Success).toBe(true);
    });

    it('ALLOWS an Owner (whatever the NCHAR padding of its Type) to set it — mj sync push runs as the Owner system user', () => {
        const e = binding(OWNER, false);
        e.RunAsUserID = PRINCIPAL_ID;
        expect(e.Validate().Success).toBe(true);
    });

    it('an ordinary non-Owner save that sets it is refused through Validate()', async () => {
        const e = binding(DEVELOPER, false);
        e.RunAsUserID = PRINCIPAL_ID;
        await expect(e.Save()).resolves.toBe(false);
    });

    it('REFUSES a non-Owner ReplayOnly save that sets it, without reaching the write', async () => {
        const e = binding(DEVELOPER, true);
        e.RunAsUserID = PRINCIPAL_ID;
        e.MarkDirty('RunAsUserID');

        await expect(e.Save({ ReplayOnly: true })).resolves.toBe(false);
        expect(e.SuperSaveCalled).toBe(false);
        expect(e.Results[0].Message).toContain('ReplayOnly');
    });

    it('lets a ReplayOnly save through when RunAsUserID is untouched, or the caller is an Owner', async () => {
        const untouched = binding(DEVELOPER, true);
        await expect(untouched.Save({ ReplayOnly: true })).resolves.toBe(true);

        const owner = binding(OWNER, true);
        owner.RunAsUserID = PRINCIPAL_ID;
        owner.MarkDirty('RunAsUserID');
        await expect(owner.Save({ ReplayOnly: true })).resolves.toBe(true);
    });
});
