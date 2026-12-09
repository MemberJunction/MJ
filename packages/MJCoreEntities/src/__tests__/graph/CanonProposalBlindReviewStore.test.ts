import { describe, expect, it, vi, beforeEach } from 'vitest';
import { WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    BuildBlindReviewHoldoutJSON,
    InsertBlindReviewInTx,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    RedactUnsettledBlindReviewBrief,
    RevealBlindReviewInTx,
    SpliceBlindRecommendationIntoReviewBrief,
} from '../../graph/CanonProposalOverrule';

const PROPOSAL_ID = '11111111-1111-4111-8111-111111111111';
const BLIND_ROW_ID = '22222222-2222-4222-8222-222222222222';
const TEST_USER = { ID: '33333333-3333-4333-8333-333333333333', Name: 'Steward' } as unknown as UserInfo;
const SYSTEM_USER = { ID: '44444444-4444-4444-8444-444444444444', Name: 'System' } as unknown as UserInfo;

function makeSqlProvider(opts: {
    platform: 'sqlserver' | 'postgresql';
    executeSql?: ReturnType<typeof vi.fn>;
    supportsTx?: boolean;
    transactionScopeCacheKey?: string | null;
    transactionDepth?: number;
    isInTransaction?: boolean;
    omitTxState?: boolean;
    hasBlindEntity?: boolean;
}): IMetadataProvider {
    const isPg = opts.platform === 'postgresql';
    const txFields = opts.omitTxState
        ? {}
        : {
              // Matches real DatabaseProviderBase shapes (Findings 931 & 948):
              // TransactionScopeCacheKey is caller-aware on both SQL Server and PostgreSQL.
              ...(opts.transactionScopeCacheKey !== undefined
                  ? { TransactionScopeCacheKey: opts.transactionScopeCacheKey }
                  : opts.transactionDepth === undefined && opts.isInTransaction === undefined
                    ? { TransactionScopeCacheKey: 'tx:mock:1' }
                    : {}),
              ...(opts.transactionDepth !== undefined ? { TransactionDepth: opts.transactionDepth } : { TransactionDepth: 1 }),
              ...(opts.isInTransaction !== undefined ? { IsInTransaction: opts.isInTransaction } : { IsInTransaction: isPg }),
          };
    return {
        PlatformKey: opts.platform,
        SupportsEntityTransactions: opts.supportsTx ?? true,
        ...txFields,
        QuoteIdentifier: (c: string) => (isPg ? `"${c}"` : `[${c}]`),
        QuoteSchemaAndView: (s: string, t: string) => (isPg ? `"${s}"."${t}"` : `[${s}].[${t}]`),
        BuildParameterPlaceholder: (idx: number) => (isPg ? `$${idx + 1}` : `@p${idx}`),
        EntityByName: (name: string) =>
            opts.hasBlindEntity !== false && name === PROPOSAL_BLIND_REVIEW_ENTITY
                ? { ID: 'ent-blind', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentProposalBlindReview' }
                : undefined,
        ExecuteSQL: opts.executeSql ?? vi.fn().mockResolvedValue([]),
    } as unknown as IMetadataProvider;
}

describe('Findings 806, 808 & 868: InsertBlindReviewInTx & RevealBlindReviewInTx SQL branch & fail-closed guards', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    });

    it('InsertBlindReviewInTx & RevealBlindReviewInTx emit dialect-correct parameterized SQL and lock clauses on SQL Server & PostgreSQL', async () => {
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const sqlMock = vi
                .fn()
                .mockResolvedValueOnce([]) // INSERT
                .mockResolvedValueOnce([
                    {
                        ID: BLIND_ROW_ID,
                        AIReviewerDecision: 'Approve',
                        AIReviewerRationale: 'Independent verification',
                        AIReviewerConfidence: 0.87,
                        RecommendationJSON: JSON.stringify({ Decision: 'Approve', Confidence: 0.87 }),
                    },
                ]) // SELECT FOR UPDATE / WITH (UPDLOCK, ROWLOCK)
                .mockResolvedValueOnce([]); // UPDATE RevealedAt

            const provider = makeSqlProvider({ platform, executeSql: sqlMock });

            await InsertBlindReviewInTx({
                ProposalID: PROPOSAL_ID,
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'Independent verification',
                AIReviewerConfidence: 0.87,
                RecommendationJSON: JSON.stringify({ Decision: 'Approve', Confidence: 0.87 }),
                ContextUser: TEST_USER,
                Provider: provider,
            });

            expect(sqlMock).toHaveBeenCalledTimes(1);
            const [insertSql, insertParams] = sqlMock.mock.calls[0];
            expect(String(insertSql)).toContain('INSERT INTO');
            expect(insertParams[0]).toBe(PROPOSAL_ID);
            if (platform === 'postgresql') {
                expect(String(insertSql)).toContain('$1, $2, $3, $4, $5');
            } else {
                expect(String(insertSql)).toContain('@p0, @p1, @p2, @p3, @p4');
            }

            const revealed = await RevealBlindReviewInTx(
                PROPOSAL_ID,
                JSON.stringify({ IsRecommendationHidden: true, Recommendation: null }),
                TEST_USER,
                provider,
                new Date('2026-12-03T12:00:00Z'),
            );
            expect(revealed).not.toBeNull();
            expect(revealed?.AIReviewerDecision).toBe('Approve');
            expect(revealed?.AIReviewerConfidence).toBe(0.87);
            expect(revealed?.ReviewBrief).toContain('"Decision":"Approve"');

            const [selectSql] = sqlMock.mock.calls[1];
            if (platform === 'postgresql') {
                expect(String(selectSql)).toContain('FOR UPDATE');
            } else {
                expect(String(selectSql)).toContain('WITH (UPDLOCK, ROWLOCK)');
            }
            const [updateSql, updateParams] = sqlMock.mock.calls[2];
            expect(String(updateSql)).toContain('UPDATE');
            expect(updateParams[1]).toBe(BLIND_ROW_ID);
        }
    });

    it('fails closed on missing blind row, missing provider, missing ExecuteSQL, inactive transaction, and unparseable ReviewBrief with AIReviewedAt set (Findings 806 & 868)', async () => {
        // 1. Missing blind row
        const emptyProvider = makeSqlProvider({ platform: 'sqlserver', executeSql: vi.fn().mockResolvedValue([]) });
        await expect(
            RevealBlindReviewInTx(PROPOSAL_ID, JSON.stringify({ IsRecommendationHidden: true }), TEST_USER, emptyProvider, new Date()),
        ).rejects.toThrow(/missing from/i);

        // 2. No provider
        await expect(
            InsertBlindReviewInTx({
                ProposalID: PROPOSAL_ID,
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'R',
                AIReviewerConfidence: 0.8,
                RecommendationJSON: '{}',
                ContextUser: TEST_USER,
                Provider: undefined as unknown as IMetadataProvider,
            }),
        ).rejects.toThrow(/metadata provider is required/i);

        // 3. Provider lacking ExecuteSQL (mock fallback removed!)
        const noSqlProvider = {
            SupportsEntityTransactions: true,
            EntityByName: () => ({ ID: 'ent-blind', Name: PROPOSAL_BLIND_REVIEW_ENTITY }),
        } as unknown as IMetadataProvider;
        await expect(
            InsertBlindReviewInTx({
                ProposalID: PROPOSAL_ID,
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'R',
                AIReviewerConfidence: 0.8,
                RecommendationJSON: '{}',
                ContextUser: TEST_USER,
                Provider: noSqlProvider,
            }),
        ).rejects.toThrow(/lacks ExecuteSQL/i);

        // 4. Findings 931 & 948: provider outside active transaction (TransactionScopeCacheKey=null EVEN if
        //    another caller has TransactionDepth=1; TransactionDepth=0/IsInTransaction=false; or omitting all tx state) MUST fail closed!
        const nonCallerTxProvider = makeSqlProvider({
            platform: 'sqlserver',
            transactionScopeCacheKey: null,
            transactionDepth: 1,
            isInTransaction: true,
        });
        await expect(
            RevealBlindReviewInTx(PROPOSAL_ID, JSON.stringify({ IsRecommendationHidden: true }), TEST_USER, nonCallerTxProvider, new Date()),
        ).rejects.toThrow(/active entity transaction/i);

        const noTxProvider = makeSqlProvider({ platform: 'postgresql', transactionDepth: 0, isInTransaction: false });
        await expect(
            RevealBlindReviewInTx(PROPOSAL_ID, JSON.stringify({ IsRecommendationHidden: true }), TEST_USER, noTxProvider, new Date()),
        ).rejects.toThrow(/active entity transaction/i);

        const missingTxStateProvider = makeSqlProvider({ platform: 'sqlserver', omitTxState: true });
        await expect(
            InsertBlindReviewInTx({
                ProposalID: PROPOSAL_ID,
                AIReviewerDecision: 'Approve',
                AIReviewerRationale: 'R',
                AIReviewerConfidence: 0.8,
                RecommendationJSON: '{}',
                ContextUser: TEST_USER,
                Provider: missingTxStateProvider,
            }),
        ).rejects.toThrow(/active transaction/i);

        // Provider exposing only IsInTransaction=true (without TransactionDepth) succeeds
        const pgBoolOnlySql = vi.fn().mockResolvedValue([]);
        const pgBoolOnlyProvider = {
            PlatformKey: 'postgresql',
            SupportsEntityTransactions: true,
            IsInTransaction: true,
            QuoteIdentifier: (c: string) => `"${c}"`,
            QuoteSchemaAndView: (s: string, t: string) => `"${s}"."${t}"`,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            EntityByName: (name: string) =>
                name === PROPOSAL_BLIND_REVIEW_ENTITY
                    ? { ID: 'ent-blind', Name: name, SchemaName: '__mj', BaseTable: 'AIAgentProposalBlindReview' }
                    : undefined,
            ExecuteSQL: pgBoolOnlySql,
        } as unknown as IMetadataProvider;
        await InsertBlindReviewInTx({
            ProposalID: PROPOSAL_ID,
            AIReviewerDecision: 'Approve',
            AIReviewerRationale: 'R',
            AIReviewerConfidence: 0.8,
            RecommendationJSON: '{}',
            ContextUser: TEST_USER,
            Provider: pgBoolOnlyProvider,
        });
        expect(pgBoolOnlySql).toHaveBeenCalledTimes(1);

        // 5. Finding 806: unparseable ReviewBrief while AIReviewedAt is set MUST refuse (never treat as non-blind)
        await expect(
            RevealBlindReviewInTx(PROPOSAL_ID, '{not-valid-json', TEST_USER, emptyProvider, new Date('2026-12-03T12:00:00Z')),
        ).rejects.toThrow(/unparseable JSON while AIReviewedAt is set/i);

        // Unreviewed proposal with null ReviewBrief returns null cleanly
        expect(await RevealBlindReviewInTx(PROPOSAL_ID, null, TEST_USER, emptyProvider, null)).toBeNull();
    });

    it('Finding 773: withholds CaseFor and CaseAgainst server-side until settlement and restores them on reveal', async () => {
        const rawBrief = JSON.stringify({
            WhatIsProposed: { Title: 'Blind concept' },
            CaseFor: ['Withheld pro point 1'],
            CaseAgainst: ['Withheld risk point 1'],
            IsRecommendationHidden: true,
            Recommendation: { Decision: 'Approve', Confidence: 0.92 },
            DisplayedRecommendation: null,
        });

        const redacted = RedactUnsettledBlindReviewBrief(rawBrief);
        expect(redacted).not.toBeNull();
        const parsedRedacted = JSON.parse(redacted!) as Record<string, unknown>;
        expect(parsedRedacted['IsRecommendationHidden']).toBe(true);
        expect('CaseFor' in parsedRedacted).toBe(false);
        expect('CaseAgainst' in parsedRedacted).toBe(false);
        expect(parsedRedacted['Recommendation']).toBeNull();
        expect(parsedRedacted['DisplayedRecommendation']).toBeNull();

        const holdoutJson = BuildBlindReviewHoldoutJSON(
            { Decision: 'Approve', Confidence: 0.92 },
            ['Withheld pro point 1'],
            ['Withheld risk point 1'],
        );
        const spliced = SpliceBlindRecommendationIntoReviewBrief(redacted, holdoutJson);
        const parsedSpliced = JSON.parse(spliced) as Record<string, unknown>;
        expect(parsedSpliced['IsRecommendationHidden']).toBe(true);
        expect(parsedSpliced['DisplayedRecommendation']).toBeNull();
        expect(parsedSpliced['CaseFor']).toEqual(['Withheld pro point 1']);
        expect(parsedSpliced['CaseAgainst']).toEqual(['Withheld risk point 1']);
        expect(parsedSpliced['Recommendation']).toEqual({ Decision: 'Approve', Confidence: 0.92 });
    });
});
