import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, RunView, TransactionGroupBase, TransactionItem, ValidationResult } from '@memberjunction/core';
import { MJAIVendorAgreementTermEntityExtended } from '../MJAIVendorAgreementTermEntityExtended';

const AGREEMENT_ID = '44444444-4444-4444-8444-444444444401';
const PRIOR_TERM_ID = '55555555-5555-4555-8555-555555555501';
const NEW_TERM_ID = '55555555-5555-4555-8555-555555555502';

class InMemoryTransactionGroup extends TransactionGroupBase {
    protected async HandleSubmit(): Promise<Array<{ Transaction: TransactionItem; Result: Record<string, unknown>; Success: boolean }>> {
        return [];
    }
    protected MapVariableValues(): void {
        // no-op for unit test
    }
    public QueueItem(entity: BaseEntity, op: 'Create' | 'Update' | 'Delete'): void {
        const item = new TransactionItem(entity, op, '', {}, {}, () => undefined);
        this.AddTransaction(item);
    }
}

function makeExtendedTerm(fields: {
    ID: string;
    AgreementID: string;
    ModelID?: string | null;
    EffectiveFrom: Date;
    EffectiveTo?: Date | null;
    AppliesOnAllPlatforms?: boolean;
    MaxRetentionDays?: number | null;
    LastVerifiedAt?: Date | null;
    IsSaved?: boolean;
    TransactionGroup?: TransactionGroupBase | null;
}): MJAIVendorAgreementTermEntityExtended {
    const term = Object.create(MJAIVendorAgreementTermEntityExtended.prototype) as MJAIVendorAgreementTermEntityExtended;
    const store: Record<string, unknown> = {
        ID: fields.ID,
        AgreementID: fields.AgreementID,
        ModelID: fields.ModelID ?? null,
        EffectiveFrom: fields.EffectiveFrom,
        EffectiveTo: fields.EffectiveTo ?? null,
        AppliesOnAllPlatforms: fields.AppliesOnAllPlatforms ?? false,
        MaxRetentionDays: fields.MaxRetentionDays ?? 0,
        LastVerifiedAt: fields.LastVerifiedAt ?? null,
    };

    Object.defineProperties(term, {
        ID: { get: () => store['ID'] as string, configurable: true },
        AgreementID: { get: () => store['AgreementID'] as string, configurable: true },
        ModelID: { get: () => store['ModelID'] as string | null, configurable: true },
        EffectiveFrom: { get: () => store['EffectiveFrom'] as Date, configurable: true },
        EffectiveTo: { get: () => store['EffectiveTo'] as Date | null, configurable: true },
        AppliesOnAllPlatforms: { get: () => store['AppliesOnAllPlatforms'] as boolean, configurable: true },
        MaxRetentionDays: { get: () => store['MaxRetentionDays'] as number | null, configurable: true },
        LastVerifiedAt: { get: () => store['LastVerifiedAt'] as Date | null, configurable: true },
        IsSaved: { get: () => fields.IsSaved ?? false, configurable: true },
        TransactionGroup: { get: () => fields.TransactionGroup ?? null, configurable: true },
        ContextCurrentUser: { get: () => undefined, configurable: true },
    });

    vi.spyOn(BaseEntity.prototype, 'ValidateAsync').mockResolvedValue(new ValidationResult());
    return term;
}

describe('MJAIVendorAgreementTermEntityExtended — TransactionGroup-aware atomic rollover validation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('allows inserting a successor term when the open-ended prior term is queued with EffectiveTo = new EffectiveFrom in the same TransactionGroup', async () => {
        const priorStart = new Date('2026-01-01T00:00:00.000Z');
        const rolloverAt = new Date('2027-06-15T12:00:00.000Z');

        // Database still sees the prior term as open-ended before Commit
        const dbOpenPrior = makeExtendedTerm({
            ID: PRIOR_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: priorStart,
            EffectiveTo: null,
            IsSaved: true,
        });
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [dbOpenPrior],
            UserViewRunID: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        });

        const tg = new InMemoryTransactionGroup();
        const queuedPriorClose = makeExtendedTerm({
            ID: PRIOR_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: priorStart,
            EffectiveTo: rolloverAt,
            IsSaved: true,
            TransactionGroup: tg,
        });
        tg.QueueItem(queuedPriorClose, 'Update');

        const successorTerm = makeExtendedTerm({
            ID: NEW_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: rolloverAt,
            EffectiveTo: null,
            IsSaved: false,
            TransactionGroup: tg,
        });

        const validation = await successorTerm.ValidateAsync();
        expect(validation.Success).toBe(true);
        expect(validation.Errors).toHaveLength(0);
    });

    it('rejects inserting a successor term when the open-ended prior term is NOT queued in the same TransactionGroup', async () => {
        const priorStart = new Date('2026-01-01T00:00:00.000Z');
        const rolloverAt = new Date('2027-06-15T12:00:00.000Z');

        const dbOpenPrior = makeExtendedTerm({
            ID: PRIOR_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: priorStart,
            EffectiveTo: null,
            IsSaved: true,
        });
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [dbOpenPrior],
            UserViewRunID: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        });

        const successorTerm = makeExtendedTerm({
            ID: NEW_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: rolloverAt,
            EffectiveTo: null,
            IsSaved: false,
            TransactionGroup: null,
        });

        const validation = await successorTerm.ValidateAsync();
        expect(validation.Success).toBe(false);
        expect(validation.Errors.some((e) => e.Message.includes('overlaps existing term row'))).toBe(true);
    });

    it('rejects inserting a successor term when the queued prior close still overlaps (EffectiveTo > new EffectiveFrom)', async () => {
        const priorStart = new Date('2026-01-01T00:00:00.000Z');
        const rolloverAt = new Date('2027-06-15T12:00:00.000Z');
        const laterClose = new Date('2027-06-16T12:00:00.000Z');

        const dbOpenPrior = makeExtendedTerm({
            ID: PRIOR_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: priorStart,
            EffectiveTo: null,
            IsSaved: true,
        });
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [dbOpenPrior],
            UserViewRunID: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        });

        const tg = new InMemoryTransactionGroup();
        const queuedPriorClose = makeExtendedTerm({
            ID: PRIOR_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: priorStart,
            EffectiveTo: laterClose,
            IsSaved: true,
            TransactionGroup: tg,
        });
        tg.QueueItem(queuedPriorClose, 'Update');

        const successorTerm = makeExtendedTerm({
            ID: NEW_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: rolloverAt,
            EffectiveTo: null,
            IsSaved: false,
            TransactionGroup: tg,
        });

        const validation = await successorTerm.ValidateAsync();
        expect(validation.Success).toBe(false);
        expect(validation.Errors.some((e) => e.Message.includes('overlaps existing term row'))).toBe(true);
    });

    it('rejects two overlapping newly-created terms queued in the same TransactionGroup', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [],
            UserViewRunID: '',
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        });

        const tg = new InMemoryTransactionGroup();
        const firstNew = makeExtendedTerm({
            ID: PRIOR_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: new Date('2027-06-15T12:00:00.000Z'),
            EffectiveTo: null,
            IsSaved: false,
            TransactionGroup: tg,
        });
        tg.QueueItem(firstNew, 'Create');

        const secondNew = makeExtendedTerm({
            ID: NEW_TERM_ID,
            AgreementID: AGREEMENT_ID,
            EffectiveFrom: new Date('2027-06-20T12:00:00.000Z'),
            EffectiveTo: null,
            IsSaved: false,
            TransactionGroup: tg,
        });

        const validation = await secondNew.ValidateAsync();
        expect(validation.Success).toBe(false);
        expect(validation.Errors.some((e) => e.Message.includes('overlaps another pending term in this transaction'))).toBe(true);
    });
});
