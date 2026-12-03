import { BaseEngine, BaseEnginePropertyConfig, IMetadataProvider, UserInfo } from "@memberjunction/core";
import { MJTemplateCategoryEntity, MJTemplateContentEntity, MJTemplateContentTypeEntity, MJTemplateEntityExtended, MJTemplateParamEntity } from "@memberjunction/core-entities";
import { UUIDsEqual } from "@memberjunction/global";

/**
 * TemplateEngine is used for accessing template metadata/caching it, and rendering templates
 */
export class TemplateEngineBase extends BaseEngine<TemplateEngineBase> {
    /**
     * Returns the global instance of the class. This is a singleton class, so there is only one instance of it in the application. Do not directly create new instances of it, always use this method to get the instance.
     */
    public static get Instance(): TemplateEngineBase {
       return super.getInstance<TemplateEngineBase>();
    }


    private _Metadata: {
        TemplateContentTypes: MJTemplateContentTypeEntity[],
        TemplateCategories: MJTemplateCategoryEntity[],
        Templates: MJTemplateEntityExtended[],
        TemplateContents: MJTemplateContentEntity[],
        TemplateParams: MJTemplateParamEntity[]
    } = {
        TemplateContentTypes: [],
        TemplateCategories: [],
        Templates: [],
        TemplateContents: [],
        TemplateParams: []
    };

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider) {
        const c: Partial<BaseEnginePropertyConfig>[] = [
            {
                Type: 'dataset',
                DatasetName: 'Template_Metadata',
                DatasetResultHandling: "single_property",
                PropertyName: "_Metadata",
                Entities: [
                    'MJ: Template Content Types',
                    'MJ: Template Categories',
                    'MJ: Templates',
                    'MJ: Template Contents',
                    'MJ: Template Params'
                ]
            }
        ]
        await this.Load(c, provider, forceRefresh, contextUser);
    }

    protected async AdditionalLoading(contextUser?: UserInfo): Promise<void> {
        // post-process the template content and params to associate them with a template
        this.Templates.forEach((t) => {
            t.Content = this.TemplateContents.filter((tc) => UUIDsEqual(tc.TemplateID, t.ID));
            t.Params = this.TemplateParams.filter((tp) => UUIDsEqual(tp.TemplateID, t.ID));
        });
    }

    // The getters below return an empty array for a role that cannot read the template entities:
    // `_Metadata` is one `single_property` dataset, and `AdditionalLoading` reads these getters
    // during `BaseEngine.Load`, where a throw would stop boot. Callers that must tell "no templates"
    // from "not readable" check `IsPermissionConstrained` first.
    public get Templates(): MJTemplateEntityExtended[] {
        return this._Metadata?.Templates ?? [];
    }

    public get TemplateContentTypes(): MJTemplateContentTypeEntity[] {
        return this._Metadata?.TemplateContentTypes ?? [];
    }
    public get TemplateCategories(): MJTemplateCategoryEntity[] {
        return this._Metadata?.TemplateCategories ?? [];
    }
    public get TemplateContents(): MJTemplateContentEntity[] {
        return this._Metadata?.TemplateContents ?? [];
    }
    public get TemplateParams(): MJTemplateParamEntity[] {
        return this._Metadata?.TemplateParams ?? [];
    }

    /**
     * Convenience method to find a template by name, case-insensitive
     * @param templateName 
     * @returns 
     */
    public FindTemplate(templateName: string): MJTemplateEntityExtended {
        return this.Templates.find((t) => t.Name.trim().toLowerCase() === templateName.trim().toLowerCase())
    }
}
