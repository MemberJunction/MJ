import { MJGlobal, RegisterClass, UUIDsEqual } from "@memberjunction/global";
import { Metadata, BaseEntity, BaseInfo, EntityInfo, EntityFieldInfo, RunView, UserInfo, EntitySaveOptions, type EntityDeleteOptions, LogError, EntityFieldTSType, EntityPermissionType, BaseEntityResult, IMetadataProvider, ParseFilterField, ExtractAlternateBaseViewFromDisplayState, ValidationResult, ValidationErrorInfo, ValidationErrorType, ValidateUserViewProperties, CompositeFilterSQLCompiler, RequiresRuntimeFilterCompilation, type CompositeFilterDescriptor, type FilterDescriptor, type FilterNode as CoreFilterNode } from "@memberjunction/core";
import {
    MJUserViewEntity,
    MJUserViewEntity_IColumnFormat as ColumnFormat,
    MJUserViewEntity_IGridSortSetting as ViewGridSortSetting,
    MJUserViewEntity_IGridColumnSetting as ViewGridColumnSetting,
    MJUserViewEntity_IGridAggregatesConfig as ViewGridAggregatesConfig,
    MJUserViewEntity_IGridAggregateDisplay as ViewGridAggregateDisplay,
    MJUserViewEntity_IGridAggregate as ViewGridAggregate,
    MJUserViewEntity_IAggregateValueFormat as AggregateValueFormat,
    MJUserViewEntity_IAggregateConditionalStyle as AggregateConditionalStyle,
    MJUserViewEntity_IDisplayState as ViewDisplayState,
    MJUserViewEntity_ITimelineState as ViewTimelineState,
    MJUserViewEntity_IDisplayCardState as ViewCardState,
    MJUserViewEntity_IGridDisplayState as ViewGridDisplayState,
    MJUserViewEntity_IColumnTextStyle as ColumnTextStyle,
    MJUserViewEntity_IColumnConditionalRule as ColumnConditionalRule,
    MJUserViewEntity_IFilterNode as FilterNode,
} from "../generated/entity_subclasses";
import { ResourcePermissionEngine } from "./ResourcePermissions/ResourcePermissionEngine";


/**
 * Fail-closed placeholder stored in `MJ: User Views.WhereClause` for views whose `FilterState`
 * requires runtime parameterized compilation (`RequiresRuntimeFilterCompilation`). Ensures any
 * legacy caller reading `WhereClause` directly matches zero rows instead of all rows.
 */
export const RUNTIME_COMPILED_VIEW_WHERE_CLAUSE = '1 = 0';

/**
 * Returns the persisted UserID from change-tracked OldValue when TrackRecordChanges is enabled.
 * Returns null when change tracking is disabled so callers fall back to ResourcePermissionEngine.
 */
function persistedUserViewOwnerID(entity: MJUserViewEntity): string | null {
    if (!entity.EntityInfo?.TrackRecordChanges) {
        return null;
    }
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName('UserID') : undefined;
    const persisted = field?.OldValue;
    return typeof persisted === 'string' && persisted.length > 0 ? persisted : entity.UserID;
}

@RegisterClass(BaseEntity, 'MJ: User Views')
export class MJUserViewEntityExtended extends MJUserViewEntity  {
    private _ViewEntityInfo: EntityInfo = null  // case-violation-ok-legacy-back-compat: reached by bracket access outside the declaring class, where a same-named key on an unrelated object is indistinguishable

    /**
     * This is a read-only property that returns the filters for this view. This information
     * is persisted in a JSON format in the FilterState column of the MJUserViewEntity table. To access
     * the filters easily, use this property.
     * @readonly
     * @type {ViewFilterInfo[]}
     * @memberof UserViewEntitySubclass
     */
    public get Filter(): ViewFilterInfo[] {
        if (this.FilterState) {
            return [new ViewFilterInfo(JSON.parse(this.FilterState))]
        }
        else 
            return []
    }

    /**
     * This is a read-only property that returns the columns for this view. This information
     * is persisted in a JSON format in the GridState column of the MJUserViewEntity table. To access
     * the columns easily, use this property. 
     */
    public get Columns(): ViewColumnInfo[] {
        // now, we need to do some post-processing once we've loaded the raw data so that our 
        // columns and filters are set up correctly
        if (this.GridState) {
            const gridState = JSON.parse(this.GridState)
            if (gridState && gridState.columnSettings) {
                const columns = gridState.columnSettings.map(c => {
                    // find the entity field and put it in place inside the View Metadata for easy access
                    if (c) {
                        // check to make sure the current item is non-null to ensure metadata isn't messed up 
                        const field = this.ViewEntityInfo.Fields.find(f => f.Name.trim().toLowerCase() === c.Name.trim().toLowerCase())
                        return new ViewColumnInfo({...c, EntityField: field})
                    }
                    else {
                        console.log('null column setting found in view grid state for columns - ViewID: ' + this.ID)
                    }
                })

                return columns;
            }
        }

        // if we get here, we don't have column info, return an empty array
        return [];
    }

    /**
     * The entity info for the entity that this view is based on
     * @readonly
     * @type {EntityInfo}
     * @memberof UserViewEntitySubclass
     */
    public get ViewEntityInfo(): EntityInfo {
        if (!this._ViewEntityInfo && this.EntityID) {
            // Lazily resolve when _ViewEntityInfo hasn't been set yet.
            // This can happen when the entity is loaded via InnerLoad() → SetMany() → SetLocal(),
            // which bypasses both the Load() and LoadFromData() overrides that normally set this.
            this._ViewEntityInfo = this.lookupViewEntity(this.EntityID);
        }
        return this._ViewEntityInfo
    }

    /** A saved-view list can contain many rows. Resolve against this view's
     * provider index and keep compatibility with providers exposing only Entities. */
    private lookupViewEntity(id: string): EntityInfo | undefined {
        const md = this.ProviderToUse as typeof this.ProviderToUse & Pick<IMetadataProvider, 'EntityByID' | 'Entities'>;
        return typeof md.EntityByID === 'function'
            ? md.EntityByID(id)
            : md.Entities.find(entity => UUIDsEqual(entity.ID, id));
    }

    public get ViewSortInfo(): ViewSortInfo[] {
        if (this.SortState) {
            const sortTemp = JSON.parse(this.SortState)
            if (sortTemp && sortTemp.length > 0) 
                return sortTemp.map(s => new ViewSortInfo(s))
        }
        // if we get here return a blank array
        return []
    } 

    public get OrderByClause(): string {
        if (this.ViewSortInfo && this.ViewSortInfo.length > 0) {
            return this.ViewSortInfo.map(s => {
                let dir: string;
                if (typeof s.direction === 'string')
                    dir = s.direction.trim().toLowerCase()
                else if (s.direction === 1 ) // some legacy view metadata has 1/2 for asc/desc
                    dir = 'asc'
                else if (s.direction === 2 )
                    dir = 'desc'
                else
                    dir = '';

                const desc = dir === ViewSortDirectionInfo.Desc.trim().toLowerCase()
                return s.field + (desc ? ' DESC' : '');
            }).join(', ')
        }

        // Fall back to GridState.sortSettings when SortState is empty.
        // Sort may be stored only in GridState if the view was configured via the
        // grid UI before SortState sync was added.
        return this.buildOrderByFromGridState();
    }

    /**
     * Attempts to build an ORDER BY clause from GridState.sortSettings.
     * Returns an empty string if GridState has no sort settings.
     */
    private buildOrderByFromGridState(): string {
        if (!this.GridState) return '';
        try {
            const gridState = JSON.parse(this.GridState) as ViewGridState;
            if (gridState.sortSettings && gridState.sortSettings.length > 0) {
                return gridState.sortSettings
                    .map(s => s.field + (s.dir === 'desc' ? ' DESC' : ''))
                    .join(', ');
            }
        } catch {
            // Invalid GridState JSON — ignore
        }
        return '';
    }

    /**
     * Get the parsed DisplayState object from the DisplayState JSON column.
     * DisplayState contains view mode preferences and mode-specific configuration (e.g., timeline settings).
     * @returns The parsed ViewDisplayState object or null if not set/invalid
     */
    public get ParsedDisplayState(): ViewDisplayState | null {
        if (this.DisplayState) {
            try {
                return JSON.parse(this.DisplayState) as ViewDisplayState;
            } catch (e) {
                console.warn('Failed to parse DisplayState JSON:', e);
                return null;
            }
        }
        return null;
    }

    /**
     * Set the DisplayState from a ViewDisplayState object.
     * @param state The ViewDisplayState object to serialize and store
     */
    public setDisplayState(state: ViewDisplayState): void {
        this.DisplayStateObject = state;
    }

    /**
     * Get the default view mode from DisplayState, or 'grid' if not set.
     */
    public get DefaultViewMode(): 'grid' | 'cards' | 'timeline' {
        return this.ParsedDisplayState?.defaultMode || 'grid';
    }

    /**
     * Get the timeline configuration from DisplayState.
     * @returns TimelineState or null if not configured
     */
    public get TimelineConfig(): ViewTimelineState | null {
        return this.ParsedDisplayState?.timeline || null;
    }

    /**
     * Update timeline configuration in DisplayState.
     * Creates DisplayState if it doesn't exist.
     * @param config The timeline configuration to set
     */
    public setTimelineConfig(config: ViewTimelineState): void {
        const current = this.ParsedDisplayState || { defaultMode: 'grid' as const };
        current.timeline = config;
        this.setDisplayState(current);
    }

    /**
     * Semantic `Name` of the alternate base view (`MJ: Entity Alternate Base Views.Name`)
     * pinned in `DisplayState.alternateBaseView`, or `null` when this view reads from the
     * entity's canonical `BaseView`.
     */
    public get AlternateBaseView(): string | null {
        const parsed = this.ParsedDisplayState as (ViewDisplayState & { AlternateBaseView?: string }) | null;
        const raw = parsed?.alternateBaseView ?? parsed?.AlternateBaseView;
        const val = typeof raw === 'string' ? raw.trim() : undefined;
        return val && val.length > 0 ? val : null;
    }

    /**
     * Updates or clears the pinned `alternateBaseView` in `DisplayState`.
     */
    public set AlternateBaseView(value: string | null) {
        const trimmed = value?.trim() || undefined;
        const current: ViewDisplayState & { AlternateBaseView?: string } =
            this.ParsedDisplayState || { defaultMode: 'grid' as const };
        delete current.AlternateBaseView;
        if (trimmed) {
            current.alternateBaseView = trimmed;
        } else {
            delete current.alternateBaseView;
        }
        this.setDisplayState(current);
    }

    /**
     * Check if a specific view mode is enabled.
     * By default, all modes are enabled unless explicitly disabled.
     * @param mode The view mode to check
     */
    public isViewModeEnabled(mode: 'grid' | 'cards' | 'timeline'): boolean {
        const enabledModes = this.ParsedDisplayState?.enabledModes;
        if (!enabledModes) return true; // All modes enabled by default
        return enabledModes[mode] !== false;
    }

    /**
     * Get the best date field for timeline display based on entity metadata.
     * Priority: 1) DefaultInView=true date fields (lowest Sequence wins)
     *           2) Any date field (lowest Sequence wins)
     * @returns The field name or null if no date fields exist
     */
    public getDefaultTimelineDateField(): string | null {
        if (!this._ViewEntityInfo) return null;

        const dateFields = this._ViewEntityInfo.Fields.filter(f =>
            f.TSType === EntityFieldTSType.Date
        );

        if (dateFields.length === 0) return null;

        // Priority 1: DefaultInView date fields, sorted by Sequence
        const defaultInViewDateFields = dateFields
            .filter(f => f.DefaultInView)
            .sort((a, b) => a.Sequence - b.Sequence);

        if (defaultInViewDateFields.length > 0) {
            return defaultInViewDateFields[0].Name;
        }

        // Priority 2: Any date field, sorted by Sequence
        const sortedDateFields = dateFields.sort((a, b) => a.Sequence - b.Sequence);
        return sortedDateFields[0].Name;
    }

    /**
     * Get all date fields available for timeline configuration.
     * @returns Array of field info objects for date fields
     */
    public getAvailableDateFields(): EntityFieldInfo[] {
        if (!this._ViewEntityInfo) return [];
        return this._ViewEntityInfo.Fields.filter(f =>
            f.TSType === EntityFieldTSType.Date
        ).sort((a, b) => a.Sequence - b.Sequence);
    }

    override async LoadFromData(data: any): Promise<boolean> {
        // in this case we need to make sure we ge the _ViewEntityInfo property set up correctly
        if (data && data.EntityID) {
            const match = this.lookupViewEntity(data.EntityID);
            if (match) {
                this._ViewEntityInfo = match
            }
            else {
                throw new Error('Unable to find entity info for entity ID: ' + data.EntityID)
            }
        }
        return await super.LoadFromData(data)
    }

    /**
     * This property determines if the specified user can edit the view object. All of the below assumes the user has base Create/Update permissions on the "MJ: User Views" entity. 
     * The flow of the logic is:
     *  1) The view is a new record, by definition the user can edit this because it is new
     *  2) The user is the owner of the current view - e.g. UserID in the view record matches the ID of the user provided, allowed
     *  3) The user is a sysadmin (Type === 'Owner' in the User object), allowed
     *  4) If neither of the above conditions are met, the Resource Permissions are checked to see if the user, directly or via Roles, has either Edit or Owner permissions on the current view
     * @returns 
     */
    public get UserCanEdit(): boolean {
        if (this._cachedCanUserEdit === null) {
            this._cachedCanUserEdit = this.calculateUserCanEdit()
        }
        return this._cachedCanUserEdit;
    }
    private _cachedCanUserEdit: boolean = null


    /**
     * This property determines if the specified user can view the view at all.
     */
    public get UserCanView(): boolean {
        if (this._cachedCanUserView === null) {
            this._cachedCanUserView = this.calculateUserCanView()
        }
        return this._cachedCanUserView;
    }
    private calculateUserCanView(): boolean {
        const md = this.ProviderToUse as unknown as IMetadataProvider;
        // Prefer the context user (set on server-side / per-request rendering) over the global
        // current user, consistent with CalculateUserCanEdit/CalculateUserCanDelete. Without this,
        // server-side view-list filtering would evaluate visibility against the wrong user.
        const user: UserInfo = this.ContextCurrentUser || md.CurrentUser;
        const bOwner = UUIDsEqual(this.UserID, user.ID);
        if (bOwner) {
            return true
        }
        else {
            // not the owner, let's see if the user has permissions or not.
            // Resolve the resource type via ViewResourceTypeID (which matches on .Entity ===
            // 'MJ: User Views'), consistent with UserCanEdit/UserCanDelete below. Matching on
            // .Name === 'MJ: User Views' was a bug: the seeded ResourceType.Name is 'User Views'
            // (the 'MJ: ' prefixed value lives on .Entity), so the lookup never matched and threw.
            // That throw propagated out of UserViewEngine.GetAccessibleViewsForEntity()'s
            // `.filter(v => v.UserCanView)` — aborting the whole filter and leaving the view
            // selector empty ("No saved views yet") whenever an entity had any view shared by
            // another user, taking the current user's own views down with it.
            const permLevel = ResourcePermissionEngine.Instance.GetUserResourcePermissionLevel(this.ViewResourceTypeID, this.ID, user);
            if (permLevel) // any permission level allows view access
                return true;
            else // perm level not found so return false
                return false;
        }
    }
    private _cachedCanUserView: boolean = null


    /**
     * This property determines if the specified user can delete the view object. All of the below assumes the user has base Delete permissions on the "MJ: User Views" entity.
     * The flow of the logic is:
     *  1) The view is a new record, by definition the user can't delete this because it is new
     *  2) The user is the owner of the current view - e.g. UserID in the view record matches the ID of the user provided, allowed
     *  3) The user is a sysadmin (Type === 'Owner' in the User object), allowed
     *  4) If neither of the above conditions are met, the Resource Permissions are checked to see if the user, directly or via Roles, has OWNER permissions on the current view
     */
    public get UserCanDelete(): boolean {
        if (this._cachedUserCanDelete === null) {
            this._cachedUserCanDelete = this.calculateUserCanDelete()
        }
        return this._cachedUserCanDelete;
    }
    private _cachedUserCanDelete: boolean = null


    protected ResetCachedCanUserSettings() {
        this._cachedCanUserEdit = null;
        this._cachedUserCanDelete = null;
        this._cachedCanUserView = null;
    }

    private calculateUserCanDelete(): boolean {
        if (!this.IsSaved)
            return false; // new records can't be deleted
        else {
            const md = this.ProviderToUse as unknown as IMetadataProvider;
            const user: UserInfo = this.ContextCurrentUser || md.CurrentUser;
            const persistedOwnerID = persistedUserViewOwnerID(this);
            if ((persistedOwnerID !== null && UUIDsEqual(persistedOwnerID, user.ID)) || user.Type.trim().toLowerCase() === 'owner') {
                return this.CheckPermissions(EntityPermissionType.Delete, false);
            }
            else {
                const perms = ResourcePermissionEngine.Instance.GetUserResourcePermissionLevel(this.ViewResourceTypeID, this.ID, user);
                return perms === 'Owner';
            }
        }
    }

    private calculateUserCanEdit(): boolean {
        if (!this.IsSaved) {
            return this.CheckPermissions(EntityPermissionType.Create, false);
        }
        else {
            const md = this.ProviderToUse as unknown as IMetadataProvider;
            const user: UserInfo = this.ContextCurrentUser || md.CurrentUser;
            const persistedOwnerID = persistedUserViewOwnerID(this);
            if ((persistedOwnerID !== null && UUIDsEqual(persistedOwnerID, user.ID)) || user.Type.trim().toLowerCase() === 'owner') {
                return this.CheckPermissions(EntityPermissionType.Update, false);
            }
            else {
                const perms = ResourcePermissionEngine.Instance.GetUserResourcePermissionLevel(this.ViewResourceTypeID, this.ID, user);
                return perms === 'Owner' || perms === 'Edit';
            }
        }
    }

    /**
     * Returns the ID of the Resource Type metadata record that corresponds to the User Views entity
     */
    public get ViewResourceTypeID(): string {
        if (!this._viewResourceTypeID) {
            const rt = ResourcePermissionEngine.Instance.ResourceTypes;
            const rtUV = rt.find(r => r.Entity === 'MJ: User Views');
            if (!rtUV)
                throw new Error('Unable to find Resource Type for User Views entity');
            this._viewResourceTypeID = rtUV.ID;
        }
        return this._viewResourceTypeID;
    }
    private _viewResourceTypeID: string = null

    override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        // first load up the view info, use the superclass to do this
        const result = await super.Load(ID, EntityRelationshipsToLoad)
        if (result) {
            const match = this.lookupViewEntity(this.EntityID);
            if (match)
                this._ViewEntityInfo = match 
            else
                throw new Error('Unable to find entity info for entity ID: ' + this.EntityID)
        }

        this.ResetCachedCanUserSettings();
        return result;
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (this.UserCanDelete) {
            const deleted = await super.Delete(options);
            if (deleted) {
                this.ResetCachedCanUserSettings();
            }
            return deleted;
        }
        else {
            // if we get here, the user can't delete the view, so we don't delete it, add a last error and return false
            const res: BaseEntityResult = new BaseEntityResult();
            res.Success = false;
            res.Message = 'User does not have permission to delete this view';
            res.StartedAt = new Date();
            res.EndedAt = new Date();
            this.RegisterResultHistoryEntry(res);
            return false;
        }
    }

    /**
     * True when saving this view (without `CustomWhereClause`) will invoke `UpdateWhereClause()`,
     * regenerating `WhereClause` or `SmartFilterWhereClause` from `FilterState`, a changed
     * `AlternateBaseView`, or a pending Smart Filter.
     */
    public WillRegenerateWhereClauseOnSave(ignoreDirtyState?: boolean): boolean {
        if (this.CustomWhereClause && (this.CustomWhereClause === true || this.CustomWhereClause === 1)) {
            return false;
        }
        const filterStateField = this.Fields.find(c => c.Name.toLowerCase() == 'filterstate');
        const smartFilterEnabledField = this.Fields.find(c => c.Name.toLowerCase() == 'smartfilterenabled');
        const smartFilterPromptField = this.Fields.find(c => c.Name.toLowerCase() == 'smartfilterprompt');
        const smartFilterWhereClauseField = this.Fields.find(c => c.Name.toLowerCase() == 'smartfilterwhereclause');
        return (
            !this.IsSaved ||
            Boolean(ignoreDirtyState) ||
            this.smartFilterPending ||
            (Boolean(this.SmartFilterEnabled) && this.alternateBaseViewDirty) ||
            filterStateField?.Dirty === true ||
            smartFilterEnabledField?.Dirty === true ||
            smartFilterPromptField?.Dirty === true ||
            smartFilterWhereClauseField?.Dirty === true
        );
    }

    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (this.IsSaved) {
            const md = this.ProviderToUse as unknown as IMetadataProvider;
            const user: UserInfo | undefined = this.ContextCurrentUser || md?.CurrentUser;
            const isOwnerRole = user?.Type?.trim().toLowerCase() === 'owner';
            const persistedOwnerID = persistedUserViewOwnerID(this);
            const userIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : undefined;
            const isChangingOwner = persistedOwnerID === null
                ? Boolean(userIdField?.Dirty)
                : !UUIDsEqual(this.UserID, persistedOwnerID);
            if (isChangingOwner && !isOwnerRole && (!persistedOwnerID || !user || !UUIDsEqual(persistedOwnerID, user.ID))) {
                const res: BaseEntityResult = new BaseEntityResult();
                res.Success = false;
                res.Message = 'Only the owner of a view can transfer its ownership';
                res.StartedAt = new Date();
                res.EndedAt = new Date();
                this.RegisterResultHistoryEntry(res);
                return false;
            }
        }

        if (this.UserCanEdit) {
            // we want to preprocess the Save() call because we need to regenerate the WhereClause in some situations.
            // NOTE: use IsSaved (not the ID) to detect a brand-new record. NewRecord() pre-assigns a UUID primary key,
            // and the first value written to a fresh field also seeds its OldValue, so on a new record the ID is
            // populated AND SmartFilterEnabled / SmartFilterPrompt do not read as Dirty (FilterState does — NewRecord()
            // seeds it, so the caller's write is a second write). Checking the ID skipped the Smart Filter pass on create.
            if (this.WillRegenerateWhereClauseOnSave(options?.IgnoreDirtyState)) {
                // either we're ignoring dirty state or the filter state is dirty, so we need to update the where clause
                await this.UpdateWhereClause(options?.IgnoreDirtyState);
            }

            // now call our superclass to do the actual save()
            if (await super.Save(options)) {
                this.ResetCachedCanUserSettings();
                return true;
            }            
            else
                return false;
        }
        else {
            // if we get here, the user can't edit the view, so we don't save it, add a last error and return false
            const res: BaseEntityResult = new BaseEntityResult();
            res.Success = false;
            res.Message = this.ID ? 'User does not have permission to edit this view' : 'User does not have permission to create a new view';
            res.StartedAt = new Date();
            res.EndedAt = new Date();
            this.RegisterResultHistoryEntry(res);
            return false;
        }
    }

    /**
     * Adds the checks on the view's declared `Properties`: unique, non-empty names; a known type; a
     * target field of the view's entity with an operator that suits the type; and each default valid
     * for the type. A view with no properties validates exactly as before.
     */
    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.validateProperties(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    private validateProperties(result: ValidationResult): void {
        if (this.Properties == null || this.Properties.trim().length === 0) {
            return;
        }
        let problems: string[];
        try {
            const fieldNames = this.ViewEntityInfo?.Fields.map(f => f.Name) ?? [];
            problems = ValidateUserViewProperties(JSON.parse(this.Properties), fieldNames);
        } catch {
            problems = ['Properties must be valid JSON.'];
        }
        for (const problem of problems) {
            result.Errors.push(new ValidationErrorInfo('Properties', problem, this.Properties, ValidationErrorType.Failure));
        }
    }

    public async SetDefaultsFromEntity(e: EntityInfo) {
        this.EntityID = e.ID;
        const newGridState = new ViewGridState();
        newGridState.columnSettings = [];
        e.Fields.filter(f => f.DefaultInView).forEach(f => {
            newGridState.columnSettings.push({
                ID: f.ID,
                DisplayName: f.DisplayName,
                Name: f.Name,
                hidden: false,
                width: f.DefaultColumnWidth,
                orderIndex: newGridState.columnSettings.length
            });
        });
        this.GridStateObject = newGridState; // default columns for a view are the ones with DefaultInView turned on
    }

    override NewRecord(): boolean {
        const result = super.NewRecord();
        if (result) {
            if (this.ContextCurrentUser) {
                this.UserID = this.ContextCurrentUser.ID;
            }
            else {
                const md = this.ProviderToUse as unknown as IMetadataProvider;
                if (md.CurrentUser)
                    this.UserID = md.CurrentUser.ID;   
                else
                    throw new Error('Unable to determine current user for new view record');
            }
            this.Name = '';
            this.IsShared = false;
            this.IsDefault = false;
            this.WhereClause = '';
            this.Description = '';
            this.FilterStateObject = { logic: 'and', filters: [] }; // blank default for filter
            this.GridStateObject = {}; // blank object initially
            this.CustomFilterState = false;
            this.CustomWhereClause = false;
            //this.SmartFilterEnabled = false;
        }
        this.ResetCachedCanUserSettings();

        return result;
    }

    /**
     * This method is used to update the view's where clause based on the following logic.
     * 1) If the view has a regular Filter State (which is typically set by an end-user in a UI), the FilterState will be processed and a WHERE clause will be generated
     * 2) If SmartFilterEnabled === 1 and the view has a SmartFilterPrompt, the SmartFilterPrompt will be processed by AI and the SmartFilterWhereClause will be generated. SmartFilterWhereClause will only be generated whenever the SmartFilterPrompt changes.
     * 3) If CustomWhereClause === 1, this function will NOT modify the WhereClause because the sysadmin has set CustomWhereClause === 1 which means we don't want any changes to this particular view's WhereClause
     * IMPORTANT NOTE: This method does not save the record. You still call .Save() to save the record as desired. If you want to get the new WhereClause based on the FilterState but not 
     * update the FilterState column, call the GenerateWhereClause() method.
     * KEY ASSUMPTION: The server code must set a property in the MJGlobal.Properties array with a key of OPENAI_API_KEY to use the AI functionality. If this property is not set, the AI functionality will not work.
     */
    public async UpdateWhereClause(ignoreDirtyState?: boolean) {
        if (this.CustomWhereClause && (this.CustomWhereClause === true || this.CustomWhereClause === 1))
            // if the CustomWhereClause is set to true or 1, we don't want to update the WhereClause
            return;

        // if we get here, we need to update the WhereClause, first check to see if we have a Smart Filter or not
        if (this.SmartFilterEnabled && (this.SmartFilterEnabled === true || this.SmartFilterEnabled === 1) &&
            this.SmartFilterPrompt && this.SmartFilterPrompt.trim().length > 0) {
            if (this.SmartFilterImplemented) {
                // The following block of code is only intended to execute when we're in an execution context where the 
                // lowest level sub-class supports SmartFilter WHere Clause generation, which is determined by the class
                // implementation by overriding the SmartFilterImplemented property and returning true

                // So, if we're here we handle the Smart Filter
                // we have a smart filter prompt (e.g. a prompt for the AI to create the where clause)
                // if the SmartFilterPrompt has changed, then we need to update the SmartFilterWhereClause using AI
                // UNLESS the caller already supplied a freshly previewed non-blank SmartFilterWhereClause
                // (e.g. from the Just Ask PreviewSmartFilter endpoint, which will still be screened fail-closed
                // by MJUserViewEntityServer.Validate()).
                const smartFilterEnabledDirty = this.Fields.find(c => c.Name.toLowerCase() == 'smartfilterenabled')?.Dirty === true;
                const smartFilterPromptDirty = this.Fields.find(c => c.Name.toLowerCase() == 'smartfilterprompt')?.Dirty === true;
                const smartFilterWhereClauseDirty = this.Fields.find(c => c.Name.toLowerCase() == 'smartfilterwhereclause')?.Dirty === true;
                const hasVerifiedPrecomputedSmartWhere =
                    !ignoreDirtyState &&
                    !this.smartFilterWhereClauseBlank &&
                    (smartFilterWhereClauseDirty || !this.IsSaved) &&
                    this.CanTrustPrecomputedSmartFilterWhereClause();
                const needsRegeneration =
                    !hasVerifiedPrecomputedSmartWhere &&
                    (!this.IsSaved || ignoreDirtyState || smartFilterPromptDirty || smartFilterEnabledDirty || smartFilterWhereClauseDirty || this.alternateBaseViewDirty || this.smartFilterWhereClauseBlank);
                if (needsRegeneration) {
                    // the prompt has changed (or caller-supplied SmartFilterWhereClause is not server-verified), so use AI to generate it
                    const result = await this.GenerateSmartFilterWhereClause(this.SmartFilterPrompt, this.ViewEntityInfo);
                    this.SmartFilterWhereClause = result.whereClause;
                    this.SmartFilterExplanation = result.userExplanation;
                }
                // now that we have the SmartFilterWhereClause, we need to update the WhereClause property
                this.WhereClause = this.SmartFilterWhereClause;
            }
            else {
                // while we do have smart filter in this view and the prompt is populated and might be dirty/etc, we don't have a sub-class that supports smart filter
                // so we do NOTHING here. The idea is that this code will execute again on the SERVER side where the sub-class will be able to handle the smart filter
                // and properly generate the SmartFilterWhereClause.
            }
        }
        else {
            // Always clear SmartFilterWhereClause / SmartFilterExplanation whenever SmartFilterEnabled is off
            // (regardless of IsSaved or SmartFilterPrompt) so a two-step create-disabled-then-enable update
            // can never smuggle an unscreened caller-supplied SmartFilterWhereClause into WhereClause.
            if (!this.SmartFilterEnabled || (this.IsSaved && (!this.SmartFilterPrompt || this.SmartFilterPrompt.trim().length === 0))) {
                this.SmartFilterWhereClause = '';
                this.SmartFilterExplanation = '';
            }
            const compiled = this.GenerateWhereClause(this.FilterState, this.ViewEntityInfo);
            // On a brand-new record an empty FilterState is just the NewRecord() seed. Callers that build a view
            // programmatically (view.NewRecord(); view.WhereClause = '...'; await view.Save()) rely on that clause
            // surviving Save(), so never let the empty seed erase a WhereClause set directly. On an EXISTING
            // record a blank FilterState is the user clearing their filters and must compile to '' to remove it.
            if (this.IsSaved || compiled.length > 0 || !this.WhereClause) {
                this.WhereClause = compiled;
            }
        }
    }

    /**
     * This is a stub method - the intent is for the server-only sub-class to override this method and implement the AI functionality to generate a where clause based on the prompt provided
     * @param prompt - string from the end user describing the filter they want to apply
     * @param entityInfo - entity info for the entity that the view is based on
     */
    public async GenerateSmartFilterWhereClause(prompt: string, entityInfo: EntityInfo): Promise<{whereClause: string, userExplanation: string}> {
        return { whereClause: '', userExplanation: ''}; // stub function returns blank where clause. Sub-Class will do this.
    }

    /**
     * This is a stub method that always returns false - the intent is for the server-only sub-class to override this and return true if it supprots smart filters and then the rest of the smart filter
     * infrastructure will be enabled from the UpdateWhereClause() method.
     */
    protected get SmartFilterImplemented(): boolean {
        return false; // stub function returns false. Sub-Class will do this.
    }

    /**
     * Security hook for server subclasses: returns `true` ONLY when a caller-supplied
     * `SmartFilterWhereClause` has been verified as freshly generated and screened by the server
     * (e.g., `PreviewSmartFilter`). Defaults to `false` (fail-closed) so arbitrary client SQL is
     * never trusted and is instead regenerated server-side.
     */
    protected CanTrustPrecomputedSmartFilterWhereClause(): boolean {
        return false;
    }

    /**
     * True when no Smart Filter WHERE clause has been generated. Null and blank are the same state: the
     * server's generator can return '' (or a model's whitespace), and `WhereClause = SmartFilterWhereClause`
     * then makes the view return EVERY row.
     */
    private get smartFilterWhereClauseBlank(): boolean {
        return (this.SmartFilterWhereClause ?? '').trim().length === 0;
    }

    /**
     * True when the view has a Smart Filter to apply (enabled, with a prompt) but no clause. A re-save of the same
     * prompt leaves no field dirty, so without this Save() would never retry, and the view would return every row
     * until someone edited the prompt. With it, the view's next save regenerates the clause.
     */
    private get smartFilterPending(): boolean {
        const hasPrompt = (this.SmartFilterPrompt ?? '').trim().length > 0;
        return !!this.SmartFilterEnabled && hasPrompt && this.smartFilterWhereClauseBlank;
    }

    /**
     * True when `DisplayState.alternateBaseView` changed compared to the persisted `DisplayState` OldValue.
     * Used to re-evaluate SmartFilterWhereClause against the new base view context on Save.
     */
    private get alternateBaseViewDirty(): boolean {
        const displayStateField = this.Fields.find(c => c.Name.toLowerCase() === 'displaystate');
        if (!displayStateField?.Dirty) {
            return false;
        }
        const oldVal = ExtractAlternateBaseViewFromDisplayState(
            typeof displayStateField.OldValue === 'string' ? displayStateField.OldValue : null
        );
        return (oldVal ?? null) !== (this.AlternateBaseView ?? null);
    }

    public override Set(FieldName: string, Value: any): void {
        // call the superclass first and set the value internally there
        super.Set(FieldName, Value);

        if (FieldName.toLowerCase() == 'entityid') {
            // we're updating the entityID, need to upate the _ViewEntityInfo property so it is always in sync
            const match = this.lookupViewEntity(Value);
            if (match)
                this._ViewEntityInfo = match 
            else
                throw new Error('Unable to find entity info for entity ID: ' + Value)    
        }
    }

    /**
     * Create a where clause for SQL from the structured filter state JSON information
     * @param FilterState A string containing a valid Filter State JSON string, in MJ's portable
     * filter format (`CompositeFilterDescriptor` in `@memberjunction/core`), which is UI-agnostic
     * @param EntityInfo The entity info for the entity that the UserView is based on
     * @returns a string that represents a valid SQL WHERE clause
     * @memberof UserViewEntitySubclass
     * @example Example Filter State JSON below
        FilterState = `{
          "logic": "or",
          "filters": [{
            "field": "Name",
            "operator": "startswith",
            "value": "A"
          }, {
            "logic": "or",
            "filters": [{
              "field": "TotalRevenue",
              "operator": "gt",
              "value": 10000000
            }, {
              "field": "NumberEmployees",
              "operator": "gte",
              "value": 25
            }, {
              "field": "InformationTechnologyExpense",
              "operator": "gte",
              "value": 500000
            }, {
              "logic": "and",
              "filters": [{
                "field": "City",
                "operator": "eq",
                "value": "Chicago"
              }, {
                "field": "ActivityCount",
                "operator": "gte",
                "value": 5
              }]
            }]
          }, {
            "field": "LatestActivityDate",
            "operator": "gte",
            "value": "2023-01-01T06:00:00.000Z"
          }]
        }`;
     */
    public static GenerateWhereClauseFromFilterState(
        FilterState: string | Record<string, unknown>,
        entityInfo: EntityInfo,
        user?: UserInfo
    ): string {
        if (!FilterState) return '';
        const parsed = (typeof FilterState === 'string' ? JSON.parse(FilterState) : FilterState) as
            | CoreFilterNode
            | null;
        if (!parsed) return '';
        if (RequiresRuntimeFilterCompilation(parsed)) {
            return RUNTIME_COMPILED_VIEW_WHERE_CLAUSE;
        }
        return CompositeFilterSQLCompiler.CompileLiteral(parsed, entityInfo, {
            allowSourcePrefix: true,
            coerceNullBooleanToFalse: true,
            user,
        });
    }

    protected GenerateWhereClause(FilterState: string, entityInfo: EntityInfo): string {
        return MJUserViewEntityExtended.GenerateWhereClauseFromFilterState(FilterState, entityInfo, this.ActiveUser);
    }
}

export class ViewInfo {
    /**
     * Returns a list of views for the specified user. If no user is specified, the current user is used.
     * @param contextUser optional, the user to use for context when loading the view
     * @param entityId optional, the entity ID to filter the views by, if not provided, there is no filter on EntityID and all views for the user are returned
     * @returns an array of UserViewEntityBase objects
     * @memberof ViewInfo
     * @static
     * @async
     */
    static async GetViewsForUser(entityId?: string, contextUser?: UserInfo): Promise<MJUserViewEntityExtended[]> {
        const rv = new RunView();
        const md = new Metadata();  // global-provider-ok: utility helper — single-provider context
        const result = await rv.RunView({
            EntityName: 'MJ: User Views',
            ExtraFilter: `UserID = '${contextUser ? contextUser.ID : md.CurrentUser.ID}'
                         ${entityId ? ` AND EntityID = '${entityId}'` : ''}`
        });
        const rd = result?.Results as Array<any>;
        if (result && result.Success && rd) 
            return rd;
    }

    /**
     * Returns a view ID for a given viewName
     * @param viewName Name of the view to lookup the ID for 
     * @returns the ID of the User View record that matches the provided name, if found
     */
    static async GetViewID(viewName: string): Promise<string> {
        const rv = new RunView();
        const result = await rv.RunView({EntityName: 'MJ: User Views', ExtraFilter: `Name = '${viewName}'`})
        const rd = result?.Results as Array<any>;
        if (result && result.Success && rd && rd.length > 0) {
            return rd[0].ID
        }
        else {
            throw new Error('Unable to find view with name: ' + viewName)
        }
    }

    /**
     * Gets a User View entity from the UserViewEngine cache.
     * @param viewId record ID for the view to load
     * @param contextUser optional, the user context for loading views
     * @returns UserViewEntityBase (or a subclass of it)
     * @throws Error if the view is not found in the engine cache
     * @memberof ViewInfo
     * @static
     * @async
     */
    static async GetViewEntity(viewId: string, contextUser?: UserInfo): Promise<MJUserViewEntityExtended> {
        const { UserViewEngine } = await import('../engines/UserViewEngine');
        // Ensure the engine is configured before use
        await UserViewEngine.Instance.Config(false, contextUser);
        const view = UserViewEngine.Instance.GetViewById(viewId);
        if (view) {
            return view;
        }
        throw new Error('Unable to find view with ID: ' + viewId);
    }

    /**
     * Gets a User View entity from the UserViewEngine cache by name.
     * @param viewName name for the view to load
     * @param contextUser optional, the user context for loading views
     * @returns UserViewEntityBase (or a subclass of it)
     * @throws Error if the view is not found in the engine cache
     * @memberof ViewInfo
     * @static
     * @async
     */
    static async GetViewEntityByName(viewName: string, contextUser?: UserInfo): Promise<MJUserViewEntityExtended> {
        const { UserViewEngine } = await import('../engines/UserViewEngine');
        // Ensure the engine is configured before use
        await UserViewEngine.Instance.Config(false, contextUser);
        const view = UserViewEngine.Instance.GetViewByName(viewName);
        if (view) {
            return view;
        }
        throw new Error('Unable to find view with name: ' + viewName);
    }
}

/**
 * Column information for a saved view, including AG Grid-specific properties
 */
export class ViewColumnInfo extends BaseInfo {
    /** Entity field ID */
    ID: string = null
    /** Field name */
    Name: string = null
    /** Display name for column header (from entity metadata) */
    DisplayName: string = null
    /** User-defined display name override for column header */
    userDisplayName?: string = null  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /** Whether column is hidden */
    hidden: boolean = null  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    /** Column width in pixels */
    width?: number = null
    /** Column order index */
    orderIndex?: number = null  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    // AG Grid-specific properties
    /** Column pinning position ('left', 'right', or null for not pinned) */
    pinned?: 'left' | 'right' | null = null  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /** Flex grow factor (for auto-sizing columns) */
    flex?: number = null  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /** Minimum column width */
    minWidth?: number = null  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /** Maximum column width */
    maxWidth?: number = null  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /** Column formatting configuration */
    format?: ColumnFormat = null

    /** Reference to the entity field metadata (not persisted) */
    EntityField: EntityFieldInfo = null

    constructor (initData: any = null) {
        super()
        this.copyInitData(initData)
    }
}

export const ViewFilterLogicInfo = {
    And: 'And',
    Or: 'Or',
} as const;

export type ViewFilterLogicInfo = typeof ViewFilterLogicInfo[keyof typeof ViewFilterLogicInfo];


export class ViewFilterInfo extends BaseInfo {
    logicOperator: ViewFilterLogicInfo = null  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    field: string = null
    operator: string = null  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    value: string = null  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    filters: ViewFilterInfo[] = []  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    constructor (initData: any = null) {
        super()
        this.copyInitData(initData)
        if (initData && initData.logic) {
            this.logicOperator = initData.logic.trim().toLowerCase() == 'and' ? ViewFilterLogicInfo.And : ViewFilterLogicInfo.Or
        }
        if (initData && initData.filters) {
            this.filters = initData.filters.map(f => new ViewFilterInfo(f))
        }
    }
}

export const ViewSortDirectionInfo = {
    Asc: 'Asc',
    Desc: 'Desc',
} as const;

export type ViewSortDirectionInfo = typeof ViewSortDirectionInfo[keyof typeof ViewSortDirectionInfo];

export class ViewSortInfo extends BaseInfo {
    field: string = null
    direction: ViewSortDirectionInfo = null

    constructor (initData: any = null) {
        super()
        this.copyInitData(initData)
        if (initData && initData.dir && typeof initData.dir == 'string') {
            this.direction = initData.dir.trim().toLowerCase() == 'asc' ? ViewSortDirectionInfo.Asc : ViewSortDirectionInfo.Desc
        }
    }
}

/**
 * Grid state persisted in UserView.GridState column
 * Contains column configuration, sort settings, and optional filter state
 */
export class ViewGridState {
    /** Sort settings - array of field/direction pairs */
    sortSettings?: ViewGridSortSetting[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /** Column settings - visibility, width, order, pinning, etc. */
    columnSettings?: ViewGridColumnSetting[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /** Filter state — MJ's portable `CompositeFilterDescriptor` JSON */
    filter?: ViewFilterInfo;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    /** Aggregate calculations and display configuration */
    aggregates?: ViewGridAggregatesConfig;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
}

/**
 * Default display settings for aggregates
 */
export const DEFAULT_AGGREGATE_DISPLAY: Required<ViewGridAggregateDisplay> = {
    showColumnAggregates: true,
    columnPosition: 'bottom',
    showCardAggregates: true,
    cardPosition: 'right',
    cardPanelWidth: 280,
    cardLayout: 'vertical',
    cardGridColumns: 2,
    cardPanelTitle: 'Summary',
    cardPanelCollapsible: true,
    cardPanelStartCollapsed: false
};
