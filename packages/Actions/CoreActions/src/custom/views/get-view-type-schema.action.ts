import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    BUILT_IN_VIEW_TYPE_NAMES,
    NormalizeBuiltInViewTypeName,
    ResolveSmartViewDefaults,
    VIEW_TYPE_CONFIG_SCHEMAS,
    type SmartViewDefaultsResult,
    type ViewTypeConfigSchemaDescriptor,
} from '@memberjunction/viewing-core';
import { BaseUserViewAction } from './base-user-view.action';
import { IsFieldReadDenied } from './user-view-validation';

/**
 * Lightweight read-only CoreAction that describes the exact strongly-typed `ViewTypeConfigJson`
 * schemas for all 13 built-in MemberJunction ViewTypes (`Grid`, `Cards`, `Kanban`, `Chart`,
 * `Pivot`, `Timeline`, `Gantt`, `Calendar`, `Map`, `Cluster`, `TagCloud`, `Graph`, `Hierarchy`).
 *
 * Optionally accepts `ViewTypeName` to narrow to one schema and `EntityName`/`EntityID` to emit
 * FLS-safe recommended smart defaults for that entity.
 */
@RegisterClass(BaseAction, 'Get View Type Schema')
export class GetViewTypeSchemaAction extends BaseUserViewAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const requestedViewType = this.GetStringParam(params, 'ViewTypeName');
        let schemas: ViewTypeConfigSchemaDescriptor[];
        if (requestedViewType) {
            const canonical = NormalizeBuiltInViewTypeName(requestedViewType);
            if (!canonical) {
                return {
                    Success: false,
                    ResultCode: 'VIEW_TYPE_NOT_FOUND',
                    Message: `Unsupported ViewTypeName '${requestedViewType}'. Valid built-in types: ${BUILT_IN_VIEW_TYPE_NAMES.join(', ')}.`,
                    Params: params.Params,
                };
            }
            schemas = [VIEW_TYPE_CONFIG_SCHEMAS[canonical]];
        } else {
            schemas = BUILT_IN_VIEW_TYPE_NAMES.map((name) => VIEW_TYPE_CONFIG_SCHEMAS[name]);
        }

        const entityName = this.GetStringParam(params, 'EntityName');
        const entityId = this.GetStringParam(params, 'EntityID');
        let recommendedDefaults: Record<string, string | null> | undefined;

        if (entityName || entityId) {
            const entityRes = this.ResolveTargetEntity(provider, entityName, entityId, contextUser, params);
            if ('error' in entityRes) {
                return entityRes.error;
            }
            const readPolicy = await this.EvaluateAgentReadPolicy(entityRes.entityInfo.Name, contextUser, provider, params);
            if ('error' in readPolicy) {
                return readPolicy.error;
            }
            recommendedDefaults = this.computeSafeSmartDefaults(
                entityRes.entityInfo,
                contextUser,
                readPolicy.deniedPatterns
            );
            this.SetOutputParam(params, 'RecommendedDefaults', recommendedDefaults);
        }

        this.SetOutputParam(params, 'ViewTypeNames', [...BUILT_IN_VIEW_TYPE_NAMES]);
        this.SetOutputParam(params, 'Schemas', schemas);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: requestedViewType
                ? `Returned typed configuration schema for ViewType '${schemas[0].ViewType}' (${schemas[0].Properties.length} properties).`
                : `Returned typed configuration schemas for all ${schemas.length} built-in ViewTypes.`,
            Params: params.Params,
        };
    }

    private computeSafeSmartDefaults(
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        agentDeniedPatterns: readonly string[]
    ): Record<string, string | null> {
        const deniedReadFields = this.CollectDeniedFields(entityInfo, contextUser);
        const defaults: SmartViewDefaultsResult = ResolveSmartViewDefaults(entityInfo, contextUser);
        const safeField = (name: string | null | undefined): string | null => {
            if (!name) return null;
            return IsFieldReadDenied(name, deniedReadFields, agentDeniedPatterns) ? null : name;
        };

        return {
            KanbanGroupByField: safeField(defaults.KanbanGroupByField),
            ChartCategoryField: safeField(defaults.ChartCategoryField),
            ChartSeriesField: safeField(defaults.ChartSeriesField),
            ChartMeasureField: safeField(defaults.ChartMeasureField),
            PivotRowField: safeField(defaults.PivotRowField),
            PivotColumnField: safeField(defaults.PivotColumnField),
            PivotMeasureField: safeField(defaults.PivotMeasureField),
        };
    }
}
