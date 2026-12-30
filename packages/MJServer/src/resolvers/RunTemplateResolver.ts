import { Resolver, Mutation, Arg, Ctx, ObjectType, Field } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { LogError, LogStatus, Metadata, RunView } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { GetTemplateRunRefusal, TemplateEngineServer } from '@memberjunction/templates';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadWriteProvider } from '../util.js';

@ObjectType()
export class TemplateRunResult {
    @Field()
    success: boolean;

    @Field({ nullable: true })
    output?: string;

    @Field({ nullable: true })
    error?: string;

    @Field({ nullable: true })
    executionTimeMs?: number;
}

/**
 * @deprecated Prefer the `Template.Run` Remote Operation (`@memberjunction/templates-base-types`
 * `TemplateRunOperation`) — one typed call site that routes over the generic `ExecuteRemoteOperation`
 * transport on the client and in-process on the server. This bespoke `RunTemplate` mutation is retained
 * only for backward compatibility with existing external API consumers and may be removed in a future
 * major version.
 */
@Resolver()
export class RunTemplateResolver extends ResolverBase {
    /** @deprecated Use the `Template.Run` Remote Operation instead. Retained for backcompat. */
    @Mutation(() => TemplateRunResult)
    async RunTemplate(
        @Arg('templateId') templateId: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('contextData', { nullable: true }) contextData?: string
    ): Promise<TemplateRunResult> {
        // Check API key scope authorization for template execution
        await this.CheckAPIKeyScopeAuthorization('template:execute', templateId, userPayload);

        const startTime = Date.now();

        try {
            LogStatus(`=== RUNNING TEMPLATE FOR ID: ${templateId} ===`);

            // Same rule as the Template.Run remote operation, checked before anything is loaded
            const currentUser = this.GetUserFromPayload(userPayload);
            const p = GetReadWriteProvider(providers);
            const refusal = GetTemplateRunRefusal(currentUser, p);
            if (refusal) {
                return {
                    success: false,
                    error: refusal,
                    executionTimeMs: Date.now() - startTime
                };
            }

            // Parse context data (JSON string)
            let data = {};
            if (contextData) {
                try {
                    data = JSON.parse(contextData);
                } catch (parseError) {
                    return {
                        success: false,
                        error: `Invalid JSON in context data: ${(parseError as Error).message}`,
                        executionTimeMs: Date.now() - startTime
                    };
                }
            }

            // Load the template entity
            const templateEntity = await p.GetEntityObject<MJTemplateEntityExtended>('MJ: Templates', currentUser);
            await templateEntity.Load(templateId);
            
            if (!templateEntity.IsSaved) {
                return {
                    success: false,
                    error: `Template with ID ${templateId} not found`,
                    executionTimeMs: Date.now() - startTime
                };
            }

            // Load active template content (get the first/highest priority active content)
            const rv = RunView.FromMetadataProvider(p);
            const templateContentResult = await rv.RunView<MJTemplateContentEntity>({
                EntityName: 'MJ: Template Contents',
                ExtraFilter: `TemplateID = '${EscapeSQLString(templateEntity.ID)}' AND IsActive = 1`,
                OrderBy: 'Priority ASC',
                MaxRows: 1,
                ResultType: 'entity_object'
            }, currentUser);

            if (!templateContentResult.Results || templateContentResult.Results.length === 0) {
                return {
                    success: false,
                    error: `No template content found for template ${templateEntity.Name}`,
                    executionTimeMs: Date.now() - startTime
                };
            }

            // Configure and render the template
            await TemplateEngineServer.Instance.Config(true /*always refresh to get latest templates*/, currentUser, p);
            const result = await TemplateEngineServer.Instance.RenderTemplate(
                templateEntity, 
                templateContentResult.Results[0], 
                data, 
                true, // skip validation for execution
                false,
                { ContextUser: currentUser, Provider: p }
            );

            const executionTime = Date.now() - startTime;

            if (result.Success) {
                LogStatus(`=== TEMPLATE RUN COMPLETED FOR: ${templateEntity.Name} (${executionTime}ms) ===`);
                return {
                    success: true,
                    output: result.Output,
                    executionTimeMs: executionTime
                };
            } else {
                LogError(`Template run failed for ${templateEntity.Name}: ${result.Message}`);
                return {
                    success: false,
                    error: result.Message,
                    executionTimeMs: executionTime
                };
            }

        } catch (error) {
            const executionTime = Date.now() - startTime;
            LogError(`Template run failed:`, undefined, error);
            return {
                success: false,
                error: (error as Error).message || 'Unknown error occurred',
                executionTimeMs: executionTime
            };
        }
    }
}