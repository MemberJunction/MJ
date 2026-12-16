/**
 * @fileoverview Core Action `Pages: Clone Page As Split Variant`.
 * @module @memberjunction/server/pages
 */
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { RunInEntityTransaction, type UserInfo } from '@memberjunction/core';
import type { MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ClonePageJson,
    IsPageJsonArray,
    IsPageJsonObject,
    ParsePageJson,
    SanitizePageSpec,
    ValidatePageSpec,
    type IPageBlock,
    type IPageSpec,
    type IPageVariantOverride,
    type PageJsonObject,
} from '@memberjunction/public-pages-core';
import { PagesDataAccess, type PagesDataProvider } from '../pagesData.js';
import { BasePagesAction, SaveOrThrow } from './BasePagesAction.js';

const VARIANT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

/** The Draft version the variant is written to. */
interface DraftTarget {
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
    CreatedNewDraft: boolean;
}

/**
 * Adds (or replaces) a split-test variant override on a Draft `MJ: Page Versions` row. When the
 * page has no Draft, a new Draft is cloned from the current published version (`VersionNumber =
 * max + 1`). The override may patch block props, hide blocks, replace the layout, or start from
 * another variant (`CloneFromVariantKey`). Optionally links `SplitTestID` onto the page.
 *
 * Outputs: `PageVersionID`, `VariantKey`, `VersionNumber`, `SpecJSON`, `CreatedNewDraft`.
 */
@RegisterClass(BaseAction, 'Pages: Clone Page As Split Variant')
export class ClonePageAsSplitVariantAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const variantKey = this.GetStringParam(params, 'VariantKey');
            if (!variantKey) return this.MissingParameter('VariantKey');
            if (!VARIANT_KEY_PATTERN.test(variantKey)) return this.InvalidParameter('VariantKey must use letters, digits, _ or - (max 100).');
            const override = this.readOverride(params);
            if ('Result' in override) return override.Result;
            const provider = await this.ResolveProvider(params);
            const target = await this.resolveDraft(params, provider);
            if ('Result' in target) return target.Result;
            return await this.applyVariant(params, provider, target, variantKey, override.Override, this.GetStringParam(params, 'CloneFromVariantKey') ?? null);
        } catch (error) {
            return this.HandleError('Pages: Clone Page As Split Variant', error instanceof Error ? error : String(error));
        }
    }

    private readOverride(params: RunActionParams): { Override: IPageVariantOverride } | { Result: ActionResultSimple } {
        const override: IPageVariantOverride = {};
        const title = this.GetStringParam(params, 'VariantTitle');
        const description = this.GetStringParam(params, 'VariantMetaDescription');
        if (title) override.Title = title;
        if (description) override.MetaDescription = description;
        const props = this.GetJsonParam(params, 'BlockPropOverrides');
        if (props.Provided) {
            if (!props.Ok || !IsPageJsonObject(props.Value)) return { Result: this.InvalidParameter("'BlockPropOverrides' must map block IDs to prop objects.") };
            override.BlockPropOverrides = Object.fromEntries(Object.entries(props.Value).filter((entry): entry is [string, PageJsonObject] => IsPageJsonObject(entry[1])));
        }
        const hidden = this.readHiddenIDs(params);
        if (hidden === null) return { Result: this.InvalidParameter("'HiddenBlockIDs' must be a JSON array or comma-separated list of block IDs.") };
        if (hidden.length > 0) override.HiddenBlockIDs = hidden;
        const replace = this.GetJsonParam(params, 'ReplaceBlocks');
        if (replace.Provided) {
            if (!replace.Ok || !IsPageJsonArray(replace.Value)) return { Result: this.InvalidParameter("'ReplaceBlocks' must be a JSON array of blocks.") };
            override.ReplaceBlocks = replace.Value.filter(IsPageJsonObject).map((b) => b as IPageBlock & PageJsonObject);
        }
        return { Override: override };
    }

    private readHiddenIDs(params: RunActionParams): string[] | null {
        const raw = this.GetRawParam(params, 'HiddenBlockIDs');
        if (raw === undefined || raw === null || raw === '') return [];
        if (typeof raw === 'string' && !raw.trim().startsWith('[')) {
            return raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
        }
        const parsed = this.GetJsonParam(params, 'HiddenBlockIDs');
        if (!parsed.Provided || !parsed.Ok || !IsPageJsonArray(parsed.Value)) return null;
        return parsed.Value.filter((v): v is string => typeof v === 'string');
    }

    /** Finds the Draft to edit: the named version, else the newest Draft, else a new Draft cloned from the published version. */
    private async resolveDraft(params: RunActionParams, provider: PagesDataProvider): Promise<DraftTarget | { Result: ActionResultSimple }> {
        const data = new PagesDataAccess(provider, params.ContextUser);
        const versionID = this.GetStringParam(params, 'PageVersionID');
        const pageIDParam = this.GetStringParam(params, 'PageID');
        if (versionID) {
            const version = await data.LoadVersion(versionID);
            if (!version) return { Result: this.Fail('NOT_FOUND', `Page version '${versionID}' was not found.`) };
            if (version.Status !== 'Draft') return { Result: this.Fail('VERSION_NOT_DRAFT', `Page version '${versionID}' is ${version.Status}; only Draft versions can be edited.`) };
            const page = await data.LoadPage(version.PageID);
            return page ? { Page: page, Version: version, CreatedNewDraft: false } : { Result: this.Fail('NOT_FOUND', 'The version’s page was not found.') };
        }
        if (!pageIDParam) return { Result: this.MissingParameter('PageID or PageVersionID') };
        const page = await data.LoadPage(pageIDParam);
        if (!page) return { Result: this.Fail('NOT_FOUND', `Page '${pageIDParam}' was not found.`) };
        const versions = await data.ListVersions(page.ID);
        const draft = versions.find((v) => v.Status === 'Draft');
        if (draft) return { Page: page, Version: draft, CreatedNewDraft: false };
        const source = versions.find((v) => UUIDsEqual(v.ID, page.CurrentPublishedVersionID)) ?? versions[0];
        if (!source) return { Result: this.Fail('NO_SOURCE_VERSION', `Page '${page.ID}' has no version to clone.`) };
        const nextNumber = (versions[0]?.VersionNumber ?? 0) + 1;
        return { Page: page, Version: await this.newDraftFrom(provider, params.ContextUser, source, nextNumber), CreatedNewDraft: true };
    }

    private async newDraftFrom(provider: PagesDataProvider, user: UserInfo, source: MJPageVersionEntity, versionNumber: number): Promise<MJPageVersionEntity> {
        const draft = await provider.GetEntityObject<MJPageVersionEntity>('MJ: Page Versions', user);
        draft.NewRecord();
        draft.PageID = source.PageID;
        draft.VersionNumber = versionNumber;
        draft.Status = 'Draft';
        draft.Title = source.Title;
        draft.MetaDescription = source.MetaDescription;
        draft.OGImageFileID = source.OGImageFileID;
        draft.SpecJSON = source.SpecJSON;
        draft.Configuration = source.Configuration;
        return draft;
    }

    private async applyVariant(
        params: RunActionParams,
        provider: PagesDataProvider,
        target: DraftTarget,
        variantKey: string,
        override: IPageVariantOverride,
        cloneFrom: string | null,
    ): Promise<ActionResultSimple> {
        const parsed = ParsePageJson(target.Version.SpecJSON || '{}');
        const base = ValidatePageSpec(parsed.Ok ? parsed.Value : null);
        if (!base.Spec) return this.SpecValidationFailed(params, base.Errors);
        const spec: IPageSpec = { ...base.Spec, VariantOverrides: { ...(base.Spec.VariantOverrides ?? {}) } };
        const seed = cloneFrom ? spec.VariantOverrides?.[cloneFrom] : undefined;
        if (cloneFrom && !seed) return this.Fail('NOT_FOUND', `Variant '${cloneFrom}' does not exist on this version.`);
        spec.VariantOverrides![variantKey] = { ...(seed ? (ClonePageJson(JSON.parse(JSON.stringify(seed))) as IPageVariantOverride) : {}), ...override };
        const validation = ValidatePageSpec(spec);
        if (!validation.Valid || !validation.Spec) return this.SpecValidationFailed(params, validation.Errors);
        target.Version.SpecJSON = JSON.stringify(SanitizePageSpec(validation.Spec));
        await this.persist(provider, params, target);
        this.AddOutput(params, 'PageVersionID', target.Version.ID);
        this.AddOutput(params, 'VariantKey', variantKey);
        this.AddOutput(params, 'VersionNumber', target.Version.VersionNumber);
        this.AddOutput(params, 'SpecJSON', target.Version.SpecJSON);
        this.AddOutput(params, 'CreatedNewDraft', target.CreatedNewDraft);
        return this.Succeed(`Variant '${variantKey}' saved on draft version ${target.Version.VersionNumber}.`);
    }

    private async persist(provider: PagesDataProvider, params: RunActionParams, target: DraftTarget): Promise<void> {
        const splitTestID = this.GetStringParam(params, 'SplitTestID');
        await RunInEntityTransaction(provider, async () => {
            await SaveOrThrow(target.Version, 'MJ: Page Versions');
            if (splitTestID && !UUIDsEqual(target.Page.SplitTestID, splitTestID)) {
                target.Page.SplitTestID = splitTestID;
                await SaveOrThrow(target.Page, 'MJ: Pages');
            }
        });
    }
}
