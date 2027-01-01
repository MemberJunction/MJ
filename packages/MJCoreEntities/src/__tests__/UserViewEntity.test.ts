import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================================================
// Mocks must be defined before importing the module under test
// ============================================================================

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => () => {},
    MJGlobal: { Instance: { GetGlobalObjectStore: () => ({}) } },
    // Case-insensitive UUID equality — enough for the permission/ownership checks under test.
    UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
        (a ?? '').toLowerCase() === (b ?? '').toLowerCase(),
}));

vi.mock('@memberjunction/core', async () => {
    // The real validator, so the view's save-time Properties checks are exercised for real.
    const { ValidateUserViewProperties, CompositeFilterSQLCompiler, RequiresRuntimeFilterCompilation } = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    class MockBaseInfo {
        copyInitData(data: Record<string, unknown>) {
            if (data) Object.assign(this, data);
        }
    }
    return {
        BaseEntity: class {},
        BaseInfo: MockBaseInfo,
        BaseEngine: class {
            static get Instance() { return new this(); }
            Config() { return Promise.resolve(); }
        },
        BaseEnginePropertyConfig: class {},
        IMetadataProvider: class {},
        IStartupSink: class {},
        RegisterForStartup: () => () => {},
        CompositeKey: class {},
        Metadata: class {
            CurrentUser = { ID: 'user-1', Type: 'User' };
            Entities: unknown[] = [];
        },
        EntityInfo: class {},
        EntityFieldInfo: class {},
        EntityFieldTSType: {
            Date: 'Date',
            Boolean: 'Boolean',
            String: 'String',
            Number: 'Number',
        },
        EntityPermissionType: {
            Create: 'Create',
            Update: 'Update',
            Delete: 'Delete',
        },
        RunView: class {},
        UserInfo: class {},
        EntitySaveOptions: class {},
        LogError: vi.fn(),
        BaseEntityResult: class {
            Success = false;
            Message = '';
            StartedAt: Date | undefined;
            EndedAt: Date | undefined;
        },
        ValidationResult: class {
            Success = true;
            Errors: unknown[] = [];
        },
        ValidationErrorInfo: class {
            constructor(public Source: string, public Message: string, public Value: unknown, public Type: string) {}
        },
        ValidationErrorType: { Failure: 'Failure', Warning: 'Warning' },
        ValidateUserViewProperties,
        CompositeFilterSQLCompiler,
        RequiresRuntimeFilterCompilation,
        ParseFilterField: (field: string) => {
            const raw = (field ?? '').trim();
            const dot = raw.indexOf('.');
            if (dot <= 0 || dot === raw.length - 1) return { Source: null, Name: raw };
            return { Source: raw.slice(0, dot), Name: raw.slice(dot + 1) };
        },
    };
});

const deleteUserView = vi.hoisted(() => vi.fn<MJUserViewEntity['Delete']>());

vi.mock('../generated/entity_subclasses', () => ({
    MJUserViewEntity: class MockUserViewEntity {
        FilterState: string | null = null;
        GridState: string | null = null;
        SortState: string | null = null;
        DisplayState: string | null = null;
        EntityID: string | null = null;
        UserID: string | null = null;
        ID: string | null = null;
        Name: string = '';
        WhereClause: string = '';
        IsShared = false;
        IsDefault = false;
        Description = '';
        CustomFilterState = false;
        CustomWhereClause = false;
        SmartFilterEnabled = false;
        SmartFilterPrompt: string | null = null;
        SmartFilterWhereClause: string | null = null;
        SmartFilterExplanation: string | null = null;
        IsSaved = false;
        EntityInfo = { TrackRecordChanges: true };
        ContextCurrentUser: { ID: string; Type: string } | null = null;
        ResultHistory: unknown[] = [];
        Fields: unknown[] = [];
        GetFieldByName(name: string) {
            if (name.toLowerCase() === 'userid') {
                return { Name: 'UserID', Value: this.UserID, OldValue: this.UserID, Dirty: false };
            }
            return undefined;
        }
        LoadFromData() { return Promise.resolve(true); }
        Load() { return Promise.resolve(true); }
        Delete(options?: EntityDeleteOptions) { return deleteUserView(options); }
        RegisterResultHistoryEntry(result: BaseEntityResult) { this.ResultHistory.push(result); }
        Set(_name: string, _value: unknown) { /* no-op */ }
        CheckPermissions() { return true; }
        Save(_options?: unknown) { return Promise.resolve(true); }
        Properties: string | null = null;
        Validate() { return { Success: true, Errors: [] as { Message: string }[] }; }

        // Mock *Object accessors matching the CodeGen-generated pattern
        get GridStateObject() { return this.GridState ? JSON.parse(this.GridState) : null; }
        set GridStateObject(v: unknown) { this.GridState = v != null ? JSON.stringify(v) : null; }
        get FilterStateObject() { return this.FilterState ? JSON.parse(this.FilterState) : null; }
        set FilterStateObject(v: unknown) { this.FilterState = v != null ? JSON.stringify(v) : null; }
        get SortStateObject() { return this.SortState ? JSON.parse(this.SortState) : null; }
        set SortStateObject(v: unknown) { this.SortState = v != null ? JSON.stringify(v) : null; }
        get DisplayStateObject() { return this.DisplayState ? JSON.parse(this.DisplayState) : null; }
        set DisplayStateObject(v: unknown) { this.DisplayState = v != null ? JSON.stringify(v) : null; }
    },
}));

vi.mock('../custom/ResourcePermissions/ResourcePermissionEngine', () => ({
    ResourcePermissionEngine: {
        Instance: {
            ResourceTypes: [],
            GetUserResourcePermissionLevel: vi.fn(),
        },
    },
}));

// ============================================================================
// Imports - must come after vi.mock() calls
// ============================================================================

import {
    MJUserViewEntityExtended,
    ViewFilterInfo,
    ViewFilterLogicInfo,
    ViewSortInfo,
    ViewSortDirectionInfo,
    ViewColumnInfo,
    ViewGridState,
    DEFAULT_AGGREGATE_DISPLAY,
} from '../custom/MJUserViewEntityExtended';
import type { BaseEntityResult, EntityDeleteOptions } from '@memberjunction/core';
import type {
    MJUserViewEntity,
    MJUserViewEntity_IDisplayState as ViewDisplayState,
    MJUserViewEntity_ITimelineState as ViewTimelineState,
} from '../generated/entity_subclasses';

import type {
} from '../custom/MJUserViewEntityExtended';

// Resolves to the vi.mock above — lets the UserCanView specs drive ResourceTypes + perm level.
import { ResourcePermissionEngine } from '../custom/ResourcePermissions/ResourcePermissionEngine';

// ============================================================================
// Helper: create a MJUserViewEntityExtended with optional initial property values
// ============================================================================

function createView(overrides: Record<string, unknown> = {}): MJUserViewEntityExtended {
    const view = bare(MJUserViewEntityExtended);
    // Apply overrides directly to the instance
    for (const [key, value] of Object.entries(overrides)) {
        (view as unknown as Record<string, unknown>)[key] = value;
    }
    return view;
}

// Helper to build a mock EntityInfo with typed fields
interface MockField {
    Name: string;
    NeedsQuotes: boolean;
    TSType: string;
    DefaultInView?: boolean;
    Sequence?: number;
    DisplayName?: string;
    ID?: string;
    DefaultColumnWidth?: number;
}

function makeMockEntityInfo(fields: MockField[]): Record<string, unknown> {
    return {
        Name: 'MJTestEntity',
        ID: 'entity-1',
        Fields: fields,
    };
}

// ============================================================================
// Tests
// ============================================================================

/**
 * Constructs a bare entity instance for pure getter/setter tests.
 *
 * `BaseEntity`'s constructor takes an `EntityInfo`, which these tests have no use for — they
 * exercise logic that never touches metadata, and the runtime has always been fine. The assertion
 * states that intent instead of fabricating an `EntityInfo` the test would then have to keep
 * accurate.
 *
 * Worth flagging rather than hiding: the codebase's own rule is that entity subclasses are created
 * through `Metadata.GetEntityObject()`, never `new`. These call sites predate the typecheck being
 * switched on and are left structurally as they were.
 */
function bare<T>(ctor: new (...args: never[]) => T): T {
    return new (ctor as unknown as new () => T)();
}

describe('ViewFilterInfo', () => {
    it('should construct with null initData', () => {
        const info = new ViewFilterInfo(null);
        expect(info.logicOperator).toBeNull();
        expect(info.field).toBeNull();
        expect(info.operator).toBeNull();
        expect(info.value).toBeNull();
        expect(info.filters).toEqual([]);
    });

    it('should construct with empty object', () => {
        const info = new ViewFilterInfo({});
        expect(info.logicOperator).toBeNull();
        expect(info.filters).toEqual([]);
    });

    it('should map logic "and" to ViewFilterLogicInfo.And', () => {
        const info = new ViewFilterInfo({ logic: 'and', filters: [] });
        expect(info.logicOperator).toBe(ViewFilterLogicInfo.And);
        expect(info.logicOperator).toBe('And');
    });

    it('should map logic "or" to ViewFilterLogicInfo.Or', () => {
        const info = new ViewFilterInfo({ logic: 'or', filters: [] });
        expect(info.logicOperator).toBe(ViewFilterLogicInfo.Or);
        expect(info.logicOperator).toBe('Or');
    });

    it('should handle case-insensitive logic with whitespace', () => {
        const info = new ViewFilterInfo({ logic: '  AND  ', filters: [] });
        expect(info.logicOperator).toBe('And');
    });

    it('should treat non-"and" logic as "Or"', () => {
        const info = new ViewFilterInfo({ logic: 'or', filters: [] });
        expect(info.logicOperator).toBe('Or');
    });

    it('should copy field, operator, value from initData', () => {
        const info = new ViewFilterInfo({
            field: 'Name',
            operator: 'eq',
            value: 'Test',
        });
        expect(info.field).toBe('Name');
        expect(info.operator).toBe('eq');
        expect(info.value).toBe('Test');
    });

    it('should recursively construct nested filters', () => {
        const initData = {
            logic: 'and',
            filters: [
                { field: 'Name', operator: 'eq', value: 'A' },
                {
                    logic: 'or',
                    filters: [
                        { field: 'Age', operator: 'gt', value: 20 },
                        { field: 'Age', operator: 'lt', value: 60 },
                    ],
                },
            ],
        };
        const info = new ViewFilterInfo(initData);
        expect(info.logicOperator).toBe('And');
        expect(info.filters).toHaveLength(2);

        // First filter is a simple field filter
        const first = info.filters[0];
        expect(first.field).toBe('Name');
        expect(first.operator).toBe('eq');
        expect(first.value).toBe('A');

        // Second filter is a nested group
        const second = info.filters[1];
        expect(second.logicOperator).toBe('Or');
        expect(second.filters).toHaveLength(2);
        expect(second.filters[0].field).toBe('Age');
        expect(second.filters[0].operator).toBe('gt');
        expect(second.filters[1].field).toBe('Age');
        expect(second.filters[1].operator).toBe('lt');
    });

    it('should handle deeply nested filter groups', () => {
        const initData = {
            logic: 'and',
            filters: [
                {
                    logic: 'or',
                    filters: [
                        {
                            logic: 'and',
                            filters: [
                                { field: 'X', operator: 'eq', value: '1' },
                            ],
                        },
                    ],
                },
            ],
        };
        const info = new ViewFilterInfo(initData);
        expect(info.filters[0].filters[0].filters[0].field).toBe('X');
    });
});

describe('ViewSortInfo', () => {
    it('should construct with null initData', () => {
        const info = new ViewSortInfo(null);
        expect(info.field).toBeNull();
        expect(info.direction).toBeNull();
    });

    it('should copy field from initData via copyInitData', () => {
        const info = new ViewSortInfo({ field: 'CreatedAt' });
        expect(info.field).toBe('CreatedAt');
    });

    it('should map dir "asc" to ViewSortDirectionInfo.Asc', () => {
        const info = new ViewSortInfo({ field: 'Name', dir: 'asc' });
        expect(info.direction).toBe(ViewSortDirectionInfo.Asc);
        expect(info.direction).toBe('Asc');
    });

    it('should map dir "desc" to ViewSortDirectionInfo.Desc', () => {
        const info = new ViewSortInfo({ field: 'Name', dir: 'desc' });
        expect(info.direction).toBe(ViewSortDirectionInfo.Desc);
        expect(info.direction).toBe('Desc');
    });

    it('should handle case-insensitive dir with whitespace', () => {
        const info = new ViewSortInfo({ field: 'Name', dir: '  ASC  ' });
        expect(info.direction).toBe('Asc');
    });

    it('should not set direction if dir is not a string', () => {
        // If dir is a number (legacy), the constructor condition (typeof initData.dir == 'string') is false
        const info = new ViewSortInfo({ field: 'Name', dir: 1 });
        // direction remains whatever copyInitData copied, which would be null since 'direction' is not in initData
        // but dir is not mapped to direction, so direction remains null
        expect(info.direction).toBeNull();
    });

    it('should not set direction if dir is absent', () => {
        const info = new ViewSortInfo({ field: 'Name' });
        expect(info.direction).toBeNull();
    });
});

describe('ViewColumnInfo', () => {
    it('should construct with null initData', () => {
        const col = new ViewColumnInfo(null);
        expect(col.ID).toBeNull();
        expect(col.Name).toBeNull();
        expect(col.hidden).toBeNull();
        expect(col.EntityField).toBeNull();
    });

    it('should copy init data properties', () => {
        const col = new ViewColumnInfo({
            ID: 'field-1',
            Name: 'CompanyName',
            DisplayName: 'Company Name',
            hidden: false,
            width: 200,
            orderIndex: 3,
        });
        expect(col.ID).toBe('field-1');
        expect(col.Name).toBe('CompanyName');
        expect(col.DisplayName).toBe('Company Name');
        expect(col.hidden).toBe(false);
        expect(col.width).toBe(200);
        expect(col.orderIndex).toBe(3);
    });

    it('should copy AG Grid-specific properties', () => {
        const col = new ViewColumnInfo({
            Name: 'Col1',
            pinned: 'left',
            flex: 2,
            minWidth: 100,
            maxWidth: 500,
        });
        expect(col.pinned).toBe('left');
        expect(col.flex).toBe(2);
        expect(col.minWidth).toBe(100);
        expect(col.maxWidth).toBe(500);
    });

    it('should copy EntityField reference', () => {
        const mockField = { Name: 'TestField', ID: 'f-1' };
        const col = new ViewColumnInfo({ Name: 'TestField', EntityField: mockField });
        expect(col.EntityField).toBe(mockField);
    });
});

describe('ViewFilterLogicInfo', () => {
    it('should have And and Or constants', () => {
        expect(ViewFilterLogicInfo.And).toBe('And');
        expect(ViewFilterLogicInfo.Or).toBe('Or');
    });
});

describe('ViewSortDirectionInfo', () => {
    it('should have Asc and Desc constants', () => {
        expect(ViewSortDirectionInfo.Asc).toBe('Asc');
        expect(ViewSortDirectionInfo.Desc).toBe('Desc');
    });
});

describe('ViewGridState', () => {
    it('should be constructable with default undefined properties', () => {
        const gs = new ViewGridState();
        expect(gs.sortSettings).toBeUndefined();
        expect(gs.columnSettings).toBeUndefined();
        expect(gs.filter).toBeUndefined();
        expect(gs.aggregates).toBeUndefined();
    });
});

describe('DEFAULT_AGGREGATE_DISPLAY', () => {
    it('should have expected default values', () => {
        expect(DEFAULT_AGGREGATE_DISPLAY.showColumnAggregates).toBe(true);
        expect(DEFAULT_AGGREGATE_DISPLAY.columnPosition).toBe('bottom');
        expect(DEFAULT_AGGREGATE_DISPLAY.showCardAggregates).toBe(true);
        expect(DEFAULT_AGGREGATE_DISPLAY.cardPosition).toBe('right');
        expect(DEFAULT_AGGREGATE_DISPLAY.cardPanelWidth).toBe(280);
        expect(DEFAULT_AGGREGATE_DISPLAY.cardLayout).toBe('vertical');
        expect(DEFAULT_AGGREGATE_DISPLAY.cardGridColumns).toBe(2);
        expect(DEFAULT_AGGREGATE_DISPLAY.cardPanelTitle).toBe('Summary');
        expect(DEFAULT_AGGREGATE_DISPLAY.cardPanelCollapsible).toBe(true);
        expect(DEFAULT_AGGREGATE_DISPLAY.cardPanelStartCollapsed).toBe(false);
    });
});

// ============================================================================
// MJUserViewEntityExtended
// ============================================================================

describe('MJUserViewEntityExtended', () => {
    let view: MJUserViewEntityExtended;

    beforeEach(() => {
        view = createView();
    });

    describe('Delete', () => {
        beforeEach(() => {
            deleteUserView.mockReset();
            view = createView({ IsSaved: true, UserID: 'user-1', ContextCurrentUser: { ID: 'user-1', Type: 'User' } });
        });

        it('waits for the delete before reporting success and clearing cached permissions', async () => {
            let finish!: (deleted: boolean) => void;
            deleteUserView.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
            const options = { SkipEntityAIActions: true };
            const onComplete = vi.fn();
            const pending = view.Delete(options).then(onComplete);
            await Promise.resolve();
            expect(onComplete).not.toHaveBeenCalled();
            expect(deleteUserView).toHaveBeenCalledWith(options);

            // BaseEntity resets the record before a successful Delete resolves.
            Object.assign(view, { IsSaved: false });
            finish(true);
            await pending;
            expect(onComplete).toHaveBeenCalledWith(true);
            expect(view.UserCanDelete).toBe(false);
        });

        it('reports a failed delete to the caller', async () => {
            deleteUserView.mockResolvedValueOnce(false);
            await expect(view.Delete()).resolves.toBe(false);
        });

        it('records a denial without calling the provider', async () => {
            vi.spyOn(view, 'CheckPermissions').mockReturnValue(false);
            await expect(view.Delete()).resolves.toBe(false);
            expect(deleteUserView).not.toHaveBeenCalled();
            expect(view.ResultHistory).toContainEqual(expect.objectContaining({
                Success: false, Message: 'User does not have permission to delete this view',
            }));
        });
    });

    // ----------------------------------------------------------------
    // Filter getter
    // ----------------------------------------------------------------
    describe('Filter', () => {
        it('should return empty array when FilterState is null', () => {
            view.FilterState = null;
            expect(view.Filter).toEqual([]);
        });

        it('should return empty array when FilterState is empty string', () => {
            // empty string is falsy
            view.FilterState = '';
            expect(view.Filter).toEqual([]);
        });

        it('should return a single ViewFilterInfo wrapping the parsed JSON', () => {
            view.FilterState = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'eq', value: 'Test' }],
            });
            const result = view.Filter;
            expect(result).toHaveLength(1);
            expect(result[0]).toBeInstanceOf(ViewFilterInfo);
            expect(result[0].logicOperator).toBe('And');
            expect(result[0].filters).toHaveLength(1);
            expect(result[0].filters[0].field).toBe('Name');
        });

        it('should return a filter with "or" logic', () => {
            view.FilterState = JSON.stringify({
                logic: 'or',
                filters: [
                    { field: 'A', operator: 'eq', value: '1' },
                    { field: 'B', operator: 'eq', value: '2' },
                ],
            });
            const result = view.Filter;
            expect(result[0].logicOperator).toBe('Or');
            expect(result[0].filters).toHaveLength(2);
        });
    });

    // ----------------------------------------------------------------
    // ViewSortInfo getter
    // ----------------------------------------------------------------
    describe('ViewSortInfo', () => {
        it('should return empty array when SortState is null', () => {
            view.SortState = null;
            expect(view.ViewSortInfo).toEqual([]);
        });

        it('should return empty array when SortState is empty string', () => {
            view.SortState = '';
            expect(view.ViewSortInfo).toEqual([]);
        });

        it('should return empty array when SortState is an empty JSON array', () => {
            view.SortState = JSON.stringify([]);
            expect(view.ViewSortInfo).toEqual([]);
        });

        it('should parse sort state into ViewSortInfo objects', () => {
            view.SortState = JSON.stringify([
                { field: 'Name', dir: 'asc' },
                { field: 'CreatedAt', dir: 'desc' },
            ]);
            const result = view.ViewSortInfo;
            expect(result).toHaveLength(2);
            expect(result[0]).toBeInstanceOf(ViewSortInfo);
            expect(result[0].field).toBe('Name');
            expect(result[0].direction).toBe('Asc');
            expect(result[1].field).toBe('CreatedAt');
            expect(result[1].direction).toBe('Desc');
        });
    });

    // ----------------------------------------------------------------
    // OrderByClause getter
    // ----------------------------------------------------------------
    describe('OrderByClause', () => {
        it('should return empty string when no sort state', () => {
            view.SortState = null;
            expect(view.OrderByClause).toBe('');
        });

        it('should return field name only for asc direction', () => {
            view.SortState = JSON.stringify([{ field: 'Name', dir: 'asc' }]);
            expect(view.OrderByClause).toBe('Name');
        });

        it('should append DESC for desc direction', () => {
            view.SortState = JSON.stringify([{ field: 'CreatedAt', dir: 'desc' }]);
            expect(view.OrderByClause).toBe('CreatedAt DESC');
        });

        it('should join multiple sort fields with commas', () => {
            view.SortState = JSON.stringify([
                { field: 'Name', dir: 'asc' },
                { field: 'CreatedAt', dir: 'desc' },
                { field: 'ID', dir: 'asc' },
            ]);
            expect(view.OrderByClause).toBe('Name, CreatedAt DESC, ID');
        });

        it('should handle legacy numeric direction 1 (asc)', () => {
            // When direction is a number (from legacy data), it goes through
            // the ViewSortInfo constructor but dir is a number, so direction stays null.
            // Then OrderByClause checks typeof s.direction === 'string' -- it's null, not a string.
            // Then checks s.direction === 1 -- null !== 1
            // So dir becomes '' and desc is false, so no DESC appended
            // But wait -- let's trace: ViewSortInfo constructor has dir: 1 (number, not string)
            // so the `if (initData.dir && typeof initData.dir == 'string')` is false.
            // direction remains null from the class default.
            // Then in OrderByClause, s.direction is null:
            //   typeof null === 'object', not 'string', so first branch skipped
            //   null === 1 is false
            //   null === 2 is false
            //   dir = ''
            //   desc = false
            //   result = field with no DESC
            //
            // BUT the SortState directly contains direction, not dir. Let me re-read the code.
            // Actually, copyInitData copies ALL properties from initData to the object.
            // So if initData is { field: 'Name', direction: 1 }, direction gets set to 1.
            // But if initData is { field: 'Name', dir: 1 }, then dir gets copied as a property
            // and the constructor condition typeof initData.dir == 'string' is false.
            // direction stays null because 'direction' was not in initData.
            //
            // The legacy data might have { field: 'Name', direction: 1 } - direction is copied directly.
            // Let's test that path:
            view.SortState = JSON.stringify([{ field: 'Name', direction: 1 }]);
            const result = view.OrderByClause;
            // direction = 1 (copied via copyInitData), typeof 1 !== 'string', 1 === 1 -> dir = 'asc'
            expect(result).toBe('Name');
        });

        it('should handle legacy numeric direction 2 (desc)', () => {
            view.SortState = JSON.stringify([{ field: 'Name', direction: 2 }]);
            const result = view.OrderByClause;
            // direction = 2, typeof 2 !== 'string', 2 !== 1, 2 === 2 -> dir = 'desc'
            expect(result).toBe('Name DESC');
        });

        it('should handle direction as string "Asc" from ViewSortInfo', () => {
            view.SortState = JSON.stringify([{ field: 'Name', dir: 'asc' }]);
            // ViewSortInfo maps dir 'asc' -> direction = 'Asc'
            // OrderByClause: typeof 'Asc' === 'string' -> dir = 'asc'
            // desc = 'asc' === 'desc' -> false
            expect(view.OrderByClause).toBe('Name');
        });

        it('should handle direction as string "Desc" from ViewSortInfo', () => {
            view.SortState = JSON.stringify([{ field: 'Name', dir: 'desc' }]);
            // ViewSortInfo maps dir 'desc' -> direction = 'Desc'
            // OrderByClause: typeof 'Desc' === 'string' -> dir = 'desc'
            // desc = 'desc' === 'desc' -> true -> append ' DESC'
            expect(view.OrderByClause).toBe('Name DESC');
        });

        it('should handle unknown numeric direction as asc (no DESC)', () => {
            // direction = 99 - not 1 or 2, so dir = '', desc = false
            view.SortState = JSON.stringify([{ field: 'Name', direction: 99 }]);
            expect(view.OrderByClause).toBe('Name');
        });

        // GridState.sortSettings fallback tests
        it('should fall back to GridState.sortSettings when SortState is empty', () => {
            view.SortState = null;
            view.GridState = JSON.stringify({
                sortSettings: [{ field: 'Name', dir: 'asc' }],
                columnSettings: []
            });
            expect(view.OrderByClause).toBe('Name');
        });

        it('should fall back to GridState.sortSettings desc when SortState is empty', () => {
            view.SortState = null;
            view.GridState = JSON.stringify({
                sortSettings: [{ field: 'CreatedAt', dir: 'desc' }],
                columnSettings: []
            });
            expect(view.OrderByClause).toBe('CreatedAt DESC');
        });

        it('should handle multiple sort fields from GridState.sortSettings', () => {
            view.SortState = null;
            view.GridState = JSON.stringify({
                sortSettings: [
                    { field: 'Name', dir: 'asc' },
                    { field: 'CreatedAt', dir: 'desc' }
                ],
                columnSettings: []
            });
            expect(view.OrderByClause).toBe('Name, CreatedAt DESC');
        });

        it('should prefer SortState over GridState.sortSettings', () => {
            view.SortState = JSON.stringify([{ field: 'Name', dir: 'asc' }]);
            view.GridState = JSON.stringify({
                sortSettings: [{ field: 'CreatedAt', dir: 'desc' }],
                columnSettings: []
            });
            // SortState takes priority
            expect(view.OrderByClause).toBe('Name');
        });

        it('should return empty string when GridState has no sortSettings', () => {
            view.SortState = null;
            view.GridState = JSON.stringify({ columnSettings: [] });
            expect(view.OrderByClause).toBe('');
        });

        it('should return empty string when GridState is invalid JSON', () => {
            view.SortState = null;
            view.GridState = 'not valid json';
            expect(view.OrderByClause).toBe('');
        });

        it('should return empty string when GridState is null and SortState is null', () => {
            view.SortState = null;
            view.GridState = null;
            expect(view.OrderByClause).toBe('');
        });
    });

    // ----------------------------------------------------------------
    // ParsedDisplayState getter
    // ----------------------------------------------------------------
    describe('ParsedDisplayState', () => {
        it('should return null when DisplayState is null', () => {
            view.DisplayState = null;
            expect(view.ParsedDisplayState).toBeNull();
        });

        it('should return null when DisplayState is empty string', () => {
            view.DisplayState = '';
            expect(view.ParsedDisplayState).toBeNull();
        });

        it('should return parsed object for valid JSON', () => {
            const state: ViewDisplayState = { defaultMode: 'timeline' };
            view.DisplayState = JSON.stringify(state);
            expect(view.ParsedDisplayState).toEqual(state);
        });

        it('should return null for invalid JSON', () => {
            view.DisplayState = '{not-valid-json';
            // The console.warn is expected here
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            expect(view.ParsedDisplayState).toBeNull();
            expect(warnSpy).toHaveBeenCalled();
            warnSpy.mockRestore();
        });

        it('should preserve all fields in the display state', () => {
            const state: ViewDisplayState = {
                defaultMode: 'cards',
                enabledModes: { grid: true, cards: true, timeline: false },
                timeline: { dateFieldName: 'CreatedAt', segmentGrouping: 'month' },
                cards: { cardSize: 'large' },
                grid: { rowHeight: 'compact' },
            };
            view.DisplayState = JSON.stringify(state);
            expect(view.ParsedDisplayState).toEqual(state);
        });
    });

    // ----------------------------------------------------------------
    // setDisplayState
    // ----------------------------------------------------------------
    describe('setDisplayState', () => {
        it('should serialize ViewDisplayState to JSON and set DisplayState', () => {
            const state: ViewDisplayState = { defaultMode: 'cards' };
            view.setDisplayState(state);
            expect(view.DisplayState).toBe(JSON.stringify(state));
        });

        it('should overwrite existing DisplayState', () => {
            view.DisplayState = JSON.stringify({ defaultMode: 'grid' });
            const newState: ViewDisplayState = { defaultMode: 'timeline' };
            view.setDisplayState(newState);
            expect(JSON.parse(view.DisplayState as string).defaultMode).toBe('timeline');
        });
    });

    // ----------------------------------------------------------------
    // DefaultViewMode getter
    // ----------------------------------------------------------------
    describe('DefaultViewMode', () => {
        it('should return "grid" when DisplayState is null', () => {
            view.DisplayState = null;
            expect(view.DefaultViewMode).toBe('grid');
        });

        it('should return "grid" when DisplayState has no defaultMode', () => {
            view.DisplayState = JSON.stringify({});
            expect(view.DefaultViewMode).toBe('grid');
        });

        it('should return the stored defaultMode', () => {
            view.DisplayState = JSON.stringify({ defaultMode: 'timeline' });
            expect(view.DefaultViewMode).toBe('timeline');
        });

        it('should return "cards" when that is the defaultMode', () => {
            view.DisplayState = JSON.stringify({ defaultMode: 'cards' });
            expect(view.DefaultViewMode).toBe('cards');
        });
    });

    // ----------------------------------------------------------------
    // TimelineConfig getter
    // ----------------------------------------------------------------
    describe('TimelineConfig', () => {
        it('should return null when DisplayState is null', () => {
            view.DisplayState = null;
            expect(view.TimelineConfig).toBeNull();
        });

        it('should return null when DisplayState has no timeline', () => {
            view.DisplayState = JSON.stringify({ defaultMode: 'grid' });
            expect(view.TimelineConfig).toBeNull();
        });

        it('should return timeline config when present', () => {
            const timeline: ViewTimelineState = {
                dateFieldName: 'CreatedAt',
                segmentGrouping: 'month',
                sortOrder: 'desc',
            };
            view.DisplayState = JSON.stringify({ defaultMode: 'timeline', timeline });
            expect(view.TimelineConfig).toEqual(timeline);
        });
    });

    // ----------------------------------------------------------------
    // setTimelineConfig
    // ----------------------------------------------------------------
    describe('setTimelineConfig', () => {
        it('should create DisplayState when it does not exist', () => {
            view.DisplayState = null;
            const config: ViewTimelineState = {
                dateFieldName: 'UpdatedAt',
                segmentGrouping: 'year',
            };
            view.setTimelineConfig(config);
            const parsed = JSON.parse(view.DisplayState as string);
            expect(parsed.defaultMode).toBe('grid');
            expect(parsed.timeline).toEqual(config);
        });

        it('should preserve existing DisplayState and add timeline', () => {
            view.DisplayState = JSON.stringify({
                defaultMode: 'cards',
                enabledModes: { grid: true },
            });
            const config: ViewTimelineState = { dateFieldName: 'StartDate' };
            view.setTimelineConfig(config);
            const parsed = JSON.parse(view.DisplayState as string);
            expect(parsed.defaultMode).toBe('cards');
            expect(parsed.enabledModes).toEqual({ grid: true });
            expect(parsed.timeline).toEqual(config);
        });

        it('should overwrite existing timeline config', () => {
            view.DisplayState = JSON.stringify({
                defaultMode: 'timeline',
                timeline: { dateFieldName: 'OldField' },
            });
            const config: ViewTimelineState = { dateFieldName: 'NewField', sortOrder: 'asc' };
            view.setTimelineConfig(config);
            const parsed = JSON.parse(view.DisplayState as string);
            expect(parsed.timeline.dateFieldName).toBe('NewField');
            expect(parsed.timeline.sortOrder).toBe('asc');
        });
    });

    // ----------------------------------------------------------------
    // AlternateBaseView getter & setter
    // ----------------------------------------------------------------
    describe('AlternateBaseView', () => {
        it('should return null when DisplayState is null or has no alternateBaseView', () => {
            view.DisplayState = null;
            expect(view.AlternateBaseView).toBeNull();
            view.DisplayState = JSON.stringify({ defaultMode: 'grid' });
            expect(view.AlternateBaseView).toBeNull();
        });

        it('should set and clear alternateBaseView in DisplayState while preserving other fields', () => {
            view.DisplayState = JSON.stringify({ defaultMode: 'cards', enabledModes: { grid: true } });
            view.AlternateBaseView = '  Active  ';
            expect(view.AlternateBaseView).toBe('Active');
            const parsed = JSON.parse(view.DisplayState as string);
            expect(parsed.defaultMode).toBe('cards');
            expect(parsed.alternateBaseView).toBe('Active');

            view.AlternateBaseView = null;
            expect(view.AlternateBaseView).toBeNull();
            expect(JSON.parse(view.DisplayState as string).alternateBaseView).toBeUndefined();
        });
    });

    // ----------------------------------------------------------------
    // isViewModeEnabled
    // ----------------------------------------------------------------
    describe('isViewModeEnabled', () => {
        it('should return true when DisplayState is null (all modes enabled by default)', () => {
            view.DisplayState = null;
            expect(view.isViewModeEnabled('grid')).toBe(true);
            expect(view.isViewModeEnabled('cards')).toBe(true);
            expect(view.isViewModeEnabled('timeline')).toBe(true);
        });

        it('should return true when enabledModes is not defined', () => {
            view.DisplayState = JSON.stringify({ defaultMode: 'grid' });
            expect(view.isViewModeEnabled('timeline')).toBe(true);
        });

        it('should return true when mode is explicitly enabled', () => {
            view.DisplayState = JSON.stringify({
                defaultMode: 'grid',
                enabledModes: { grid: true, cards: true },
            });
            expect(view.isViewModeEnabled('grid')).toBe(true);
            expect(view.isViewModeEnabled('cards')).toBe(true);
        });

        it('should return false only when mode is explicitly set to false', () => {
            view.DisplayState = JSON.stringify({
                defaultMode: 'grid',
                enabledModes: { grid: true, cards: false, timeline: false },
            });
            expect(view.isViewModeEnabled('grid')).toBe(true);
            expect(view.isViewModeEnabled('cards')).toBe(false);
            expect(view.isViewModeEnabled('timeline')).toBe(false);
        });

        it('should return true when mode is not mentioned in enabledModes', () => {
            view.DisplayState = JSON.stringify({
                defaultMode: 'grid',
                enabledModes: { grid: true },
            });
            // 'timeline' is not in enabledModes, so enabledModes['timeline'] is undefined, !== false
            expect(view.isViewModeEnabled('timeline')).toBe(true);
        });
    });

    // ----------------------------------------------------------------
    // getDefaultTimelineDateField
    // ----------------------------------------------------------------
    describe('getDefaultTimelineDateField', () => {
        it('should return null when _ViewEntityInfo is null', () => {
            // _ViewEntityInfo defaults to null
            expect(view.getDefaultTimelineDateField()).toBeNull();
        });

        it('should return null when there are no date fields', () => {
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = makeMockEntityInfo([
                { Name: 'ID', NeedsQuotes: true, TSType: 'String' },
                { Name: 'Count', NeedsQuotes: false, TSType: 'Number' },
            ]);
            expect(view.getDefaultTimelineDateField()).toBeNull();
        });

        it('should return DefaultInView date field with lowest Sequence (priority 1)', () => {
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = makeMockEntityInfo([
                { Name: 'UpdatedAt', NeedsQuotes: true, TSType: 'Date', DefaultInView: true, Sequence: 10 },
                { Name: 'CreatedAt', NeedsQuotes: true, TSType: 'Date', DefaultInView: true, Sequence: 5 },
                { Name: 'ArchivedAt', NeedsQuotes: true, TSType: 'Date', DefaultInView: false, Sequence: 1 },
            ]);
            // Priority 1: DefaultInView date fields sorted by Sequence -> CreatedAt (5) < UpdatedAt (10)
            expect(view.getDefaultTimelineDateField()).toBe('CreatedAt');
        });

        it('should fall back to any date field by Sequence when no DefaultInView date fields exist (priority 2)', () => {
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = makeMockEntityInfo([
                { Name: 'ID', NeedsQuotes: true, TSType: 'String', Sequence: 1 },
                { Name: 'EndDate', NeedsQuotes: true, TSType: 'Date', DefaultInView: false, Sequence: 20 },
                { Name: 'StartDate', NeedsQuotes: true, TSType: 'Date', DefaultInView: false, Sequence: 10 },
            ]);
            // No DefaultInView date fields, so priority 2: all date fields sorted by Sequence -> StartDate (10)
            expect(view.getDefaultTimelineDateField()).toBe('StartDate');
        });

        it('should prefer DefaultInView date field even with higher Sequence over non-DefaultInView', () => {
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = makeMockEntityInfo([
                { Name: 'EarlyDate', NeedsQuotes: true, TSType: 'Date', DefaultInView: false, Sequence: 1 },
                { Name: 'LateDate', NeedsQuotes: true, TSType: 'Date', DefaultInView: true, Sequence: 100 },
            ]);
            // Priority 1 finds LateDate as DefaultInView, even though EarlyDate has lower Sequence
            expect(view.getDefaultTimelineDateField()).toBe('LateDate');
        });
    });

    // ----------------------------------------------------------------
    // getAvailableDateFields
    // ----------------------------------------------------------------
    describe('getAvailableDateFields', () => {
        it('should return empty array when _ViewEntityInfo is null', () => {
            expect(view.getAvailableDateFields()).toEqual([]);
        });

        it('should return empty array when no date fields exist', () => {
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = makeMockEntityInfo([
                { Name: 'ID', NeedsQuotes: true, TSType: 'String', Sequence: 1 },
                { Name: 'Count', NeedsQuotes: false, TSType: 'Number', Sequence: 2 },
            ]);
            expect(view.getAvailableDateFields()).toEqual([]);
        });

        it('should return date fields sorted by Sequence', () => {
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = makeMockEntityInfo([
                { Name: 'ID', NeedsQuotes: true, TSType: 'String', Sequence: 1 },
                { Name: 'EndDate', NeedsQuotes: true, TSType: 'Date', Sequence: 30 },
                { Name: 'StartDate', NeedsQuotes: true, TSType: 'Date', Sequence: 10 },
                { Name: 'MiddleDate', NeedsQuotes: true, TSType: 'Date', Sequence: 20 },
            ]);
            const result = view.getAvailableDateFields();
            expect(result).toHaveLength(3);
            expect(result[0].Name).toBe('StartDate');
            expect(result[1].Name).toBe('MiddleDate');
            expect(result[2].Name).toBe('EndDate');
        });
    });

    // ----------------------------------------------------------------
    // GenerateWhereClause (protected) - accessed via test subclass
    // ----------------------------------------------------------------
    describe('GenerateWhereClause', () => {
        // Use a test subclass to access the protected method
        class TestableView extends MJUserViewEntityExtended {
            public TestGenerateWhereClause(filterState: string, entityInfo: Record<string, unknown>): string {
                return this.GenerateWhereClause(filterState, entityInfo as unknown as never);
            }
        }

        let testView: TestableView;

        const standardFields: MockField[] = [
            { Name: 'Name', NeedsQuotes: true, TSType: 'String' },
            { Name: 'TotalRevenue', NeedsQuotes: false, TSType: 'Number' },
            { Name: 'NumberEmployees', NeedsQuotes: false, TSType: 'Number' },
            { Name: 'City', NeedsQuotes: true, TSType: 'String' },
            { Name: 'IsActive', NeedsQuotes: false, TSType: 'Boolean' },
            { Name: 'CreatedAt', NeedsQuotes: true, TSType: 'Date' },
            { Name: 'ActivityCount', NeedsQuotes: false, TSType: 'Number' },
        ];

        let entityInfo: Record<string, unknown>;

        beforeEach(() => {
            testView = bare(TestableView);
            entityInfo = makeMockEntityInfo(standardFields);
        });

        // --- eq operator ---
        it('should generate = clause for eq operator with string field', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'eq', value: 'TestCo' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([Name] = 'TestCo')");
        });

        it('should generate = clause for eq operator with numeric field (no quotes)', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'TotalRevenue', operator: 'eq', value: '50000' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([TotalRevenue] = 50000)');
        });

        // --- neq operator ---
        it('should generate <> clause for neq operator', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'City', operator: 'neq', value: 'Chicago' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([City] <> 'Chicago')");
        });

        // --- gt operator ---
        it('should generate > clause for gt operator', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'TotalRevenue', operator: 'gt', value: '10000000' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([TotalRevenue] > 10000000)');
        });

        // --- gte operator ---
        it('should generate >= clause for gte operator', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'NumberEmployees', operator: 'gte', value: '25' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([NumberEmployees] >= 25)');
        });

        // --- lt operator ---
        it('should generate < clause for lt operator', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'ActivityCount', operator: 'lt', value: '5' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([ActivityCount] < 5)');
        });

        // --- lte operator ---
        it('should generate <= clause for lte operator', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'ActivityCount', operator: 'lte', value: '10' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([ActivityCount] <= 10)');
        });

        // --- startswith operator ---
        it('should generate LIKE with trailing % for startswith', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'startswith', value: 'A' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([Name] LIKE 'A%')");
        });

        // --- endswith operator ---
        it('should generate LIKE with leading % for endswith', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'endswith', value: 'Corp' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([Name] LIKE '%Corp')");
        });

        // --- contains operator ---
        it('should generate LIKE with surrounding % for contains', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'City', operator: 'contains', value: 'ica' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([City] LIKE '%ica%')");
        });

        // --- doesnotcontain operator ---
        it('should generate NOT LIKE for doesnotcontain', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'City', operator: 'doesnotcontain', value: 'test' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([City] NOT LIKE '%test%')");
        });

        // --- isnull operator ---
        it('should generate IS NULL for isnull', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'City', operator: 'isnull', value: null }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([City] IS NULL)');
        });

        // --- isempty operator ---
        it('should generate IS NULL OR = empty string for isempty on string fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'isempty', value: '' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([Name] IS NULL OR [Name] = '')");
        });

        // --- isnotnull operator ---
        it('should generate IS NOT NULL for isnotnull', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'City', operator: 'isnotnull', value: null }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([City] IS NOT NULL)');
        });

        // --- isnotempty operator ---
        it('should generate IS NOT NULL AND <> empty string for isnotempty on string fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'isnotempty', value: '' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([Name] IS NOT NULL AND [Name] <> '')");
        });

        // --- Boolean value conversion ---
        it('should convert boolean true to 1 for Boolean fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'IsActive', operator: 'eq', value: true }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([IsActive] = 1)');
        });

        it('should convert boolean false to 0 for Boolean fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'IsActive', operator: 'eq', value: false }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([IsActive] = 0)');
        });

        it('should convert string "true" to 1 for Boolean fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'IsActive', operator: 'eq', value: 'true' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([IsActive] = 1)');
        });

        it('should convert string "false" to 0 for Boolean fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'IsActive', operator: 'eq', value: 'false' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([IsActive] = 0)');
        });

        it('should convert null/falsy to 0 for Boolean fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'IsActive', operator: 'eq', value: null }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([IsActive] = 0)');
        });

        // --- AND logic ---
        it('should join multiple filters with AND', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [
                    { field: 'City', operator: 'eq', value: 'Chicago' },
                    { field: 'ActivityCount', operator: 'gte', value: '5' },
                ],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe(
                "([City] = 'Chicago') AND ([ActivityCount] >= 5)"
            );
        });

        // --- OR logic ---
        it('should join multiple filters with OR', () => {
            const fs = JSON.stringify({
                logic: 'or',
                filters: [
                    { field: 'Name', operator: 'startswith', value: 'A' },
                    { field: 'Name', operator: 'startswith', value: 'B' },
                ],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe(
                "([Name] LIKE 'A%') OR ([Name] LIKE 'B%')"
            );
        });

        // --- Nested filter groups ---
        it('should handle nested filter groups with parentheses', () => {
            const fs = JSON.stringify({
                logic: 'or',
                filters: [
                    { field: 'Name', operator: 'startswith', value: 'A' },
                    {
                        logic: 'and',
                        filters: [
                            { field: 'City', operator: 'eq', value: 'Chicago' },
                            { field: 'ActivityCount', operator: 'gte', value: '5' },
                        ],
                    },
                ],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe(
                "([Name] LIKE 'A%') OR (([City] = 'Chicago') AND ([ActivityCount] >= 5))"
            );
        });

        // --- Complex multi-level nesting (from the JSDoc example) ---
        it('should handle the complex filter state from the JSDoc example', () => {
            const fs = JSON.stringify({
                logic: 'or',
                filters: [
                    { field: 'Name', operator: 'startswith', value: 'A' },
                    {
                        logic: 'or',
                        filters: [
                            { field: 'TotalRevenue', operator: 'gt', value: '10000000' },
                            { field: 'NumberEmployees', operator: 'gte', value: '25' },
                            {
                                logic: 'and',
                                filters: [
                                    { field: 'City', operator: 'eq', value: 'Chicago' },
                                    { field: 'ActivityCount', operator: 'gte', value: '5' },
                                ],
                            },
                        ],
                    },
                    { field: 'CreatedAt', operator: 'gte', value: '2023-01-01T06:00:00.000Z' },
                ],
            });
            const result = testView.TestGenerateWhereClause(fs, entityInfo);
            expect(result).toBe(
                "([Name] LIKE 'A%') OR " +
                '(([TotalRevenue] > 10000000) OR ([NumberEmployees] >= 25) OR ' +
                "(([City] = 'Chicago') AND ([ActivityCount] >= 5))) OR " +
                "([CreatedAt] >= '2023-01-01T06:00:00.000Z')"
            );
        });

        // --- Date values with quotes ---
        it('should wrap date values in quotes', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'CreatedAt', operator: 'gte', value: '2024-01-01' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe(
                "([CreatedAt] >= '2024-01-01')"
            );
        });

        // --- Single filter ---
        it('should handle a single filter without extra logic operators', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'TotalRevenue', operator: 'gt', value: '100' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('([TotalRevenue] > 100)');
        });

        // --- Field not found ---
        it('should throw error when field is not found in entity', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'NonExistentField', operator: 'eq', value: 'x' }],
            });
            expect(() => testView.TestGenerateWhereClause(fs, entityInfo)).toThrow(
                'Unable to find field NonExistentField in entity MJTestEntity'
            );
        });

        // --- Case-insensitive field name matching ---
        it('should match field names case-insensitively and emit the canonical entity field name', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'name', operator: 'eq', value: 'Test' }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([Name] = 'Test')");
        });

        // --- Phase 0: Escaping and SQL injection hardening ---
        it("should escape single quotes in string values (e.g. O'Brien)", () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'eq', value: "O'Brien" }],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe("([Name] = 'O''Brien')");
        });

        it('should neutralize SQL injection attempts in string filter values and LIKE patterns', () => {
            const eqInjection = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'eq', value: "x') OR 1=1 --" }],
            });
            expect(testView.TestGenerateWhereClause(eqInjection, entityInfo)).toBe("([Name] = 'x'') OR 1=1 --')");

            const likeWildcardAndQuote = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'contains', value: "50%_O'Brien[1]" }],
            });
            expect(testView.TestGenerateWhereClause(likeWildcardAndQuote, entityInfo)).toBe(
                "([Name] LIKE '%50[%][_]O''Brien[[]1]%')"
            );
        });

        it('should reject non-numeric payloads on Number fields instead of interpolating raw text', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'TotalRevenue', operator: 'gt', value: '100 OR 1=1' }],
            });
            expect(() => testView.TestGenerateWhereClause(fs, entityInfo)).toThrow(
                /Invalid numeric filter value/
            );
        });

        it('should reject invalid date strings on Date fields', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [{ field: 'CreatedAt', operator: 'gte', value: "not-a-date' OR 1=1 --" }],
            });
            expect(() => testView.TestGenerateWhereClause(fs, entityInfo)).toThrow(
                /Invalid date string filter value/
            );
        });

        it('should compile in, notin, and between operators', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [
                    { field: 'City', operator: 'in', value: ['Chicago', "O'Fallon"] },
                    { field: 'ActivityCount', operator: 'between', value: [5, 20] },
                ],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe(
                "([City] IN ('Chicago', 'O''Fallon')) AND ([ActivityCount] BETWEEN 5 AND 20)"
            );
        });

        // --- Empty filters array ---
        it('should return empty string for empty filters array', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe('');
        });

        // --- Deeply nested groups ---
        it('should handle three levels of nesting', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [
                    {
                        logic: 'or',
                        filters: [
                            {
                                logic: 'and',
                                filters: [
                                    { field: 'Name', operator: 'eq', value: 'X' },
                                    { field: 'City', operator: 'eq', value: 'Y' },
                                ],
                            },
                            { field: 'TotalRevenue', operator: 'gt', value: '100' },
                        ],
                    },
                ],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe(
                "((([Name] = 'X') AND ([City] = 'Y')) OR ([TotalRevenue] > 100))"
            );
        });

        // --- Nested group surrounded by parentheses at top level ---
        it('should wrap nested groups in parentheses within the parent', () => {
            const fs = JSON.stringify({
                logic: 'and',
                filters: [
                    { field: 'Name', operator: 'eq', value: 'A' },
                    {
                        logic: 'or',
                        filters: [
                            { field: 'City', operator: 'eq', value: 'X' },
                            { field: 'City', operator: 'eq', value: 'Y' },
                        ],
                    },
                ],
            });
            expect(testView.TestGenerateWhereClause(fs, entityInfo)).toBe(
                "([Name] = 'A') AND (([City] = 'X') OR ([City] = 'Y'))"
            );
        });
    });

    // ----------------------------------------------------------------
    // Columns getter
    // ----------------------------------------------------------------
    describe('Columns', () => {
        it('should return empty array when GridState is null', () => {
            view.GridState = null;
            expect(view.Columns).toEqual([]);
        });

        it('should return empty array when GridState is empty string', () => {
            view.GridState = '';
            expect(view.Columns).toEqual([]);
        });

        it('should return empty array when GridState has no columnSettings', () => {
            view.GridState = JSON.stringify({});
            expect(view.Columns).toEqual([]);
        });

        it('should parse columns and attach EntityField reference', () => {
            const mockField = { Name: 'CompanyName', TSType: 'String', ID: 'f-1' };
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = {
                Fields: [mockField],
            };
            view.GridState = JSON.stringify({
                columnSettings: [
                    { Name: 'CompanyName', DisplayName: 'Company Name', hidden: false, width: 200 },
                ],
            });
            const cols = view.Columns;
            expect(cols).toHaveLength(1);
            expect(cols[0]).toBeInstanceOf(ViewColumnInfo);
            expect(cols[0].Name).toBe('CompanyName');
            expect(cols[0].EntityField).toBe(mockField);
        });

        it('should handle null column settings gracefully', () => {
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = { Fields: [] };
            view.GridState = JSON.stringify({
                columnSettings: [null, { Name: 'Test', DisplayName: 'Test' }],
            });
            const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
            const cols = view.Columns;
            // The null entry causes a console.log and returns undefined in the map
            expect(logSpy).toHaveBeenCalled();
            // The non-null entry should still be mapped, but EntityField won't match
            // We expect 2 entries in the map result (one undefined from null, one ViewColumnInfo)
            expect(cols).toHaveLength(2);
            logSpy.mockRestore();
        });

        it('should match field names case-insensitively', () => {
            const mockField = { Name: 'CompanyName', TSType: 'String', ID: 'f-1' };
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = {
                Fields: [mockField],
            };
            view.GridState = JSON.stringify({
                columnSettings: [
                    { Name: 'companyname', DisplayName: 'Company Name' },
                ],
            });
            const cols = view.Columns;
            expect(cols[0].EntityField).toBe(mockField);
        });
    });

    // ----------------------------------------------------------------
    // ViewEntityInfo getter
    // ----------------------------------------------------------------
    describe('ViewEntityInfo', () => {
        it('uses the provider bound to each saved view without enumerating metadata', async () => {
            const id = '8086A525-1F19-4CD3-8444-498AB760E601';
            for (const name of ['First provider', 'Second provider']) {
                const info = { ID: id, Name: name };
                const EntityByID = vi.fn((key: string) => key.toUpperCase() === id ? info : undefined);
                const provider = {
                    EntityByID,
                    get Entities(): never { throw new Error('Unexpected metadata scan'); }
                };
                const item = createView({ ProviderToUse: provider, EntityID: id.toLowerCase() });
                expect(item.ViewEntityInfo).toBe(info);
                expect(item.ViewEntityInfo).toBe(info);
                expect(EntityByID).toHaveBeenCalledTimes(1);
                expect(await item.LoadFromData({ EntityID: id })).toBe(true);
                expect(await item.Load('saved-view')).toBe(true);
                expect(EntityByID).toHaveBeenCalledTimes(3);
                expect(item.ViewEntityInfo).toBe(info);
                await expect(item.LoadFromData({ EntityID: 'missing' })).rejects.toThrow('Unable to find entity info for entity ID: missing');
            }
        });

        it('falls back to case-insensitive search when there is no provider index', async () => {
            const info = { ID: 'AbC', Name: 'Local entity' };
            const item = createView({ ProviderToUse: { Entities: [info] } });
            expect(await item.LoadFromData({ EntityID: 'aBc' })).toBe(true);
            expect(item.ViewEntityInfo).toBe(info);
            await expect(item.LoadFromData({ EntityID: 'no-match' })).rejects.toThrow('Unable to find entity info');
        });

        it('should return null by default', () => {
            expect(view.ViewEntityInfo).toBeNull();
        });

        it('should return the set _ViewEntityInfo', () => {
            const mockEntity = { Name: 'Test', ID: 'e-1', Fields: [] };
            (view as unknown as Record<string, unknown>)['_ViewEntityInfo'] = mockEntity;
            expect(view.ViewEntityInfo).toBe(mockEntity);
        });
    });
});

// ============================================================================
// UserCanView — resource-type resolution (regression for the .Name vs .Entity bug)
// ============================================================================
//
// CalculateUserCanView()'s non-owner branch resolves the "User Views" resource type to look
// up the caller's permission level. The seeded ResourceType has Name 'User Views' and Entity
// 'MJ: User Views'. The pre-fix code matched rt.Name === 'MJ: User Views', never found the
// row, and threw — which propagated out of UserViewEngine.GetAccessibleViewsForEntity()'s
// `.filter(v => v.UserCanView)` and emptied the whole view selector. These specs pin the
// corrected behavior: resolve via .Entity (through ViewResourceTypeID), never throw, and honor
// ContextCurrentUser like UserCanEdit/UserCanDelete.
describe('MJUserViewEntityExtended - UserCanView resource-type resolution', () => {
    const engine = ResourcePermissionEngine.Instance as unknown as {
        ResourceTypes: Array<{ ID: string; Name: string; Entity: string }>;
        GetUserResourcePermissionLevel: ReturnType<typeof vi.fn>;
    };

    // Seeded like production: unprefixed Name, 'MJ: ' prefix lives on Entity.
    const USER_VIEWS_RT = { ID: 'rt-user-views', Name: 'User Views', Entity: 'MJ: User Views' };

    function makeView(opts: { userID: string; currentUserID: string; contextUserID?: string }): MJUserViewEntityExtended {
        const view = bare(MJUserViewEntityExtended);
        const props = view as unknown as Record<string, unknown>;
        props['ID'] = 'view-1';
        props['UserID'] = opts.userID;
        props['IsSaved'] = true;
        // BaseEntity.ProviderToUse is stubbed by the mock — supply a provider with a CurrentUser.
        props['ProviderToUse'] = { CurrentUser: { ID: opts.currentUserID, Type: 'User' } };
        if (opts.contextUserID) {
            props['ContextCurrentUser'] = { ID: opts.contextUserID, Type: 'User' };
        }
        return view;
    }

    beforeEach(() => {
        engine.ResourceTypes = [USER_VIEWS_RT];
        engine.GetUserResourcePermissionLevel.mockReset();
    });

    afterEach(() => {
        // Restore the module-level defaults so we don't bleed into other suites.
        engine.ResourceTypes = [];
        engine.GetUserResourcePermissionLevel.mockReset();
    });

    it('returns true for the owner without consulting resource permissions', () => {
        const view = makeView({ userID: 'user-1', currentUserID: 'user-1' });
        expect(view.UserCanView).toBe(true);
        expect(engine.GetUserResourcePermissionLevel).not.toHaveBeenCalled();
    });

    it('resolves the resource type by .Entity (not .Name) and grants a non-owner access when a permission level exists', () => {
        engine.GetUserResourcePermissionLevel.mockReturnValue('View');
        const view = makeView({ userID: 'owner-x', currentUserID: 'user-1' });

        // Regression: the old rt.Name === 'MJ: User Views' lookup threw against this seeding.
        expect(view.UserCanView).toBe(true);
        expect(engine.GetUserResourcePermissionLevel).toHaveBeenCalledWith('rt-user-views', 'view-1', { ID: 'user-1', Type: 'User' });
    });

    it('denies a non-owner when no permission level exists — and does not throw', () => {
        engine.GetUserResourcePermissionLevel.mockReturnValue(null);
        const view = makeView({ userID: 'owner-x', currentUserID: 'user-1' });
        expect(() => view.UserCanView).not.toThrow();
        expect(view.UserCanView).toBe(false);
    });

    it('evaluates ownership against ContextCurrentUser when set (server-side precedence)', () => {
        // Context user IS the owner → owner short-circuit, no perm lookup, even though the global user differs.
        const view = makeView({ userID: 'ctx-user', currentUserID: 'global-user', contextUserID: 'ctx-user' });
        expect(view.UserCanView).toBe(true);
        expect(engine.GetUserResourcePermissionLevel).not.toHaveBeenCalled();
    });

    it('uses ContextCurrentUser for the permission check when the context user is not the owner', () => {
        engine.GetUserResourcePermissionLevel.mockReturnValue('Edit');
        const view = makeView({ userID: 'owner-x', currentUserID: 'global-user', contextUserID: 'ctx-user' });
        expect(view.UserCanView).toBe(true);
        expect(engine.GetUserResourcePermissionLevel).toHaveBeenCalledWith('rt-user-views', 'view-1', { ID: 'ctx-user', Type: 'User' });
    });
});

// ============================================================================
// Save() / UpdateWhereClause() — WhereClause regeneration on new vs. existing records
//
// Regression: NewRecord() pre-assigns a UUID primary key and the first write to a fresh
// field seeds its OldValue, so on a brand-new view the ID is populated AND SmartFilterPrompt /
// SmartFilterEnabled are not Dirty (FilterState IS dirty — NewRecord() already wrote its blank
// seed, so the caller's write is a second write). Newness must be detected via IsSaved,
// otherwise the Smart Filter (AI) WhereClause is never generated on create.
// ============================================================================

describe('MJUserViewEntityExtended WhereClause regeneration', () => {
    interface MockDirtyField { Name: string; Dirty: boolean }

    class SmartFilterTestView extends MJUserViewEntityExtended {
        public GenerateCalls: Array<{ prompt: string }> = [];
        public GeneratedWhereClause = '[IsActive] = 1';
        protected override get SmartFilterImplemented(): boolean {
            return true;
        }
        public override async GenerateSmartFilterWhereClause(prompt: string): Promise<{ whereClause: string; userExplanation: string }> {
            this.GenerateCalls.push({ prompt });
            return { whereClause: this.GeneratedWhereClause, userExplanation: `explains: ${prompt}` };
        }
    }

    function makeSmartView(init: {
        isSaved: boolean;
        smartEnabled: boolean;
        prompt?: string | null;
        promptDirty?: boolean;
        existingSmartWhere?: string | null;
        filterState?: string;
    }): SmartFilterTestView {
        const view = bare(SmartFilterTestView);
        view.GenerateCalls = [];
        const fields: MockDirtyField[] = [
            { Name: 'FilterState', Dirty: false },
            { Name: 'SmartFilterEnabled', Dirty: false },
            { Name: 'SmartFilterPrompt', Dirty: init.promptDirty ?? false },
        ];
        const r = view as unknown as Record<string, unknown>;
        r['ID'] = '0F8FAD5B-D9CB-469F-A165-70867728950E'; // always populated — NewRecord() assigns one
        r['IsSaved'] = init.isSaved;
        r['Fields'] = fields;
        r['CustomWhereClause'] = false;
        r['SmartFilterEnabled'] = init.smartEnabled;
        r['SmartFilterPrompt'] = init.prompt ?? null;
        r['SmartFilterWhereClause'] = init.existingSmartWhere ?? null;
        r['SmartFilterExplanation'] = null;
        r['WhereClause'] = '';
        r['FilterState'] = init.filterState ?? JSON.stringify({ logic: 'and', filters: [] });
        r['_ViewEntityInfo'] = makeMockEntityInfo([
            { Name: 'Name', NeedsQuotes: true, TSType: 'String' },
            { Name: 'IsActive', NeedsQuotes: false, TSType: 'Boolean' },
        ]);
        Object.defineProperty(view, 'UserCanEdit', { value: true, configurable: true });
        return view;
    }

    it('Save() on a NEW record with a smart filter generates the AI WhereClause even though the ID is set and nothing is Dirty', async () => {
        const view = makeSmartView({ isSaved: false, smartEnabled: true, prompt: 'Only active records' });
        expect(await view.Save()).toBe(true);
        expect(view.GenerateCalls).toEqual([{ prompt: 'Only active records' }]);
        expect(view.SmartFilterWhereClause).toBe('[IsActive] = 1');
        expect(view.WhereClause).toBe('[IsActive] = 1');
        expect(view.SmartFilterExplanation).toBe('explains: Only active records');
    });

    it('Save() on a NEW record does NOT erase a WhereClause the caller set directly (empty FilterState is just the NewRecord() seed)', async () => {
        // Programmatic callers do: view.NewRecord(); view.WhereClause = '...'; await view.Save() — with no
        // CustomWhereClause flag. Integration fixtures view-security VS1, view-execution V8 and cache-gauntlet CG7
        // all rely on this, and the empty seed FilterState compiles to '' which must not win.
        const view = makeSmartView({ isSaved: false, smartEnabled: false });
        (view as unknown as Record<string, unknown>)['WhereClause'] = "[Value] = 'tag-IN'";
        expect(await view.Save()).toBe(true);
        expect(view.WhereClause).toBe("[Value] = 'tag-IN'");
    });

    it('Save() on a NEW record with an explicit traditional filter overrides a hand-set WhereClause', async () => {
        const fs = JSON.stringify({ logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Acme' }] });
        const view = makeSmartView({ isSaved: false, smartEnabled: false, filterState: fs });
        (view as unknown as Record<string, unknown>)['WhereClause'] = '[IsActive] = 1';
        expect(await view.Save()).toBe(true);
        expect(view.WhereClause).toBe("([Name] = 'Acme')");
    });

    it('UpdateWhereClause() on an EXISTING record with a blank FilterState clears the WhereClause (user removed all filters)', async () => {
        const view = makeSmartView({ isSaved: true, smartEnabled: false });
        (view as unknown as Record<string, unknown>)['WhereClause'] = "([Name] = 'Acme')";
        await view.UpdateWhereClause();
        expect(view.WhereClause).toBe('');
    });

    it('Save() on a NEW record with a traditional filter generates the WhereClause from FilterState', async () => {
        const fs = JSON.stringify({ logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Acme' }] });
        const view = makeSmartView({ isSaved: false, smartEnabled: false, filterState: fs });
        expect(await view.Save()).toBe(true);
        expect(view.GenerateCalls).toEqual([]);
        expect(view.WhereClause).toBe("([Name] = 'Acme')");
    });

    it('Save() on an EXISTING record with an unchanged prompt reuses the stored SmartFilterWhereClause without calling the AI', async () => {
        const view = makeSmartView({ isSaved: true, smartEnabled: true, prompt: 'Only active records', existingSmartWhere: '[IsActive] = 1' });
        // Nothing filter-related is dirty, so Save() should not even enter UpdateWhereClause
        expect(await view.Save()).toBe(true);
        expect(view.GenerateCalls).toEqual([]);
        // And a forced UpdateWhereClause() (no ignoreDirtyState) still reuses the stored clause
        await view.UpdateWhereClause();
        expect(view.GenerateCalls).toEqual([]);
        expect(view.WhereClause).toBe('[IsActive] = 1');
    });

    it('UpdateWhereClause() on an EXISTING record whose SmartFilterWhereClause was never generated calls the AI', async () => {
        const view = makeSmartView({ isSaved: true, smartEnabled: true, prompt: 'Only active records', existingSmartWhere: null });
        await view.UpdateWhereClause();
        expect(view.GenerateCalls).toHaveLength(1);
        expect(view.WhereClause).toBe('[IsActive] = 1');
    });

    // A BLANK clause is the same state as a missing one. The server's generator can return '' (or a
    // model's whitespace), `WhereClause = SmartFilterWhereClause` then makes the view return EVERY
    // row, and a re-save of the same prompt leaves no field dirty, so nothing ever retried it.
    it.each([
        ['empty', ''],
        ['whitespace-only', '   '],
    ])('UpdateWhereClause() on an EXISTING record whose SmartFilterWhereClause is %s calls the AI', async (_label, blank) => {
        const view = makeSmartView({ isSaved: true, smartEnabled: true, prompt: 'Only active records', existingSmartWhere: blank });
        await view.UpdateWhereClause();
        expect(view.GenerateCalls).toHaveLength(1);
        expect(view.WhereClause).toBe('[IsActive] = 1');
    });

    it('Save() on an EXISTING record with a smart filter but an empty clause regenerates it although nothing is Dirty', async () => {
        const view = makeSmartView({ isSaved: true, smartEnabled: true, prompt: 'Only active records', existingSmartWhere: '' });
        expect(await view.Save()).toBe(true);
        expect(view.GenerateCalls).toEqual([{ prompt: 'Only active records' }]);
        expect(view.SmartFilterWhereClause).toBe('[IsActive] = 1');
        expect(view.WhereClause).toBe('[IsActive] = 1');
    });

    it.each([
        ['the smart filter is off', { smartEnabled: false, prompt: 'Only active records' }],
        ['the prompt is blank', { smartEnabled: true, prompt: '  ' }],
    ])('Save() on an EXISTING record with an empty clause leaves the WhereClause alone when %s', async (_label, init) => {
        const view = makeSmartView({ isSaved: true, existingSmartWhere: '', ...init });
        (view as unknown as Record<string, unknown>)['WhereClause'] = "([Name] = 'Acme')";
        expect(await view.Save()).toBe(true);
        expect(view.GenerateCalls).toEqual([]);
        expect(view.WhereClause).toBe("([Name] = 'Acme')");
    });

    it('Save() on an EXISTING record with a changed prompt regenerates via the AI', async () => {
        const view = makeSmartView({ isSaved: true, smartEnabled: true, prompt: 'Inactive only', promptDirty: true, existingSmartWhere: '[IsActive] = 1' });
        view.GeneratedWhereClause = '[IsActive] = 0';
        expect(await view.Save()).toBe(true);
        expect(view.GenerateCalls).toEqual([{ prompt: 'Inactive only' }]);
        expect(view.WhereClause).toBe('[IsActive] = 0');
    });

    it('UpdateWhereClause(true) forces AI regeneration on an existing record', async () => {
        const view = makeSmartView({ isSaved: true, smartEnabled: true, prompt: 'Only active records', existingSmartWhere: '[IsActive] = 1' });
        await view.UpdateWhereClause(true);
        expect(view.GenerateCalls).toHaveLength(1);
    });

    it('Save() regenerates unverified caller-supplied SmartFilterWhereClause and only trusts server-verified previews (F4)', async () => {
        // 1. Unverified caller-supplied SQL on NEW record MUST trigger AI regeneration (fail-closed)
        const unverifiedNew = makeSmartView({
            isSaved: false,
            smartEnabled: true,
            prompt: 'also filter to Active',
            existingSmartWhere: '1 = 1 /* forged */',
        });
        unverifiedNew.GeneratedWhereClause = "Status = 'Active'";
        expect(await unverifiedNew.Save()).toBe(true);
        expect(unverifiedNew.GenerateCalls).toEqual([{ prompt: 'also filter to Active' }]);
        expect(unverifiedNew.WhereClause).toBe("Status = 'Active'");

        // 2. Unverified caller-supplied SQL on EXISTING record MUST trigger AI regeneration
        const unverifiedExisting = makeSmartView({
            isSaved: true,
            smartEnabled: true,
            prompt: 'also filter to Active',
            promptDirty: true,
            existingSmartWhere: '1 = 1 /* forged */',
        });
        const unverifiedFields = (unverifiedExisting as unknown as { Fields: MockDirtyField[] }).Fields;
        unverifiedFields.push({ Name: 'SmartFilterWhereClause', Dirty: true });
        unverifiedExisting.GeneratedWhereClause = "Status = 'Active'";
        expect(await unverifiedExisting.Save()).toBe(true);
        expect(unverifiedExisting.GenerateCalls).toEqual([{ prompt: 'also filter to Active' }]);
        expect(unverifiedExisting.WhereClause).toBe("Status = 'Active'");

        // 3. Server-verified precomputed SmartFilterWhereClause preserves SQL without redundant AI call
        const verifiedNew = makeSmartView({
            isSaved: false,
            smartEnabled: true,
            prompt: 'also filter to Active',
            existingSmartWhere: "(ExposeAsAction = 1) AND (Status = 'Active')",
        });
        Object.defineProperty(verifiedNew, 'CanTrustPrecomputedSmartFilterWhereClause', {
            value: () => true,
        });
        expect(await verifiedNew.Save()).toBe(true);
        expect(verifiedNew.GenerateCalls).toEqual([]);
        expect(verifiedNew.WhereClause).toBe("(ExposeAsAction = 1) AND (Status = 'Active')");

        const verifiedExisting = makeSmartView({
            isSaved: true,
            smartEnabled: true,
            prompt: 'also filter to Active',
            promptDirty: true,
            existingSmartWhere: "(ExposeAsAction = 1) AND (Status = 'Active')",
        });
        const verifiedFields = (verifiedExisting as unknown as { Fields: MockDirtyField[] }).Fields;
        verifiedFields.push({ Name: 'SmartFilterWhereClause', Dirty: true });
        Object.defineProperty(verifiedExisting, 'CanTrustPrecomputedSmartFilterWhereClause', {
            value: () => true,
        });
        expect(await verifiedExisting.Save()).toBe(true);
        expect(verifiedExisting.GenerateCalls).toEqual([]);
        expect(verifiedExisting.WhereClause).toBe("(ExposeAsAction = 1) AND (Status = 'Active')");
    });

    it('UpdateWhereClause() unconditionally clears SmartFilterWhereClause when SmartFilterEnabled is false (F4 2-step smuggling defense)', async () => {
        // Step 1: unsaved record with SmartFilterEnabled=false, non-empty SmartFilterPrompt, and smuggled SmartFilterWhereClause
        const disabledUnsaved = makeSmartView({
            isSaved: false,
            smartEnabled: false,
            prompt: 'x',
            existingSmartWhere: 'Salary > 100000',
        });
        await disabledUnsaved.UpdateWhereClause();
        expect(disabledUnsaved.SmartFilterWhereClause).toBe('');
        expect(disabledUnsaved.SmartFilterExplanation).toBe('');
    });
});

describe('MJUserViewEntityExtended.Validate: Properties', () => {
    const entityInfo = makeMockEntityInfo([
        { Name: 'ID', NeedsQuotes: true, TSType: 'String' },
        { Name: 'ChapterID', NeedsQuotes: true, TSType: 'String' },
    ]);

    function validate(properties: string | null) {
        return createView({ _ViewEntityInfo: entityInfo, Properties: properties }).Validate();
    }

    it('a view with no properties validates exactly as before', () => {
        expect(validate(null)).toEqual({ Success: true, Errors: [] });
        expect(validate('')).toEqual({ Success: true, Errors: [] });
    });

    it('accepts well-formed properties', () => {
        const ok = JSON.stringify([{ Name: 'Chapter', Type: 'uuid', AllowOverride: false, Target: { Field: 'ChapterID', Operator: '=' } }]);
        expect(validate(ok).Success).toBe(true);
    });

    it('refuses a save with a bad property, naming it', () => {
        const bad = JSON.stringify([
            { Name: 'Chapter', Type: 'uuid', Target: { Field: 'Region', Operator: '>' }, Default: { Token: 'Context.Today' } },
        ]);
        const result = validate(bad);
        expect(result.Success).toBe(false);
        expect(result.Errors.map((e) => e.Message)).toEqual([
            'Property "Chapter": Target.Field "Region" is not a field of the view\'s entity.',
            'Property "Chapter": Target.Operator > does not apply to a uuid property. Allowed: =, <>, IN.',
            'Property "Chapter": Context.Today cannot default a uuid property.',
        ]);
    });

    it('refuses invalid JSON', () => {
        const result = validate('[{');
        expect(result.Success).toBe(false);
        expect(result.Errors.map((e) => e.Message)).toEqual(['Properties must be valid JSON.']);
    });
});

describe('MJUserViewEntityExtended.GenerateWhereClauseFromFilterState FLS enforcement', () => {
    it('enforces field-level security when user is provided and a restricted field is referenced', () => {
        const entityInfo = makeMockEntityInfo([
            { Name: 'Name', NeedsQuotes: true, TSType: 'String' },
            { Name: 'Salary', NeedsQuotes: false, TSType: 'Number' },
        ]) as unknown as Record<string, unknown>;
        entityInfo.FieldLevelSecurityApplies = true;
        entityInfo.GetDeniedReadFields = () => new Set(['salary']);
        entityInfo.EffectiveReadFieldSecurityApplies = true;
        entityInfo.GetEffectiveDeniedReadFields = () => new Set(['salary']);

        const filterState = JSON.stringify({
            logic: 'and',
            filters: [{ field: 'Salary', operator: 'gt', value: 100000 }],
        });
        const restrictedUser = { ID: 'u-restricted', Name: 'Restricted User', Email: 'r@example.com' };

        expect(() =>
            MJUserViewEntityExtended.GenerateWhereClauseFromFilterState(
                filterState,
                entityInfo as never,
                restrictedUser as never,
            ),
        ).toThrow(/Field 'Salary' does not exist on entity 'MJTestEntity' or you do not have access to it/);
    });

    it('returns the fail-closed 1 = 0 placeholder for runtime-compiled FilterState (related, list, and relative-date filters)', () => {
        const entityInfo = makeMockEntityInfo([
            { Name: 'ID', NeedsQuotes: true, TSType: 'String' },
            { Name: 'CreatedAt', NeedsQuotes: true, TSType: 'Date' },
        ]);

        const runtimeStates = [
            {
                logic: 'and',
                filters: [
                    {
                        related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                        quantifier: 'any',
                        where: { logic: 'and', filters: [] },
                    },
                ],
            },
            {
                logic: 'and',
                filters: [{ list: { listId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }, quantifier: 'any' }],
            },
            {
                logic: 'and',
                filters: [{ field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } }],
            },
        ];

        for (const state of runtimeStates) {
            expect(
                MJUserViewEntityExtended.GenerateWhereClauseFromFilterState(JSON.stringify(state), entityInfo as never),
            ).toBe('1 = 0');
        }
    });
});

describe('MJUserViewEntityExtended persisted owner checks', () => {
    const engine = ResourcePermissionEngine.Instance as unknown as {
        ResourceTypes: Array<{ ID: string; Name: string; Entity: string }>;
        GetUserResourcePermissionLevel: ReturnType<typeof vi.fn>;
    };
    const USER_VIEWS_RT = { ID: 'rt-user-views', Name: 'User Views', Entity: 'MJ: User Views' };

    function makeSavedView(opts: {
        persistedUserID: string;
        currentUserID: string;
        assignedUserID?: string;
        trackRecordChanges?: boolean;
        userType?: string;
    }): MJUserViewEntityExtended {
        const view = bare(MJUserViewEntityExtended);
        const props = view as unknown as Record<string, unknown>;
        const assigned = opts.assignedUserID ?? opts.persistedUserID;
        props['ID'] = 'view-owner-test';
        props['UserID'] = assigned;
        props['IsSaved'] = true;
        props['EntityInfo'] = { TrackRecordChanges: opts.trackRecordChanges ?? true };
        props['ProviderToUse'] = { CurrentUser: { ID: opts.currentUserID, Type: opts.userType ?? 'User' } };
        props['ContextCurrentUser'] = { ID: opts.currentUserID, Type: opts.userType ?? 'User' };
        props['GetFieldByName'] = (name: string) => {
            if (name.toLowerCase() === 'userid') {
                return {
                    Name: 'UserID',
                    Value: assigned,
                    OldValue: opts.persistedUserID,
                    Dirty: assigned !== opts.persistedUserID,
                };
            }
            return undefined;
        };
        props['CheckPermissions'] = () => true;
        return view;
    }

    beforeEach(() => {
        engine.ResourceTypes = [USER_VIEWS_RT];
        engine.GetUserResourcePermissionLevel.mockReset();
        engine.GetUserResourcePermissionLevel.mockReturnValue(null);
    });

    afterEach(() => {
        engine.ResourceTypes = [];
        engine.GetUserResourcePermissionLevel.mockReset();
    });

    it('uses persisted UserID OldValue rather than modified UserID when evaluating UserCanEdit and UserCanDelete', () => {
        const view = makeSavedView({
            persistedUserID: 'owner-1',
            currentUserID: 'other-2',
            assignedUserID: 'other-2',
            trackRecordChanges: true,
        });

        expect(view.UserCanEdit).toBe(false);
        expect(view.UserCanDelete).toBe(false);
    });

    it('withholds owner shortcut when TrackRecordChanges is disabled and falls back to ResourcePermissionEngine', () => {
        const view = makeSavedView({
            persistedUserID: 'other-2',
            currentUserID: 'other-2',
            assignedUserID: 'other-2',
            trackRecordChanges: false,
        });

        expect(view.UserCanEdit).toBe(false);
        expect(view.UserCanDelete).toBe(false);
        expect(engine.GetUserResourcePermissionLevel).toHaveBeenCalled();
    });

    it('prevents a shared editor from reassigning UserID on a saved view during Save()', async () => {
        engine.GetUserResourcePermissionLevel.mockReturnValue('Edit');
        const view = makeSavedView({
            persistedUserID: 'owner-1',
            currentUserID: 'editor-2',
            assignedUserID: 'editor-2',
            trackRecordChanges: true,
        });

        const saved = await view.Save();
        expect(saved).toBe(false);
    });
});
