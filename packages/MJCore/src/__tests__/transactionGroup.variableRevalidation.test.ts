/**
 * Transaction groups: an entity that opts in via `EnforceSyncValidateOnTransactionVariable`
 * is re-validated after `Use` variable values are applied, and the group refuses to continue
 * when that validation fails. Entities that do not opt in are never re-validated here.
 */
import { describe, it, expect, vi } from 'vitest';
import { ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/global';
import { BaseEntity } from '../generic/baseEntity';
import { TransactionGroupBase, TransactionResult, TransactionVariable } from '../generic/transactionGroup';

class ExposedTransactionGroup extends TransactionGroupBase {
    protected async HandleSubmit(): Promise<TransactionResult[]> {
        return [];
    }
    public ApplyVariables(entity: BaseEntity): number {
        return this.SetEntityValuesFromVariables(entity);
    }
}

function fakeEntity(enforce: boolean, valid: boolean) {
    const validate = vi.fn(() => {
        const r = new ValidationResult();
        r.Success = valid;
        if (!valid) {
            r.Errors.push(new ValidationErrorInfo('Type', 'blocked by entity validation', 'Owner', ValidationErrorType.Failure));
        }
        return r;
    });
    const entity = {
        Set: vi.fn(),
        Validate: validate,
        EnforceSyncValidateOnTransactionVariable: enforce,
    };
    return { entity: entity as unknown as BaseEntity, validate, set: entity.Set };
}

function groupUsing(target: BaseEntity): ExposedTransactionGroup {
    const tg = new ExposedTransactionGroup();
    const define = new TransactionVariable('v', {} as BaseEntity, 'ID', 'Define');
    define.ProcessedValue = 'value-from-earlier-item';
    tg.AddVariable(define);
    tg.AddVariable(new TransactionVariable('v', target, 'Type', 'Use'));
    return tg;
}

describe('TransactionGroupBase.SetEntityValuesFromVariables re-validation', () => {
    it('throws when an opted-in entity fails Validate() after variables are applied', () => {
        const { entity, validate, set } = fakeEntity(true, false);
        expect(() => groupUsing(entity).ApplyVariables(entity)).toThrow('blocked by entity validation');
        expect(set).toHaveBeenCalledWith('Type', 'value-from-earlier-item');
        expect(validate).toHaveBeenCalledTimes(1);
    });

    it('passes when an opted-in entity validates', () => {
        const { entity, validate } = fakeEntity(true, true);
        expect(groupUsing(entity).ApplyVariables(entity)).toBe(1);
        expect(validate).toHaveBeenCalledTimes(1);
    });

    it('does not re-validate entities that have not opted in', () => {
        const { entity, validate } = fakeEntity(false, false);
        expect(groupUsing(entity).ApplyVariables(entity)).toBe(1);
        expect(validate).not.toHaveBeenCalled();
    });

    it('does not re-validate when no variable was applied', () => {
        const { entity, validate } = fakeEntity(true, false);
        expect(new ExposedTransactionGroup().ApplyVariables(entity)).toBe(0);
        expect(validate).not.toHaveBeenCalled();
    });

    it('BaseEntity does not opt in by default', () => {
        const getter = Object.getOwnPropertyDescriptor(BaseEntity.prototype, 'EnforceSyncValidateOnTransactionVariable')?.get;
        expect(getter?.call({})).toBe(false);
    });
});
