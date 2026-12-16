/**
 * @fileoverview Core Action `Pages: Create Page From Brief`.
 * @module @memberjunction/server/pages
 */
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import type { MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    type BlockRegistry,
    IsPageJsonObject,
    IsValidPageSlug,
    MAX_PAGE_SLUG_LENGTH,
    NormalizePageSlug,
    SanitizePageSpec,
    ValidatePageSpec,
    type IPageConfiguration,
    type IPageSpec,
    type PageJsonValue,
} from '@memberjunction/public-pages-core';
import { PagesDataAccess, type PagesDataProvider } from '../pagesData.js';
import { BasePagesAction, RunCompensatedWrites } from './BasePagesAction.js';
import { BuildPageSpecFromBrief } from './pageBrief.js';

/** Allowed `PageKind` values (typed from the generated entity union). */
export const PAGE_KINDS: readonly MJPageEntity['PageKind'][] = ['Landing', 'Conversion', 'Content', 'Event', 'Microsite', 'Custom'];
/** Allowed `PageGoal` values (typed from the generated entity union). */
export const PAGE_GOALS: readonly MJPageEntity['PageGoal'][] = ['CTA Click', 'Form Submit', 'Checkout Complete', 'Custom'];
/** Allowed `RobotsPolicy` values (typed from the generated entity union). */
export const PAGE_ROBOTS_POLICIES: readonly MJPageEntity['RobotsPolicy'][] = ['Index, Follow', 'Index, Nofollow', 'Noindex, Follow', 'Noindex, Nofollow'];

/** Longest generation brief kept on the version's `Configuration` (a summary, not an archive). */
const MAX_GENERATION_BRIEF_LENGTH = 4000; // ResourceGuard: keeps the version Configuration JSON compact

/** Validated inputs for a new page. */
interface CreatePageInputs {
    Name: string;
    Slug: string;
    Title: string;
    MetaDescription: string | null;
    PageKind: MJPageEntity['PageKind'];
    PageGoal: MJPageEntity['PageGoal'];
    RobotsPolicy: MJPageEntity['RobotsPolicy'];
    BrandID: string | null;
    BrandKitID: string | null;
    PageDomainID: string | null;
    ParentPageID: string | null;
    Configuration: IPageConfiguration | null;
    Spec: IPageSpec;
    GenerationBrief: string | null;
}

/**
 * Creates an `MJ: Pages` record (Draft) with a first Draft `MJ: Page Versions` row
 * (`VersionNumber = 1`) from explicit `Blocks` or a text/structured `Brief`. The spec is validated
 * (`ValidatePageSpec`) and stored sanitized; the slug is normalized and must be unique on its domain.
 *
 * Outputs: `PageID`, `PageVersionID`, `Slug`, `SpecJSON`.
 */
@RegisterClass(BaseAction, 'Pages: Create Page From Brief')
export class CreatePageFromBriefAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const baseInputs = this.readBaseInputs(params);
            if ('Result' in baseInputs) {
                return baseInputs.Result;
            }
            const provider = await this.ResolveProvider(params);
            const data = new PagesDataAccess(provider, params.ContextUser);
            const registry = await data.BuildHydratedBlockRegistry();
            const spec = this.readSpec(params, registry);
            if ('Result' in spec) {
                return spec.Result;
            }
            const inputs: CreatePageInputs = { ...baseInputs, Spec: spec.Spec, GenerationBrief: spec.Brief };
            if (await data.FindPageBySlug(inputs.Slug, inputs.PageDomainID)) {
                return this.Fail('SLUG_CONFLICT', `A page with slug '${inputs.Slug}' already exists on this domain.`);
            }
            const created = await this.createRecords(provider, params.ContextUser, inputs);
            this.AddOutput(params, 'PageID', created.Page.ID);
            this.AddOutput(params, 'PageVersionID', created.Version.ID);
            this.AddOutput(params, 'Slug', inputs.Slug);
            this.AddOutput(params, 'SpecJSON', created.Version.SpecJSON);
            return this.Succeed(`Created draft page '${inputs.Name}' (/${inputs.Slug}).`);
        } catch (error) {
            return this.HandleError('Pages: Create Page From Brief', error instanceof Error ? error : String(error));
        }
    }

    private readBaseInputs(params: RunActionParams): Omit<CreatePageInputs, 'Spec' | 'GenerationBrief'> | { Result: ActionResultSimple } {
        const name = this.GetStringParam(params, 'Name');
        if (!name) return { Result: this.MissingParameter('Name') };
        const slug = this.GetStringParam(params, 'Slug') ? this.GetStringParam(params, 'Slug')!.toLowerCase() : NormalizePageSlug(name);
        if (!slug || !IsValidPageSlug(slug)) {
            return { Result: this.InvalidParameter(`Slug '${slug ?? ''}' must be lower-case words joined by single hyphens (at most ${MAX_PAGE_SLUG_LENGTH} characters).`) };
        }
        const kind = this.GetChoiceParam(params, 'PageKind', PAGE_KINDS, 'Landing');
        const goal = this.GetChoiceParam(params, 'PageGoal', PAGE_GOALS, 'CTA Click');
        const robots = this.GetChoiceParam(params, 'RobotsPolicy', PAGE_ROBOTS_POLICIES, 'Index, Follow');
        const choiceError = this.ParamError(kind) ?? this.ParamError(goal) ?? this.ParamError(robots);
        if (choiceError) return { Result: this.InvalidParameter(choiceError) };
        const configuration = this.GetJsonParam(params, 'Configuration');
        if (configuration.Provided && (!configuration.Ok || !IsPageJsonObject(configuration.Value))) {
            return { Result: this.InvalidParameter("Parameter 'Configuration' must be a JSON object.") };
        }
        return {
            Name: name,
            Slug: slug,
            Title: this.GetStringParam(params, 'Title') ?? name,
            MetaDescription: this.GetStringParam(params, 'MetaDescription') ?? null,
            PageKind: 'Value' in kind ? kind.Value : 'Landing',
            PageGoal: 'Value' in goal ? goal.Value : 'CTA Click',
            RobotsPolicy: 'Value' in robots ? robots.Value : 'Index, Follow',
            BrandID: this.GetStringParam(params, 'BrandID') ?? null,
            BrandKitID: this.GetStringParam(params, 'BrandKitID') ?? null,
            PageDomainID: this.GetStringParam(params, 'PageDomainID') ?? null,
            ParentPageID: this.GetStringParam(params, 'ParentPageID') ?? null,
            Configuration: configuration.Provided && configuration.Ok && IsPageJsonObject(configuration.Value) ? (configuration.Value as IPageConfiguration) : null,
        };
    }

    /** Builds the spec from `Blocks` (+ `VariantOverrides`, `Layout`) or `Brief`, then validates and sanitizes it. */
    private readSpec(params: RunActionParams, registry: BlockRegistry): { Spec: IPageSpec; Brief: string | null } | { Result: ActionResultSimple } {
        const blocks = this.GetJsonParam(params, 'Blocks');
        const brief = this.GetJsonParam(params, 'Brief');
        const overrides = this.GetJsonParam(params, 'VariantOverrides');
        const jsonError = this.ParamError(blocks) ?? this.ParamError(brief) ?? this.ParamError(overrides);
        if (jsonError) return { Result: this.InvalidParameter(jsonError) };
        const layout = this.GetStringParam(params, 'Layout') ?? null;
        let candidate: PageJsonValue;
        if (blocks.Provided && blocks.Ok) {
            candidate = { SchemaVersion: 1, Blocks: blocks.Value, ...(layout ? { Layout: layout } : {}) };
        } else if (brief.Provided && brief.Ok) {
            candidate = JSON.parse(JSON.stringify(BuildPageSpecFromBrief(brief.Value, layout)));
        } else {
            return { Result: this.MissingParameter('Blocks or Brief') };
        }
        if (IsPageJsonObject(candidate) && overrides.Provided && overrides.Ok) {
            candidate['VariantOverrides'] = overrides.Value;
        }
        const validation = ValidatePageSpec(candidate, { Registry: registry });
        if (!validation.Valid || !validation.Spec) {
            return { Result: this.SpecValidationFailed(params, validation.Errors) };
        }
        const briefText = brief.Provided && brief.Ok ? (typeof brief.Value === 'string' ? brief.Value : JSON.stringify(brief.Value)) : null;
        return { Spec: SanitizePageSpec(validation.Spec, { Registry: registry }), Brief: briefText };
    }

    /**
     * Creates the page and its first Draft version atomically: in an entity transaction when the
     * provider supports one, otherwise the page is deleted again if the version save fails.
     */
    private async createRecords(provider: PagesDataProvider, user: UserInfo, inputs: CreatePageInputs): Promise<{ Page: MJPageEntity; Version: MJPageVersionEntity }> {
        const page = await provider.GetEntityObject<MJPageEntity>('MJ: Pages', user);
        const version = await provider.GetEntityObject<MJPageVersionEntity>('MJ: Page Versions', user);
        await RunCompensatedWrites(provider, async (log) => {
            this.fillPage(page, inputs);
            await log.CreateTracked(page, 'MJ: Pages');
            this.fillVersion(version, page.ID, inputs);
            await log.CreateTracked(version, 'MJ: Page Versions');
        });
        return { Page: page, Version: version };
    }

    private fillPage(page: MJPageEntity, inputs: CreatePageInputs): void {
        page.NewRecord();
        page.Name = inputs.Name;
        page.Slug = inputs.Slug;
        page.PageKind = inputs.PageKind;
        page.PageGoal = inputs.PageGoal;
        page.RobotsPolicy = inputs.RobotsPolicy;
        page.Status = 'Draft';
        page.BrandID = inputs.BrandID;
        page.BrandKitID = inputs.BrandKitID;
        page.PageDomainID = inputs.PageDomainID;
        page.ParentPageID = inputs.ParentPageID;
        page.Configuration = inputs.Configuration ? JSON.stringify(inputs.Configuration) : null;
    }

    private fillVersion(version: MJPageVersionEntity, pageID: string, inputs: CreatePageInputs): void {
        version.NewRecord();
        version.PageID = pageID;
        version.VersionNumber = 1;
        version.Status = 'Draft';
        version.Title = inputs.Title;
        version.MetaDescription = inputs.MetaDescription;
        version.SpecJSON = JSON.stringify(inputs.Spec);
        version.Configuration = inputs.GenerationBrief ? JSON.stringify({ GenerationBrief: inputs.GenerationBrief.slice(0, MAX_GENERATION_BRIEF_LENGTH) }) : null;
    }
}
