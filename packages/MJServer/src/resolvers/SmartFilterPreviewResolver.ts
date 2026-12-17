import { Arg, Ctx, Field, ObjectType, Query, Resolver } from 'type-graphql';
import {
    DatabaseProviderBase,
    FieldSecuritySQLGate,
    LogError,
    UserInfo,
} from '@memberjunction/core';
import {
    MJUserViewEntityServer,
    SmartFilterPreviewRegistry,
    type JustAskCurrentViewState,
} from '@memberjunction/core-entities-server';
import { ScanSQLForScreening, type SQLScreeningDialect } from '@memberjunction/global';
import { AppContext, UserPayload } from '../types.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadOnlyProvider } from '../util.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { configInfo } from '../config.js';
import { ValidateJustAskViewMutationResult } from './justAskViewMutations.js';

/**
 * Maximum length accepted for a natural-language Smart Filter preview prompt
 * so LLM prompt budgets and template inputs stay bounded.
 */
export const SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH = 4 * 1024;

// Wire live server config into SmartFilterPreviewRegistry so MJUserViewEntityServer enforces the
// exact same `viewingSystem.enableSmartFilters` toggle on Save/Validate.
SmartFilterPreviewRegistry.Instance.SetSmartFiltersEnabledProvider(
    () => configInfo.viewingSystem?.enableSmartFilters === true
);

/**
 * Result returned by the `PreviewSmartFilter` GraphQL query.
 * The preview never persists or mutates a saved `MJ: User Views` record.
 */
@ObjectType()
export class SmartFilterPreviewResult {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String)
    WhereClause: string;

    @Field(() => Boolean)
    HasWhereClauseChange: boolean;

    @Field(() => String, { nullable: true })
    SmartFilterPrompt?: string;

    @Field(() => Boolean, { nullable: true })
    ClearFilter?: boolean;

    @Field(() => String)
    UserExplanation: string;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String, { nullable: true })
    OrderBy?: string;

    @Field(() => [String], { nullable: true })
    Columns?: string[];

    @Field(() => [String], { nullable: true })
    AddColumns?: string[];

    @Field(() => [String], { nullable: true })
    RemoveColumns?: string[];

    @Field(() => String, { nullable: true })
    ViewTypeName?: string;

    @Field(() => String, { nullable: true })
    GroupByField?: string;

    @Field(() => String, { nullable: true })
    ViewTypeConfigJson?: string;
}

/**
 * Resolver providing an ephemeral, FLS-safe AI Smart Filter preview endpoint (`PreviewSmartFilter`).
 *
 * Security invariants enforced on every call:
 * 1. Refuses scope-limited principals (`@RefuseScopeLimitedPrincipals`) and unauthenticated callers.
 * 2. Requires `configInfo.viewingSystem.enableSmartFilters === true`.
 * 3. Enforces API key scopes (`view:run` on target entity and `prompt:execute`) when using API keys.
 * 4. Enforces `CanRead` entity permission on the target entity for the authenticated user.
 * 5. Validates optional `alternateBaseView` is registered and `IsUsable` on the target entity.
 * 6. Delegates prompt template generation to an unsaved `MJUserViewEntityExtended` with `ContextCurrentUser`
 *    set so root FLS-denied fields, denied FK/related entities, and `MJ: Lists` metadata are omitted.
 * 7. Fails closed if the AI-generated SQL fails base-view allowlisting (`assertClientClauseUsesEntityBaseViews`),
 *    lexical SQL safety screening (`ScanSQLForScreening`), or AST field-level security screening
 *    (`FieldSecuritySQLGate.FindViolation`).
 */
@RefuseScopeLimitedPrincipals()
@Resolver()
export class SmartFilterPreviewResolver extends ResolverBase {
    /**
     * Generates a transient SQL WHERE clause preview from a natural-language prompt for the given entity
     * without saving a view record.
     */
    @Query(() => SmartFilterPreviewResult, {
        description: 'Previews AI-generated Just Ask view mutations (WHERE clause, sort, columns, view type, and grouping) from natural language without saving a User View.'
    })
    async PreviewSmartFilter(
        @Arg('entityName', () => String) entityName: string,
        @Arg('prompt', () => String) prompt: string,
        @Arg('alternateBaseView', () => String, { nullable: true }) alternateBaseView: string | null | undefined,
        @Arg('currentColumns', () => [String], { nullable: true }) currentColumns: string[] | null | undefined,
        @Arg('currentOrderBy', () => String, { nullable: true }) currentOrderBy: string | null | undefined,
        @Arg('currentViewType', () => String, { nullable: true }) currentViewType: string | null | undefined,
        @Arg('currentWhereClause', () => String, { nullable: true }) currentWhereClause: string | null | undefined,
        @Arg('currentSmartFilterPrompt', () => String, { nullable: true }) currentSmartFilterPrompt: string | null | undefined,
        @Ctx() { userPayload, providers }: AppContext
    ): Promise<SmartFilterPreviewResult> {
        const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
        const currentViewState: JustAskCurrentViewState | undefined =
            currentColumns || currentOrderBy || currentViewType || currentWhereClause || currentSmartFilterPrompt
                ? {
                    ...(currentColumns ? { CurrentColumns: currentColumns } : {}),
                    ...(currentOrderBy ? { CurrentOrderBy: currentOrderBy } : {}),
                    ...(currentViewType ? { CurrentViewType: currentViewType } : {}),
                    ...(currentWhereClause ? { CurrentWhereClause: currentWhereClause } : {}),
                    ...(currentSmartFilterPrompt ? { CurrentSmartFilterPrompt: currentSmartFilterPrompt } : {}),
                }
                : undefined;

        return this.PreviewSmartFilterInternal(
            entityName,
            prompt,
            alternateBaseView ?? undefined,
            userPayload,
            provider,
            currentViewState
        );
    }

    /**
     * Core Smart Filter / Just Ask preview implementation exposed for deterministic unit and integration testing.
     */
    public async PreviewSmartFilterInternal(
        entityName: string,
        prompt: string,
        alternateBaseView: string | undefined,
        userPayload: UserPayload | null | undefined,
        provider: DatabaseProviderBase | null | undefined,
        currentViewState?: JustAskCurrentViewState
    ): Promise<SmartFilterPreviewResult> {
        if (!this.IsSmartFiltersEnabled()) {
            throw new Error('Smart filters are disabled by server configuration.');
        }
        if (!provider) {
            throw new Error('No database provider is available for Smart Filter preview.');
        }

        const normalizedEntityName = entityName?.trim();
        if (!normalizedEntityName) {
            throw new Error('Entity name is required for Smart Filter preview.');
        }

        const normalizedPrompt = prompt?.trim();
        if (!normalizedPrompt) {
            throw new Error('Prompt is required for Smart Filter preview.');
        }
        if (normalizedPrompt.length > SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH) {
            throw new Error(`Prompt exceeds maximum allowed length of ${SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH} characters.`);
        }

        if (!userPayload) {
            throw new Error('Authentication is required for Smart Filter preview.');
        }
        const user = this.GetUserFromPayload(userPayload);
        if (!user) {
            throw new Error('Authentication is required for Smart Filter preview.');
        }

        await this.CheckAPIKeyScopeAuthorization('view:run', normalizedEntityName, userPayload);
        await this.CheckAPIKeyScopeAuthorization('prompt:execute', '*', userPayload);
        this.CheckUserReadPermissions(normalizedEntityName, userPayload, provider);

        const entityInfo = provider.EntityByName(normalizedEntityName);
        if (!entityInfo) {
            throw new Error(`Entity '${normalizedEntityName}' was not found in metadata.`);
        }

        const trimmedAbv = alternateBaseView?.trim();
        let canonicalAbvName: string | undefined;
        if (trimmedAbv) {
            const pinnedAbv = entityInfo.GetAlternateBaseView(trimmedAbv);
            if (!pinnedAbv || !pinnedAbv.IsUsable) {
                throw new Error(`Alternate base view '${trimmedAbv}' is not usable for entity '${entityInfo.Name}'.`);
            }
            canonicalAbvName = pinnedAbv.Name;
        }

        const tempView = await this.CreateTempUserView(provider, user);
        tempView.ContextCurrentUser = user;
        tempView.EntityID = entityInfo.ID;
        if (canonicalAbvName) {
            tempView.AlternateBaseView = canonicalAbvName;
        }

        const rawGenerated = await tempView.GenerateJustAskViewMutation(
            normalizedPrompt,
            entityInfo,
            currentViewState
        );

        const validated = ValidateJustAskViewMutationResult(
            rawGenerated,
            entityInfo,
            user,
            currentViewState?.CurrentViewType
        );

        if (validated.WhereClause.length > 0) {
            this.screenGeneratedWhereClause(validated.WhereClause, entityInfo, provider, user);
            const canonicalPrompt = validated.SmartFilterPrompt?.trim() || normalizedPrompt;
            SmartFilterPreviewRegistry.Instance.RegisterVerifiedPreview({
                UserID: user.ID,
                EntityID: entityInfo.ID,
                Prompt: canonicalPrompt,
                WhereClause: validated.WhereClause,
                AlternateBaseView: canonicalAbvName ?? null,
            });
            if (canonicalPrompt !== normalizedPrompt) {
                SmartFilterPreviewRegistry.Instance.RegisterVerifiedPreview({
                    UserID: user.ID,
                    EntityID: entityInfo.ID,
                    Prompt: normalizedPrompt,
                    WhereClause: validated.WhereClause,
                    AlternateBaseView: canonicalAbvName ?? null,
                });
            }
        }

        return {
            Success: true,
            WhereClause: validated.WhereClause,
            HasWhereClauseChange: validated.HasWhereClauseChange,
            ...(validated.SmartFilterPrompt ? { SmartFilterPrompt: validated.SmartFilterPrompt } : {}),
            ...(validated.ClearFilter ? { ClearFilter: true } : {}),
            UserExplanation: validated.UserExplanation,
            ...(validated.OrderBy ? { OrderBy: validated.OrderBy } : {}),
            ...(validated.Columns ? { Columns: validated.Columns } : {}),
            ...(validated.AddColumns ? { AddColumns: validated.AddColumns } : {}),
            ...(validated.RemoveColumns ? { RemoveColumns: validated.RemoveColumns } : {}),
            ...(validated.ViewTypeName ? { ViewTypeName: validated.ViewTypeName } : {}),
            ...(validated.GroupByField ? { GroupByField: validated.GroupByField } : {}),
            ...(validated.ViewTypeConfigJson ? { ViewTypeConfigJson: validated.ViewTypeConfigJson } : {}),
        };
    }

    /**
     * Checks server configuration for whether Smart Filters are enabled.
     * Protected so subclasses and tests can verify toggle behavior cleanly.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected IsSmartFiltersEnabled(): boolean {
        return configInfo.viewingSystem?.enableSmartFilters === true;
    }

    /**
     * Instantiates an unsaved `MJ: User Views` entity bound to the request's provider and user.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected async CreateTempUserView(
        provider: DatabaseProviderBase,
        user: UserInfo
    ): Promise<MJUserViewEntityServer> {
        const viewEntity = await provider.GetEntityObject<MJUserViewEntityServer>('MJ: User Views', user);
        viewEntity.ContextCurrentUser = user;
        return viewEntity;
    }

    /**
     * Runs canonical SQL safety, client-clause base-view allowlist, and AST field-level security screening
     * against the AI-generated SQL WHERE clause. Fails closed on any violation or unparseable clause.
     */
    private screenGeneratedWhereClause(
        clause: string,
        entityInfo: ReturnType<DatabaseProviderBase['EntityByName']>,
        provider: DatabaseProviderBase,
        user: UserInfo
    ): void {
        try {
            const screeningDialect: SQLScreeningDialect =
                provider.PlatformKey === 'postgresql' ? 'postgresql' : 'sqlserver';

            // 1. Canonical base-view allowlist, statement-count, balanced parentheses, and RLS subquery gate
            this.assertClientClauseUsesEntityBaseViews(
                clause,
                'SmartFilterPreview.WhereClause',
                provider,
                user,
                { LeaveUnparseableToProvider: false }
            );

            // 2. Canonical ValidateUserProvidedSQLClause lexical screen (comments, unclassified syntax, DML/DDL, xp_)
            this.assertLexicalClauseSafety(clause, screeningDialect);

            // 3. Canonical AST field-level security gate covering both direct fields and subquery column refs
            const flsViolation = FieldSecuritySQLGate.FindViolation(clause, {
                User: user,
                Dialect: screeningDialect,
                Catalog: provider.Entities ?? [],
                TargetEntity: entityInfo,
            });
            if (flsViolation) {
                throw FieldSecuritySQLGate.ErrorForViolation(flsViolation, entityInfo.Name);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`SmartFilterPreviewResolver rejected generated WHERE clause for ${entityInfo?.Name ?? 'unknown'}: ${message}`);
            throw error;
        }
    }

    /**
     * Mirrors `DatabaseProviderBase.ValidateUserProvidedSQLClause` using `ScanSQLForScreening`
     * so comments, forbidden mutation/control-flow keywords, semicolons, and extended stored procs fail closed.
     */
    private assertLexicalClauseSafety(clause: string, dialect: SQLScreeningDialect): void {
        const scan = ScanSQLForScreening(clause, dialect);
        if (!scan.Classified || scan.CommentCount > 0) {
            throw new Error('Invalid SmartFilterPreview.WhereClause: comments or unclassifiable SQL tokens are not permitted.');
        }

        const lowerCode = scan.Code.toLowerCase();
        const forbiddenPatterns: RegExp[] = [
            /\binsert\b/,
            /\bupdate\b/,
            /\bdelete\b/,
            /\bexec\b/,
            /\bexecute\b/,
            /\bdrop\b/,
            /\bunion\b/,
            /\bwaitfor\b/,
            /;/,
        ];
        for (const pattern of forbiddenPatterns) {
            if (pattern.test(lowerCode)) {
                throw new Error('Invalid SmartFilterPreview.WhereClause: forbidden SQL keyword or statement terminator detected.');
            }
        }
        if (/\bxp_/.test(scan.CodeWithIdentifiers.toLowerCase())) {
            throw new Error('Invalid SmartFilterPreview.WhereClause: extended stored procedure reference is not permitted.');
        }
    }
}

export default SmartFilterPreviewResolver;
