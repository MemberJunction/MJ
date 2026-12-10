import { RegisterClass, CleanAndParseJSON, UUIDsEqual } from "@memberjunction/global";
import { BaseEntity, CompositeFilterSQLCompiler, EntityInfo, EntitySaveOptions, ExtractAlternateBaseViewFromDisplayState, LogError, IMetadataProvider, Metadata, RequiresRuntimeFilterCompilation, ValidationErrorInfo, ValidationErrorType, ValidationResult, type FilterNode } from "@memberjunction/core";
import { ComputeUserViewFingerprintAsync, MJUserViewEntityExtended } from '@memberjunction/core-entities'
import { AIPromptParams } from "@memberjunction/ai-core-plus";
import { AIEngine } from "@memberjunction/aiengine";
import { AIPromptRunner } from "@memberjunction/ai-prompts";
import { ApplyApprovalRulesAsync, ApprovalRefusalResult, RecordMissingApprovedFingerprintAsync, type StoredApprovalRow } from "./approvalStamp";
import { IsClientClauseScreeningProvider } from "@memberjunction/generic-database-provider";

type StoredUserViewApproval = StoredApprovalRow & {
    EntityID?: string | null;
    WhereClause?: string | null;
    CustomWhereClause?: boolean | null;
    SmartFilterWhereClause?: string | null;
    Properties?: string | null;
    DisplayState?: string | null;
    FilterState?: string | null;
    SmartFilterEnabled?: boolean | null;
    SmartFilterPrompt?: string | null;
};

/**
 * Expected response format from the Smart Filter AI prompt
 */
interface SmartFilterResponse {
    whereClause: string;
    orderByClause?: string;
    userExplanationMessage: string;
}

/**
 * Template data passed to the Smart Filter Generation Nunjucks prompt.
 */
interface SmartFilterTemplateData extends Record<string, unknown> {
    entityName: string;
    entityId: string;
    baseView: string;
    fieldsDescription: string;
    relatedViewsDescription: string;
    listsSchema: string;
    listsFields: string;
    listDetailsFields: string;
    alternateBaseViewName?: string;
    alternateBaseViewDescription?: string;
}

@RegisterClass(BaseEntity, 'MJ: User Views')
export class MJUserViewEntityServer extends MJUserViewEntityExtended  {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    /**
     * This property is hard-coded to true in this class because we DO support smart filters in this class. If you want to disable smart filters for a specific view you can override this property in your subclass and set it to false.
     */
    protected override get SmartFilterImplemented(): boolean {
        return true;
    }

    /**
     * Applies the approval rules (see `ApplyApprovalRulesAsync`). The base save regenerates the
     * WhereClause before it writes, so the fingerprints are stamped after the write, from the
     * definition as stored, with one more write when either changed (see `stampFingerprintsAsync`).
     */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        let approving: boolean;
        try {
            approving = !options?.ReplayOnly && await ApplyApprovalRulesAsync<StoredUserViewApproval>(
                this,
                'ApprovalStatus',
                this.ApprovalStatus,
                undefined,
                {
                    StoredFields: [
                        'EntityID',
                        'WhereClause',
                        'CustomWhereClause',
                        'SmartFilterWhereClause',
                        'Properties',
                        'DisplayState',
                        'FilterState',
                        'SmartFilterEnabled',
                        'SmartFilterPrompt',
                    ],
                    HasDefinitionChange: (stored) => this.hasDefinitionChangeAgainstStored(stored, options),
                    ComputeStoredFingerprint: (stored) =>
                        ComputeUserViewFingerprintAsync({
                            EntityID: stored.EntityID ?? '',
                            WhereClause: stored.WhereClause ?? null,
                            CustomWhereClause: Boolean(stored.CustomWhereClause),
                            SmartFilterWhereClause: stored.SmartFilterWhereClause ?? null,
                            Properties: stored.Properties ?? null,
                            AlternateBaseView: ExtractAlternateBaseViewFromDisplayState(stored.DisplayState) ?? null,
                            FilterState: stored.FilterState ?? null,
                        }),
                },
            );
        } catch (e) {
            this.RegisterResultHistoryEntry(ApprovalRefusalResult(this, e));
            return false;
        }
        if (!await super.Save(options)) {
            return false;
        }
        if (!options?.ReplayOnly) {
            await this.stampFingerprintsAsync(options, approving);
        }
        return true;
    }

    /**
     * D55: records the fingerprint of this view when it is Approved with none on record (see
     * `RecordMissingApprovedFingerprintAsync`). Skips recording when saving would regenerate the
     * WhereClause via Smart Filter or filter-state compilation, preventing mutation of the
     * definition after the fingerprint is computed. Writes the row directly, without the approval
     * rules in {@link Save}.
     */
    public async RecordMissingApprovedFingerprintAsync(): Promise<boolean> {
        if (typeof this.WillRegenerateWhereClauseOnSave === 'function' && this.WillRegenerateWhereClauseOnSave()) {
            return false;
        }
        return RecordMissingApprovedFingerprintAsync(this, 'ApprovalStatus', () => ComputeUserViewFingerprintAsync(this), (writeOptions) => super.Save(writeOptions));
    }

    private hasDefinitionChangeAgainstStored(stored: StoredUserViewApproval, options?: EntitySaveOptions): boolean {
        const currentAlt = this.AlternateBaseView?.trim().toLowerCase() ?? null;
        const storedAlt = ExtractAlternateBaseViewFromDisplayState(stored.DisplayState)?.trim().toLowerCase() ?? null;
        const directChange =
            !UUIDsEqual(this.EntityID, stored.EntityID) ||
            (this.WhereClause ?? '') !== (stored.WhereClause ?? '') ||
            Boolean(this.CustomWhereClause) !== Boolean(stored.CustomWhereClause) ||
            (this.SmartFilterWhereClause ?? '') !== (stored.SmartFilterWhereClause ?? '') ||
            (this.Properties ?? '') !== (stored.Properties ?? '') ||
            currentAlt !== storedAlt;
        if (directChange) {
            return true;
        }
        if (this.CustomWhereClause) {
            return false;
        }
        const willRegenerate =
            typeof this.WillRegenerateWhereClauseOnSave === 'function' &&
            this.WillRegenerateWhereClauseOnSave(options?.IgnoreDirtyState);
        return (
            willRegenerate ||
            (this.FilterState ?? '') !== (stored.FilterState ?? '') ||
            Boolean(this.SmartFilterEnabled) !== Boolean(stored.SmartFilterEnabled) ||
            (this.SmartFilterPrompt ?? '') !== (stored.SmartFilterPrompt ?? '')
        );
    }

    /**
     * Stores the fingerprint of the view's definition as now stored. It always goes in
     * `DefinitionFingerprint`, which a list linked to this view compares before each refresh, and on
     * an approving save in `ApprovedFingerprint` too. Nothing is written when neither changed.
     */
    private async stampFingerprintsAsync(options: EntitySaveOptions | undefined, approving: boolean): Promise<void> {
        try {
            const fingerprint = await ComputeUserViewFingerprintAsync(this);
            this.DefinitionFingerprint = fingerprint;
            if (approving) this.ApprovedFingerprint = fingerprint;
            if (!this.Dirty) return;
            if (!await super.Save(options)) {
                LogError(`[MJUserViewEntityServer] View "${this.Name}" saved, but its fingerprint was not: ${this.LatestResult?.CompleteMessage}`);
            }
        } catch (e) {
            LogError(`[MJUserViewEntityServer] View "${this.Name}" saved, but its fingerprint could not be computed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.validateCustomWhereClauseAuthorization(result);
        this.validatePinnedAlternateBaseView(result);
        this.validateStoredClauses(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    /**
     * Validates that a pinned `DisplayState.alternateBaseView` (if newly set or changed)
     * corresponds to a registered, usable alternate base view on the view's target entity.
     * Existing saved views whose pinned alternate base view did not change are allowed to save
     * other edits (e.g. renaming or clearing the pin after an admin disabled the alternate view).
     */
    private validatePinnedAlternateBaseView(result: ValidationResult): void {
        const pinnedName = this.AlternateBaseView;
        if (!pinnedName || !this.ViewEntityInfo) {
            return;
        }
        const smartPromptModified = Boolean(
            this.SmartFilterEnabled &&
            (this.GetFieldByName('SmartFilterPrompt')?.Dirty === true ||
                this.GetFieldByName('SmartFilterEnabled')?.Dirty === true),
        );
        if (this.IsSaved && !this.hasAlternateBaseViewChanged() && !smartPromptModified) {
            return;
        }
        const abv = this.ViewEntityInfo.GetAlternateBaseView(pinnedName);
        if (!abv) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'DisplayState',
                    `Alternate Base View '${pinnedName}' is not registered on entity '${this.ViewEntityInfo.Name}'.`,
                    pinnedName,
                    ValidationErrorType.Failure
                )
            );
        } else if (!abv.IsUsable) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'DisplayState',
                    `Alternate Base View '${pinnedName}' on entity '${this.ViewEntityInfo.Name}' has status '${abv.Status}' and cannot be used.`,
                    pinnedName,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private hasAlternateBaseViewChanged(): boolean {
        const displayStateField = this.GetFieldByName('DisplayState');
        if (!displayStateField?.Dirty) {
            return false;
        }
        const oldPinned = ExtractAlternateBaseViewFromDisplayState(
            typeof displayStateField.OldValue === 'string' ? displayStateField.OldValue : null,
        );
        return (oldPinned ?? null) !== (this.AlternateBaseView ?? null);
    }

    /**
     * SECURITY: screens the SQL this view stores with the clause screen the RunView API applies to
     * client filters — its WhereClause (set directly, compiled from FilterState, or made by a Smart
     * Filter) and the ORDER BY built from SortState / GridState. Any user who can save a view can
     * write these, and the provider splices them into view SQL. A CustomWhereClause is left to the
     * Owner gate above. Only a new view or a changed clause is screened here; the provider screens
     * every stored clause again when the view runs. Both use the provider's own screen, so a clause
     * is judged the same way at save and at run.
     */
    private validateStoredClauses(result: ValidationResult): void {
        const changed = (...fields: string[]) => !this.IsSaved || fields.some(f => this.GetFieldByName(f)?.Dirty === true);

        if (!this.CustomWhereClause && changed('WhereClause', 'CustomWhereClause')) {
            const where = MJUserViewEntityServer.neutralizeViewTemplates(this.WhereClause ?? '');
            this.screenStoredClause(result, 'WhereClause', where, 'view WhereClause');
        }
        if (!this.CustomWhereClause && !this.SmartFilterEnabled && changed('FilterState', 'CustomWhereClause', 'SmartFilterEnabled')) {
            this.validateStructuredFilterState(result);
        }
        const orderBy = changed('SortState', 'GridState') ? this.storedOrderBy() : null;
        if (orderBy) {
            // The provider transforms a stored sort for its platform before running it; screen that form.
            this.screenStoredClause(result, 'SortState', orderBy, 'OrderBy', this.ViewEntityInfo);
        }
    }

    /**
     * Validates structured `FilterState` containing related hops, list references, or rolling dates
     * against entity/field/relationship metadata on save so malformed references are caught early.
     */
    private validateStructuredFilterState(result: ValidationResult): void {
        const raw = this.FilterState?.trim();
        if (!raw) return;
        let parsed: FilterNode;
        try {
            parsed = JSON.parse(raw) as FilterNode;
        } catch {
            // P5: legacy views with non-JSON or malformed FilterState saved without error on BASE;
            // only validate when FilterState parses to a runtime-compiled structured filter tree.
            return;
        }
        if (!RequiresRuntimeFilterCompilation(parsed)) {
            return;
        }
        const entityInfo = this.ViewEntityInfo;
        if (!entityInfo) {
            return;
        }
        const metadataProvider = this.ProviderToUse as unknown as Partial<IMetadataProvider> | null | undefined;
        const entities = metadataProvider?.Entities ?? [];
        if (entities.length === 0) {
            return;
        }
        try {
            CompositeFilterSQLCompiler.Compile(parsed, entityInfo, {
                user: this.ContextCurrentUser ?? this.ActiveUser,
                entities,
                allowSourcePrefix: true,
                // S1: validation-only compile — SQL output is discarded and never executed.
                // Per-hop CanRead is still enforced via `user` above; full RLS and list existence
                // validation run fail-closed on every RunView.
                allowUnsecuredValidationOnly: true,
                validateListReference: () => undefined,
            });
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            result.Errors.push(new ValidationErrorInfo('FilterState', msg, raw, ValidationErrorType.Failure));
        }
    }

    /**
     * The ORDER BY built from SortState / GridState, or null when SortState is not valid JSON. Such
     * a view cannot build an ORDER BY when it runs either, so there is nothing to screen.
     */
    private storedOrderBy(): string | null {
        try {
            return this.OrderByClause;
        } catch {
            return null;
        }
    }

    /**
     * Adds a validation failure on `field` when the provider's client-clause screen refuses `clause`,
     * or when the provider cannot screen (fails closed).
     */
    private screenStoredClause(result: ValidationResult, field: string, clause: string, label: string, entityInfo?: EntityInfo): void {
        if (!clause.trim()) return;
        const provider = this.ProviderToUse;
        // When MJUserViewEntityServer is resolved in a mixed-tier process (e.g. CLI test runner)
        // against a Network provider (GraphQLDataProvider), defer SQL AST screening to MJServer's
        // Database provider when the GraphQL mutation executes on the server.
        if (provider && (provider as { ProviderType?: string }).ProviderType === 'Network') {
            return;
        }
        try {
            if (!IsClientClauseScreeningProvider(provider)) {
                throw new Error(`Invalid ${label}: the data provider cannot screen client SQL`);
            }
            provider.ScreenClientClause(clause, label, this.ActiveUser, entityInfo);
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            result.Errors.push(new ValidationErrorInfo(field, message, clause, ValidationErrorType.Failure));
        }
    }

    /**
     * A `{%UserView "id"%}` template becomes a subquery only when the view runs, and the provider
     * screens that rendered clause. Here each template stands in as `SELECT NULL` so the rest of
     * the clause can be parsed.
     */
    private static neutralizeViewTemplates(whereClause: string): string {
        return whereClause.replace(/{%[^%]+%}/g, 'SELECT NULL');
    }

    /**
     * SECURITY gate: `CustomWhereClause = 1` tells the platform to fold the stored
     * `WhereClause` into view SQL verbatim — it bypasses both the auto-generation in
     * `UpdateWhereClause()` and the render-time `ValidateUserProvidedSQLClause` screen in
     * the database provider (custom clauses may legitimately contain constructs that screen
     * blocks). That makes the CustomWhereClause/WhereClause pair an arbitrary-SQL channel,
     * so creating or modifying a view with `CustomWhereClause` enabled is restricted to
     * admin (Owner-type) users. Ordinary views (CustomWhereClause off) are unaffected.
     */
    private validateCustomWhereClauseAuthorization(result: ValidationResult): void {
        const isCustom = !!this.CustomWhereClause; // truthy — the DB may hand back true or 1
        if (!isCustom) {
            return;
        }
        const customDirty = this.GetFieldByName('CustomWhereClause')?.Dirty === true;
        const whereDirty = this.GetFieldByName('WhereClause')?.Dirty === true;
        // A new record is always authorized: a field first written without NewRecord() seeding it
        // does not read as dirty. On an existing record, only a change needs authorizing.
        if (this.IsSaved && !customDirty && !whereDirty) {
            return;
        }

        const user = this.ContextCurrentUser
            ?? (this.ProviderToUse as unknown as IMetadataProvider).CurrentUser;
        if (!user || user.Type?.trim().toLowerCase() !== 'owner') {
            result.Errors.push(new ValidationErrorInfo(
                'CustomWhereClause',
                'Only an administrator (Owner-type user) may create or modify a view with CustomWhereClause enabled — the custom WhereClause is executed as raw SQL.',
                this.CustomWhereClause,
                ValidationErrorType.Failure
            ));
        }
    }

    /**
     * This method will use AI to return a valid WHERE clause based on the provided prompt. This is automatically called at the right time if the view has SmartFilterEnabled turned on and the SmartFilterPrompt is set. If you want
     * to call this directly to get back a WHERE clause for other purposes you can call this method directly and provide both a prompt and the entity that the view is based on.
     * @param prompt
     */
    public async GenerateSmartFilterWhereClause(prompt: string, entityInfo: EntityInfo): Promise<{whereClause: string, userExplanation: string}> {
        try {
            if (this.AlternateBaseView && entityInfo) {
                const pinnedAbv = entityInfo.GetAlternateBaseView(this.AlternateBaseView);
                if (!pinnedAbv || !pinnedAbv.IsUsable) {
                    return { whereClause: '', userExplanation: '' };
                }
            }
            // Ensure AIEngine is configured
            await AIEngine.Instance.Config(false, this.ContextCurrentUser);

            // Find the Smart Filter Generation prompt
            const smartFilterPrompt = AIEngine.Instance.Prompts.find(
                p => p.Name === 'Smart Filter Generation' && p.Category === 'MJ: System'
            );

            if (!smartFilterPrompt) {
                throw new Error('Smart Filter Generation prompt not found. Please ensure the prompt metadata is synced.');
            }

            // Build template data for the prompt
            const templateData = this.BuildTemplateData(entityInfo);

            // Create execution parameters
            const params = new AIPromptParams();
            params.prompt = smartFilterPrompt;
            params.contextUser = this.ContextCurrentUser;
            params.data = templateData;
            params.attemptJSONRepair = true; // Help with JSON parsing issues

            // Add the user's filter request as a conversation message
            params.conversationMessages = [
                {
                    role: 'user',
                    content: prompt
                }
            ];

            // Execute the prompt
            const runner = new AIPromptRunner();
            const result = await runner.ExecutePrompt<SmartFilterResponse>(params);

            if (!result.success) {
                throw new Error(`AI prompt execution failed: ${result.errorMessage}`);
            }

            // If the prompt runner already parsed into an object, use it directly.
            // Otherwise parse the string result (OutputType='string' returns raw text
            // that may be wrapped in markdown fencing).
            let llmResponse: SmartFilterResponse | null;
            if (result.result && typeof result.result === 'object' && 'whereClause' in result.result) {
                llmResponse = result.result;
            } else {
                llmResponse = CleanAndParseJSON<SmartFilterResponse>(String(result.result ?? result.rawResult ?? ''), true);
            }
            if (!llmResponse) {
                throw new Error(`Invalid response from AI, could not extract whereClause`);
            }

            // Handle the whereClause - sometimes LLM prefixes with WHERE
            if (llmResponse.whereClause && llmResponse.whereClause.length > 0) {
                const trimmed = llmResponse.whereClause.trim();
                const whereClause = trimmed.toLowerCase().startsWith('where ')
                    ? trimmed.substring(6)
                    : llmResponse.whereClause;

                return {
                    whereClause,
                    userExplanation: llmResponse.userExplanationMessage
                };
            }
            else if (llmResponse.whereClause !== undefined && llmResponse.whereClause !== null) {
                // Empty string is valid - means no where clause
                return {
                    whereClause: '',
                    userExplanation: llmResponse.userExplanationMessage
                };
            }
            else {
                throw new Error('Invalid response from AI, no whereClause property found');
            }
        }
        catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**
     * Builds the template data object for the Smart Filter Generation prompt.
     * This data is used to populate the Nunjucks template variables.
     */
    protected BuildTemplateData(entityInfo: EntityInfo): SmartFilterTemplateData {
        const pinnedAbv = this.AlternateBaseView
            ? entityInfo.GetAlternateBaseView(this.AlternateBaseView)
            : undefined;
        const effectiveBaseView = pinnedAbv && pinnedAbv.IsUsable ? pinnedAbv.ViewName : entityInfo.BaseView;

        const processedViews: string[] = [entityInfo.BaseView];
        if (effectiveBaseView !== entityInfo.BaseView) {
            processedViews.push(effectiveBaseView);
        }
        const md: IMetadataProvider = this.ProviderToUse as unknown as IMetadataProvider;
        const actingUser = this.resolveActingUser(md);
        const listsEntity = md.EntityByName("MJ: Lists");
        const listDetailsEntity = md.EntityByName("MJ: List Details");

        const entityByBaseView = this.indexEntitiesByBaseView(md);

        // Omit FLS-denied read fields from the prompt schema (never mutate EntityInfo getters via Object.create).
        const readableRootFields = this.getReadableFields(entityInfo, actingUser);
        let fieldsDescription = readableRootFields.map(f => {
            let ret: string = `${f.Name} (${f.Type})`;
            if (f.RelatedEntity && this.isForeignKeyTargetReadable(f.RelatedEntity, f.RelatedEntityBaseView, entityByBaseView, md, actingUser)) {
                ret += ` (fkey to ${f.RelatedEntityBaseView})`;
            }
            return ret;
        }).join(',');

        if (pinnedAbv && pinnedAbv.IsUsable) {
            fieldsDescription +=
                `\n[Base View Context: Reading from alternate base view '${pinnedAbv.EffectiveDisplayName}' (${pinnedAbv.ViewName}): ${pinnedAbv.Description}. ` +
                `Do NOT duplicate conditions already enforced by this base view unless the user explicitly asks to refine them.]`;
        }

        // Build related views description filtered by CanRead & FLS
        const relatedViewsDescription = this.BuildRelatedViewsDescription(entityInfo, md, processedViews, actingUser);

        // Build lists fields gated by MJ: Lists CanRead and field-level security
        const listsReadable = listsEntity ? this.canUserReadEntity(listsEntity, actingUser) : false;
        const listsFields = listsEntity && listsReadable
            ? this.getReadableFields(listsEntity, actingUser).map(f => `${f.Name} (${f.SQLFullType})`).join(', ')
            : '';

        // Build list details fields gated by MJ: List Details CanRead and field-level security
        const listDetailsReadable = listDetailsEntity ? this.canUserReadEntity(listDetailsEntity, actingUser) : false;
        const listDetailsFields = listDetailsEntity && listDetailsReadable
            ? this.getReadableFields(listDetailsEntity, actingUser).map(f => `${f.Name} (${f.SQLFullType})`).join(', ')
            : '';

        const templateData: SmartFilterTemplateData = {
            entityName: entityInfo.Name,
            entityId: entityInfo.ID,
            baseView: effectiveBaseView,
            fieldsDescription,
            relatedViewsDescription: relatedViewsDescription.length > 0 ? relatedViewsDescription : '',
            listsSchema: listsEntity && !listsReadable ? '' : (listsEntity?.SchemaName || '__mj'),
            listsFields,
            listDetailsFields,
        };
        if (pinnedAbv && pinnedAbv.IsUsable) {
            templateData.alternateBaseViewName = pinnedAbv.Name;
            templateData.alternateBaseViewDescription = pinnedAbv.Description;
        }
        return templateData;
    }

    /**
     * Builds the description of related views for the prompt template, omitting any related entity
     * the acting user cannot read and omitting any FLS-denied fields from both root FKs and related entities.
     */
    protected BuildRelatedViewsDescription(
        entityInfo: EntityInfo,
        md: IMetadataProvider,
        processedViews: string[],
        actingUser?: this['ContextCurrentUser']
    ): string {
        const user = actingUser ?? this.resolveActingUser(md);
        const entityByBaseView = this.indexEntitiesByBaseView(md);

        // Filter out FLS-denied root FK fields before deriving FK target views
        const readableRootFields = this.getReadableFields(entityInfo, user);
        const fkeyFields = readableRootFields.filter(f => f.RelatedEntity && f.RelatedEntity.length > 0);
        const fkeyBaseViewsDistinct = fkeyFields
            .map(f => f.RelatedEntityBaseView)
            .filter((v, i, a) => Boolean(v) && a.indexOf(v) === i);

        // Build fkey views description
        const fkeyViewsDesc = fkeyBaseViewsDistinct.map(v => {
            if (processedViews.indexOf(v) === -1) {
                const e = entityByBaseView.get(v.trim().toLowerCase()) ?? md.Entities.find(ent => ent.BaseView === v);
                if (e && this.canUserReadEntity(e, user)) {
                    const readableFields = this.getReadableFields(e, user);
                    if (readableFields.length === 0) {
                        return '';
                    }
                    processedViews.push(v);
                    return `* ${e.SchemaName}.${e.BaseView}: ${readableFields.map(ef => `${ef.Name} (${ef.Type})`).join(',')}`;
                }
            }
            return '';
        }).filter(s => s.length > 0).join('\n');

        // Build related entities views description
        const relatedEntitiesDesc = entityInfo.RelatedEntities.map(r => {
            const e = md.Entities.find(ent => ent.Name === r.RelatedEntity);
            if (e && processedViews.indexOf(e.BaseView) === -1 && this.canUserReadEntity(e, user)) {
                const readableFields = this.getReadableFields(e, user);
                if (readableFields.length === 0) {
                    return '';
                }
                processedViews.push(e.BaseView);
                return `* ${e.SchemaName}.${e.BaseView}: ${readableFields.map(ef => {
                    let ret: string = `${ef.Name} (${ef.Type})`;
                    if (ef.RelatedEntity && this.isForeignKeyTargetReadable(ef.RelatedEntity, ef.RelatedEntityBaseView, entityByBaseView, md, user)) {
                        ret += ` (fkey to ${ef.RelatedEntityBaseView})`;
                    }
                    return ret;
                }).join(',')}`;
            }
            return '';
        }).filter(s => s.length > 0).join('\n');

        return [fkeyViewsDesc, relatedEntitiesDesc].filter(s => s.length > 0).join('\n');
    }

    private resolveActingUser(md: IMetadataProvider | undefined): this['ContextCurrentUser'] {
        return this.ContextCurrentUser ?? md?.CurrentUser;
    }

    private indexEntitiesByBaseView(md: IMetadataProvider | undefined): Map<string, EntityInfo> {
        const map = new Map<string, EntityInfo>();
        if (!md?.Entities) {
            return map;
        }
        for (const entity of md.Entities) {
            if (entity.BaseView) {
                map.set(entity.BaseView.trim().toLowerCase(), entity);
            }
        }
        return map;
    }

    private canUserReadEntity(entity: EntityInfo, user: this['ContextCurrentUser']): boolean {
        if (!user) {
            return !entity.Permissions || entity.Permissions.length === 0;
        }
        const hasConfiguredPermissions = entity.Permissions === undefined || entity.Permissions.length > 0;
        if (hasConfiguredPermissions && typeof entity.GetUserPermisions === 'function') {
            return entity.GetUserPermisions(user)?.CanRead === true;
        }
        return true;
    }

    private getReadableFields(entity: EntityInfo, user: this['ContextCurrentUser']): EntityInfo['Fields'] {
        if (!user || typeof entity.GetDeniedReadFields !== 'function') {
            return entity.Fields;
        }
        const deniedRaw = entity.GetDeniedReadFields(user);
        if (!deniedRaw || deniedRaw.size === 0) {
            return entity.Fields;
        }
        const deniedNormalized = new Set<string>();
        for (const name of deniedRaw) {
            deniedNormalized.add(name.trim().toLowerCase());
        }
        return entity.Fields.filter(f => !deniedNormalized.has(f.Name.trim().toLowerCase()));
    }

    private isForeignKeyTargetReadable(
        relatedEntityName: string,
        relatedEntityBaseView: string,
        entityByBaseView: Map<string, EntityInfo>,
        md: IMetadataProvider | undefined,
        user: this['ContextCurrentUser']
    ): boolean {
        const target =
            (relatedEntityBaseView ? entityByBaseView.get(relatedEntityBaseView.trim().toLowerCase()) : undefined) ??
            (typeof md?.EntityByName === 'function' ? md.EntityByName(relatedEntityName) : undefined);
        if (!target) {
            return true;
        }
        return this.canUserReadEntity(target, user);
    }
}