/**
 * @fileoverview Core Action `Pages: Clone Page As Split Variant`.
 * @module @memberjunction/server/pages
 */
import { PageEmbeds } from '../../artifactHosting/PageEmbeds.js';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import type { MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ClonePageJson,
    IsPageJsonArray,
    IsPageJsonObject,
    IsValidVariantKey,
    MAX_VARIANT_KEY_LENGTH,
    ParsePageJson,
    SanitizePageSpec,
    ValidatePageSpec,
    type IPageBlock,
    type IPageSpec,
    type IPageVariantOverride,
    type PageJsonObject,
} from '@memberjunction/public-pages-core';
import { PagesDataAccess, type PagesDataProvider } from '../pagesData.js';
import { BasePagesAction, RunCompensatedWrites, type CompensatingWriteLog } from './BasePagesAction.js';
import { ReadPendingSplitTestID, WithPendingSplitTestID } from './pendingSplitTest.js';

/** What a clone does to the draft's staged split test (`Configuration.Custom.PendingSplitTestID`). */
type PendingSplitTestChange = { Mode: 'keep' } | { Mode: 'stage'; SplitTestID: string } | { Mode: 'clear' };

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
 * another variant (`CloneFromVariantKey`).
 *
 * `SplitTestID` (optional): on a page that is not live yet it is linked onto the page directly; on
 * a live page (`Published` / has a current published version) it is staged on the draft as
 * `Configuration.Custom.PendingSplitTestID` and only promoted to `Page.SplitTestID` by
 * `Pages: Publish Page`, so the live version never starts assigning arms it does not render.
 * Explicitly passing the page's CURRENT `SplitTestID` clears any previously staged value (so
 * A → B → A before publication keeps A); omitting `SplitTestID` leaves the staged value untouched.
 * When both `PageID` and `PageVersionID` are given, the version must belong to the page.
 * Writes are atomic (entity transaction, or compensated when the provider has none).
 *
 * Outputs: `PageVersionID`, `VariantKey`, `VersionNumber`, `SpecJSON`, `CreatedNewDraft`,
 * `PendingSplitTestID` (staged on the draft, or null).
 */
@RegisterClass(BaseAction, 'Pages: Clone Page As Split Variant')
export class ClonePageAsSplitVariantAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const variantKey = this.GetStringParam(params, 'VariantKey');
            if (!variantKey) return this.MissingParameter('VariantKey');
            if (!IsValidVariantKey(variantKey)) return this.InvalidParameter(`VariantKey must start with a letter or digit and use letters, digits, _ or - (max ${MAX_VARIANT_KEY_LENGTH}).`);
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
            if (pageIDParam && !UUIDsEqual(version.PageID, pageIDParam)) {
                return { Result: this.InvalidParameter(`PageVersionID '${versionID}' does not belong to PageID '${pageIDParam}'.`) };
            }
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
        draft.PinnedBrandKitVersionID = source.PinnedBrandKitVersionID;
        // A split test staged on the source was already consumed when it was published.
        draft.Configuration = ReadPendingSplitTestID(source) ? WithPendingSplitTestID(source.ConfigurationObject, null) : source.Configuration;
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
        const registry = await new PagesDataAccess(provider, params.ContextUser).BuildHydratedBlockRegistry(undefined, { IncludeDeprecated: true });
        const base = ValidatePageSpec(parsed.Ok ? parsed.Value : null, { Registry: registry });
        if (!base.Spec) return this.SpecValidationFailed(params, base.Errors);
        const spec: IPageSpec = { ...base.Spec, VariantOverrides: { ...(base.Spec.VariantOverrides ?? {}) } };
        const seed = cloneFrom ? spec.VariantOverrides?.[cloneFrom] : undefined;
        if (cloneFrom && !seed) return this.Fail('NOT_FOUND', `Variant '${cloneFrom}' does not exist on this version.`);
        spec.VariantOverrides![variantKey] = { ...(seed ? (ClonePageJson(JSON.parse(JSON.stringify(seed))) as IPageVariantOverride) : {}), ...override };
        const validation = ValidatePageSpec(spec, { Registry: registry });
        if (!validation.Valid || !validation.Spec) return this.SpecValidationFailed(params, validation.Errors);
        const sanitized = SanitizePageSpec(validation.Spec, { Registry: registry });
        // A replacement occurrence has its own evidence key. Reject ambiguous IDs before saving the draft.
        PageEmbeds(sanitized);
        const pending = await this.persist(provider, params, target, JSON.stringify(sanitized));
        this.AddOutput(params, 'PageVersionID', target.Version.ID);
        this.AddOutput(params, 'VariantKey', variantKey);
        this.AddOutput(params, 'VersionNumber', target.Version.VersionNumber);
        this.AddOutput(params, 'SpecJSON', target.Version.SpecJSON);
        this.AddOutput(params, 'CreatedNewDraft', target.CreatedNewDraft);
        this.AddOutput(params, 'PendingSplitTestID', pending);
        return this.Succeed(`Variant '${variantKey}' saved on draft version ${target.Version.VersionNumber}.`);
    }

    /**
     * Saves the draft (created or updated) and links the split test, atomically. Returns the split
     * test staged on the draft (live pages), or null when none was staged.
     */
    private async persist(provider: PagesDataProvider, params: RunActionParams, target: DraftTarget, specJSON: string): Promise<string | null> {
        // undefined = parameter omitted (leave any staged split test alone); a value = explicit choice.
        const splitTestID = this.GetStringParam(params, 'SplitTestID');
        const linkChanges = splitTestID !== undefined && !UUIDsEqual(target.Page.SplitTestID, splitTestID);
        const stageOnDraft = linkChanges && IsPageLive(target.Page);
        const pending = PendingChangeFor(splitTestID, stageOnDraft);
        await RunCompensatedWrites(provider, async (log) => {
            await this.saveDraft(log, target, specJSON, pending);
            if (linkChanges && !stageOnDraft && splitTestID !== undefined) {
                await log.SaveTracked(target.Page, 'MJ: Pages', ['SplitTestID'], () => {
                    target.Page.SplitTestID = splitTestID;
                });
            }
        });
        return ReadPendingSplitTestID(target.Version);
    }

    private async saveDraft(log: CompensatingWriteLog, target: DraftTarget, specJSON: string, pending: PendingSplitTestChange): Promise<void> {
        const apply = (): void => {
            target.Version.SpecJSON = specJSON;
            if (pending.Mode === 'stage') {
                target.Version.Configuration = WithPendingSplitTestID(target.Version.ConfigurationObject, pending.SplitTestID);
            } else if (pending.Mode === 'clear' && ReadPendingSplitTestID(target.Version) !== null) {
                target.Version.Configuration = WithPendingSplitTestID(target.Version.ConfigurationObject, null);
            }
        };
        if (target.CreatedNewDraft) {
            apply();
            await log.CreateTracked(target.Version, 'MJ: Page Versions');
            return;
        }
        await log.SaveTracked(target.Version, 'MJ: Page Versions', ['SpecJSON', 'Configuration'], apply);
    }
}

/**
 * Maps the `SplitTestID` parameter to the draft's staged-split-test change: omitted → keep; a new
 * test on a live page → stage it; any other explicit choice (the page's current test — an explicit
 * revert — or a test linked directly onto a not-yet-live page) → clear a previously staged value so
 * publication can never promote a superseded choice.
 */
function PendingChangeFor(splitTestID: string | undefined, stageOnDraft: boolean): PendingSplitTestChange {
    if (splitTestID === undefined) return { Mode: 'keep' };
    return stageOnDraft ? { Mode: 'stage', SplitTestID: splitTestID } : { Mode: 'clear' };
}

/** True when the page currently serves a published version to visitors. */
export function IsPageLive(page: Pick<MJPageEntity, 'Status' | 'CurrentPublishedVersionID'>): boolean {
    return page.Status === 'Published' || Boolean(page.CurrentPublishedVersionID);
}
