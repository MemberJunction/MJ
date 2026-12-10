import { describe, it, expect, afterEach } from 'vitest';
import {
    RegisterDataHook,
    GetDataHooks,
    ClearAllDataHooks,
    RegisterPostRunViewProtectedEntity,
    IsPostRunViewProtectedEntity,
    ClearPostRunViewProtectedEntities,
} from '../generic/dataHooks';

describe('PostRunView protected entity registry', () => {
    afterEach(() => {
        ClearPostRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    it('matches a registered entity trimmed and in any case, and nothing else', () => {
        expect(IsPostRunViewProtectedEntity('MJ: Conversations')).toBe(false);

        RegisterPostRunViewProtectedEntity('MJ: Conversations');

        expect(IsPostRunViewProtectedEntity('MJ: Conversations')).toBe(true);
        expect(IsPostRunViewProtectedEntity('  mj: conversations  ')).toBe(true);
        expect(IsPostRunViewProtectedEntity('MJ: CONVERSATIONS')).toBe(true);
        expect(IsPostRunViewProtectedEntity('MJ: Conversation Details')).toBe(false);
        expect(IsPostRunViewProtectedEntity('')).toBe(false);
        expect(IsPostRunViewProtectedEntity(undefined)).toBe(false);
    });

    it('ignores empty and whitespace names', () => {
        RegisterPostRunViewProtectedEntity('');
        RegisterPostRunViewProtectedEntity('   ');
        expect(IsPostRunViewProtectedEntity(' ')).toBe(false);
    });

    it('keeps registrations when ClearAllDataHooks runs, and drops them on ClearPostRunViewProtectedEntities', () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversation Details');
        RegisterDataHook('PostRunView', () => undefined);

        ClearAllDataHooks();
        expect(GetDataHooks('PostRunView')).toHaveLength(0);
        expect(IsPostRunViewProtectedEntity('MJ: Conversation Details')).toBe(true);

        ClearPostRunViewProtectedEntities();
        expect(IsPostRunViewProtectedEntity('MJ: Conversation Details')).toBe(false);
    });
});
