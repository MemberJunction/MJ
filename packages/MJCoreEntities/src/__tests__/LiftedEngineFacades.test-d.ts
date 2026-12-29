/**
 * Type-level regression tests for `@memberjunction/core-entities` engine facades
 * (`SpreadsheetEngine`, `XlsxOpenXmlAdapter`, `SlideDeckEngine`, `SlideDeckPptxEngine`).
 *
 * Ensures that lifting the pure L0 engines into `@memberjunction/artifacts-core` does NOT widen
 * MemberJunction's public method signatures from `UserInfo` / `IMetadataProvider` to the loose
 * L0 structural types (`{ ID: string; Name?: string | null }` / `object`).
 */
import { describe, it, expectTypeOf } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { DocumentBlockExecutionResult, DocumentBlockSpec } from '../custom/DocumentLiveBlockEngine';
import {
    SpreadsheetEngine,
    XlsxOpenXmlAdapter,
    type SpreadsheetImportRangeRequest,
    type WorkbookSpec,
} from '../custom/SpreadsheetEngine';
import {
    SlideDeckEngine,
    VerifyAndProjectFrozenBlockForExport,
    type SlideDeckSpec,
    type SlideRegionSpec,
    type SlideSpec,
} from '../custom/SlideDeckEngine';
import { ExportDeckToPptxBytesInternal } from '../custom/SlideDeckPptxEngine';

describe('SpreadsheetEngine and XlsxOpenXmlAdapter preserve UserInfo / IMetadataProvider typing', () => {
    it('rejects loose L0 user objects and options objects mistakenly passed as provider', () => {
        const check = (
            wb: WorkbookSpec,
            user: UserInfo,
            provider: IMetadataProvider,
            execResult: DocumentBlockExecutionResult,
            bytes: Uint8Array,
        ): void => {
            // Valid MJ calls compile cleanly
            void SpreadsheetEngine.Instance.EvaluateMjCustomFunctions(wb, user, provider, {
                BypassCache: true,
                ImportRangeResolver: async (req) => {
                    expectTypeOf(req).toEqualTypeOf<SpreadsheetImportRangeRequest>();
                    expectTypeOf(req.ContextUser).toEqualTypeOf<UserInfo>();
                    expectTypeOf(req.Provider).toEqualTypeOf<IMetadataProvider>();
                    void req.Provider.EntityByName('MJ: Artifacts');
                    return execResult;
                },
            });
            void SpreadsheetEngine.Instance.EvaluateAiFormulas(wb, user, provider);
            void SpreadsheetEngine.Instance.RefreshLiveTables(wb, user, provider);
            void SpreadsheetEngine.Instance.FreezeLiveTable(wb, 'Sheet1', 'tbl-1', execResult, user, true);
            void SpreadsheetEngine.Instance.FreezeLiveTable(
                wb,
                'Sheet1',
                'tbl-1',
                execResult,
                { ID: 'user-1', Name: 'Alice' },
                true,
            );
            void SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, {
                ContextUser: user,
                Provider: provider,
            });
            void SpreadsheetEngine.Instance.PatchXlsxBytes(bytes, wb, {
                ContextUser: user,
                Provider: provider,
            });
            void XlsxOpenXmlAdapter.Instance.ExportXlsx(wb, true, {
                ContextUser: user,
                Provider: provider,
            });
            void XlsxOpenXmlAdapter.Instance.PatchXlsxBytes(bytes, wb, {
                ContextUser: user,
                Provider: provider,
            });

            // F-1 failure mode: loose `{ ID }` user and options object in provider slot MUST fail typecheck
            // @ts-expect-error contextUser must be UserInfo, not a loose { ID } object; options object is not an IMetadataProvider
            void SpreadsheetEngine.Instance.EvaluateMjCustomFunctions(wb, { ID: 'u-1' }, { BypassCache: true });

            // @ts-expect-error options object cannot be passed in the IMetadataProvider slot
            void SpreadsheetEngine.Instance.EvaluateMjCustomFunctions(wb, user, { BypassCache: true });

            // @ts-expect-error contextUser must be UserInfo
            void SpreadsheetEngine.Instance.EvaluateAiFormulas(wb, { ID: 'u-1' }, provider);

            // @ts-expect-error provider must be IMetadataProvider
            void SpreadsheetEngine.Instance.EvaluateAiFormulas(wb, user, { ForceRefresh: true });

            // @ts-expect-error contextUser must be UserInfo
            void SpreadsheetEngine.Instance.RefreshLiveTables(wb, { ID: 'u-1' }, provider);

            // @ts-expect-error provider must be IMetadataProvider
            void SpreadsheetEngine.Instance.RefreshLiveTables(wb, user, { ForceRefreshFrozen: true });

            // @ts-expect-error freezingUser requires Name (Pick<UserInfo, 'ID' | 'Name'>)
            void SpreadsheetEngine.Instance.FreezeLiveTable(wb, 'Sheet1', 'tbl-1', execResult, { ID: 'u-1' }, true);

            void SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void SpreadsheetEngine.Instance.PatchXlsxBytes(bytes, wb, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void XlsxOpenXmlAdapter.Instance.ExportXlsx(wb, true, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void XlsxOpenXmlAdapter.Instance.PatchXlsxBytes(bytes, wb, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });
        };

        expectTypeOf(check).toBeFunction();
    });
});

describe('SlideDeckEngine and SlideDeckPptxEngine preserve UserInfo / IMetadataProvider typing', () => {
    it('rejects loose L0 user and provider objects on slide deck methods and export helpers', () => {
        const check = (
            deck: SlideDeckSpec,
            slide: SlideSpec,
            region: SlideRegionSpec,
            block: DocumentBlockSpec,
            results: ReadonlyMap<string, DocumentBlockExecutionResult>,
            user: UserInfo,
            provider: IMetadataProvider,
        ): void => {
            // Valid MJ calls compile cleanly
            void SlideDeckEngine.Instance.ExecuteDeckLiveBlocks(deck, provider, user);
            void SlideDeckEngine.Instance.RenderPrintHtml(deck, {
                ContextUser: user,
                Provider: provider,
            });
            void SlideDeckEngine.Instance.BuildStandaloneHtmlDeck(deck, {
                ContextUser: user,
                Provider: provider,
            });
            void SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(deck, results, user, {
                ViewerUser: user,
                Provider: provider,
            });
            void SlideDeckEngine.Instance.ExportDeckToPptxBytes(deck, {
                ContextUser: user,
                Provider: provider,
            });
            void VerifyAndProjectFrozenBlockForExport(slide, region, block, {
                ContextUser: user,
                Provider: provider,
            });
            void ExportDeckToPptxBytesInternal(deck, {
                ContextUser: user,
                Provider: provider,
            });

            // @ts-expect-error provider must be IMetadataProvider and user must be UserInfo
            void SlideDeckEngine.Instance.ExecuteDeckLiveBlocks(deck, { notAProvider: true }, { ID: 'u-1' });

            // @ts-expect-error user must be UserInfo
            void SlideDeckEngine.Instance.ExecuteDeckLiveBlocks(deck, provider, { ID: 'u-1' });

            void SlideDeckEngine.Instance.RenderPrintHtml(deck, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void SlideDeckEngine.Instance.BuildStandaloneHtmlDeck(deck, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(
                deck,
                results,
                // @ts-expect-error user requires Name (Pick<UserInfo, 'ID' | 'Name'>)
                { ID: 'u-1' },
            );

            void SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(deck, results, user, {
                // @ts-expect-error ViewerUser must be UserInfo
                ViewerUser: { ID: 'u-1' },
            });

            void SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(deck, results, user, {
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void SlideDeckEngine.Instance.ExportDeckToPptxBytes(deck, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void VerifyAndProjectFrozenBlockForExport(slide, region, block, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });

            void ExportDeckToPptxBytesInternal(deck, {
                // @ts-expect-error ContextUser must be UserInfo
                ContextUser: { ID: 'u-1' },
                // @ts-expect-error Provider must be IMetadataProvider
                Provider: { notAProvider: true },
            });
        };

        expectTypeOf(check).toBeFunction();
    });
});
