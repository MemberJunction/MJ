import { describe, expect, it } from 'vitest';
import { BaseAction } from '@memberjunction/actions';
import { MJGlobal } from '@memberjunction/global';
import { BettyAction } from '../index';

describe('BettyAction registration and barrel export (Finding 1383)', () => {
    it('exports BettyAction from the package entrypoint', () => {
        expect(BettyAction).toBeDefined();
        expect(typeof BettyAction).toBe('function');
    });

    it('registers BettyAction in ClassFactory under DriverClass "BettyAction"', () => {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseAction, 'BettyAction');
        expect(reg).toBeDefined();
        expect(reg?.SubClass).toBe(BettyAction);

        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, 'BettyAction');
        expect(instance).toBeInstanceOf(BettyAction);
    });
});
