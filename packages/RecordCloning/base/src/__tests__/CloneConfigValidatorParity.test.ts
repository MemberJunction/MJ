import { describe, it, expect } from 'vitest';
import {
    CloneConfigValidator,
    type CloneConfigEntityMeta,
    type CloneConfigRelationshipMeta,
    type CloneConfigValidationError,
} from '../CloneConfigValidator';

function makeBaseEntity(overrides: Partial<CloneConfigEntityMeta> = {}): CloneConfigEntityMeta {
    return {
        Name: 'Widgets',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
            { Name: 'Name', IsPrimaryKey: false, IsNameField: true, Type: 'nvarchar', IsSPParameter: () => true },
            { Name: 'Code', IsPrimaryKey: false, IsUnique: true, Type: 'nvarchar', IsSPParameter: () => true },
            { Name: 'Status', IsPrimaryKey: false, Type: 'nvarchar', IsSPParameter: () => true },
            { Name: 'Count', IsPrimaryKey: false, Type: 'int', IsSPParameter: () => true },
            { Name: 'ConfigJson', IsPrimaryKey: false, Type: 'nvarchar', IsSPParameter: () => true },
            { Name: 'IsTemplate', IsPrimaryKey: false, Type: 'bit', IsSPParameter: () => true },
            { Name: 'ParentID', IsPrimaryKey: false, Type: 'uniqueidentifier', RelatedEntity: 'Widgets', IsSPParameter: () => true },
            { Name: 'OwnerID', IsPrimaryKey: false, Type: 'uniqueidentifier', RelatedEntity: 'MJ: Users', IsSPParameter: () => true },
            { Name: 'ReadOnlyComputed', IsPrimaryKey: false, Type: 'int', IsSPParameter: () => false },
            { Name: '__mj_CreatedAt', IsPrimaryKey: false, IsCreatedAtField: true, Type: 'datetimeoffset' },
            { Name: '__mj_UpdatedAt', IsPrimaryKey: false, IsUpdatedAtField: true, Type: 'datetimeoffset' },
            { Name: '__mj_DeletedAt', IsPrimaryKey: false, IsSoftDeleteField: true, Type: 'datetimeoffset' },
        ],
        Relationships: [
            { ID: 'rel-widget-items', Name: 'Widget Items', RelatedEntity: 'Widget Items', RelatedEntityJoinField: 'WidgetID' },
        ],
        ...overrides,
    };
}

describe('CloneConfigValidator parity across all validation sections', () => {
    describe('disabled and null configurations', () => {
        it('returns empty diagnostics when CloneConfiguration is null, undefined, or Enabled is false', () => {
            expect(CloneConfigValidator.Validate(makeBaseEntity({ CloneConfiguration: null }))).toEqual([]);
            expect(CloneConfigValidator.Validate(makeBaseEntity({ CloneConfiguration: undefined }))).toEqual([]);
            expect(
                CloneConfigValidator.Validate(
                    makeBaseEntity({
                        CloneConfiguration: {
                            Enabled: false,
                            MaxDepth: -5,
                            MaxRecords: 0,
                            Fields: { Exclude: ['DoesNotExist'] },
                        },
                    })
                )
            ).toEqual([]);
        });
    });

    describe('caps and policy validation', () => {
        it('validates positive integer caps and accepts valid positive values', () => {
            expect(
                CloneConfigValidator.Validate(
                    makeBaseEntity({ CloneConfiguration: { Enabled: true, MaxDepth: 1, MaxRecords: 100 } })
                )
            ).toEqual([]);

            const errors = CloneConfigValidator.Validate(
                makeBaseEntity({ CloneConfiguration: { Enabled: true, MaxDepth: -2, MaxRecords: 1.25 } })
            );
            expect(errors).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'MaxDepth',
                    Message: 'MaxDepth must be a positive integer, received: -2',
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'MaxRecords',
                    Message: 'MaxRecords must be a positive integer, received: 1.25',
                    Severity: 'Error',
                },
            ]);
        });

        it('validates policy enums across Relationships, Descendants, and Presets', () => {
            const errors = CloneConfigValidator.Validate(
                makeBaseEntity({
                    CloneConfiguration: {
                        Enabled: true,
                        Relationships: {
                            'Widget Items': { Policy: 'Deep' },
                            'MJ: Users': { Policy: 'InvalidRelPolicy' },
                        },
                        Descendants: {
                            SubItem: { Policy: 'Skip' },
                            BadDesc: { Policy: 'InvalidDescPolicy' },
                        },
                        Presets: [
                            {
                                Key: 'fast',
                                Label: 'Fast',
                                Relationships: {
                                    'Widget Items': { Policy: 'Reference' },
                                    Other: { Policy: 'InvalidPresetPolicy' },
                                },
                            },
                        ],
                    },
                })
            );

            expect(errors).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Relationships[MJ: Users].Policy',
                    Message: 'Policy must be Deep, Reference or Skip, received: InvalidRelPolicy',
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Descendants[BadDesc].Policy',
                    Message: 'Policy must be Deep, Reference or Skip, received: InvalidDescPolicy',
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Presets[fast].Relationships[Other].Policy',
                    Message: 'Policy must be Deep, Reference or Skip, received: InvalidPresetPolicy',
                    Severity: 'Error',
                },
            ]);
        });

        it('validates Preset TemplateSourceField existence and bit/boolean type case-insensitively', () => {
            const entity = makeBaseEntity({
                Fields: [
                    ...makeBaseEntity().Fields,
                    { Name: 'BoolFlag', IsPrimaryKey: false, Type: 'BOOLEAN' },
                    { Name: 'UntypedFlag', IsPrimaryKey: false },
                ],
                CloneConfiguration: {
                    Enabled: true,
                    Presets: [
                        { Key: 'bitPreset', Label: 'Bit', TemplateSourceField: 'istemplate' },
                        { Key: 'boolPreset', Label: 'Bool', TemplateSourceField: 'boolflag' },
                        { Key: 'untypedPreset', Label: 'Untyped', TemplateSourceField: 'UntypedFlag' },
                        { Key: 'missingPreset', Label: 'Missing', TemplateSourceField: 'GhostFlag' },
                        { Key: 'wrongTypePreset', Label: 'Wrong', TemplateSourceField: 'Status' },
                    ],
                },
            });

            const errors = CloneConfigValidator.Validate(entity);
            expect(errors).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Presets[missingPreset].TemplateSourceField',
                    Message: "TemplateSourceField 'GhostFlag' does not exist on entity 'Widgets'.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Presets[wrongTypePreset].TemplateSourceField',
                    Message: "TemplateSourceField 'Status' must be a yes/no (bit) field; it is 'nvarchar'.",
                    Severity: 'Error',
                },
            ]);
        });

        it('tolerates null and undefined preset entries', () => {
            for (const entry of [null, undefined]) {
                const cloneConfig: CloneConfigEntityMeta['CloneConfiguration'] = { Enabled: true };
                Reflect.set(cloneConfig, 'Presets', [entry]);
                const entity: CloneConfigEntityMeta = {
                    Name: 'Widgets',
                    Fields: [{ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
                    CloneConfiguration: cloneConfig,
                };
                expect(CloneConfigValidator.Validate(entity)).toEqual([]);
            }
        });
    });

    describe('Fields validation and Strict-Mode Drift Guard', () => {
        it('validates Exclude, Reset, Ownership, ServerAllocated, PromptFor, and ClearTogether in exact order', () => {
            const errors = CloneConfigValidator.Validate(
                makeBaseEntity({
                    CloneConfiguration: {
                        Enabled: true,
                        Fields: {
                            Exclude: ['MissingEx', 'name'],
                            Reset: { MissingReset: null, Status: 'Draft' },
                            Ownership: ['MissingOwn', 'OwnerID'],
                            ServerAllocated: ['MissingSrv', 'ReadOnlyComputed'],
                            PromptFor: ['MissingPrompt', 'ReadOnlyComputed'],
                            ClearTogether: [['MissingClearA', 'Status'], ['MissingClearB']],
                        },
                    },
                })
            );

            expect(errors.map((e) => [e.PropertyPath, e.Severity, e.Message])).toEqual([
                ['Fields.Exclude[MissingEx]', 'Error', "Field 'MissingEx' does not exist on entity 'Widgets'."],
                ['Fields.Reset[MissingReset]', 'Error', "Field 'MissingReset' does not exist on entity 'Widgets'."],
                ['Fields.Ownership[MissingOwn]', 'Error', "Field 'MissingOwn' does not exist on entity 'Widgets'."],
                ['Fields.ServerAllocated[MissingSrv]', 'Error', "Field 'MissingSrv' does not exist on entity 'Widgets'."],
                ['Fields.ServerAllocated[ReadOnlyComputed]', 'Error', "Field 'ReadOnlyComputed' is computed or not writable on insert, cannot be used in Fields.ServerAllocated[ReadOnlyComputed]."],
                ['Fields.PromptFor[MissingPrompt]', 'Error', "Field 'MissingPrompt' does not exist on entity 'Widgets'."],
                ['Fields.PromptFor[ReadOnlyComputed]', 'Error', "Field 'ReadOnlyComputed' is computed or not writable on insert, cannot be used in Fields.PromptFor[ReadOnlyComputed]."],
                ['Fields.ClearTogether[MissingClearA]', 'Error', "Field 'MissingClearA' does not exist on entity 'Widgets'."],
                ['Fields.ClearTogether[MissingClearB]', 'Error', "Field 'MissingClearB' does not exist on entity 'Widgets'."],
                ['Fields.ClearTogether', 'Warning', "'Fields.ClearTogether' is not honored in this release of record cloning; it has no effect."],
            ]);
        });

        it('validates JsonRemap entries, rules, and string/json column types', () => {
            const entity = makeBaseEntity({
                Fields: [
                    ...makeBaseEntity().Fields,
                    { Name: 'TextCol', IsPrimaryKey: false, Type: 'text' },
                    { Name: 'JsonCol', IsPrimaryKey: false, Type: 'jsonb' },
                ],
                CloneConfiguration: {
                    Enabled: true,
                    Fields: {
                        JsonRemap: [
                            { Field: '' },
                            { Field: 'GhostCol', Preset: 'dashboard-ui-config' },
                            { Field: 'TextCol' },
                            { Field: 'JsonCol', Rules: [{ Path: 'a', Mode: '' }, { Path: '', Mode: 'Remap' }] },
                            { Field: 'Count', Preset: 'dashboard-ui-config' },
                            { Field: 'ConfigJson', Rules: [{ Path: 'id', Mode: 'Remap' }] },
                        ],
                    },
                },
            });

            const errors = CloneConfigValidator.Validate(entity);
            expect(errors).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Fields.JsonRemap',
                    Message: 'Each JsonRemap entry needs a Field naming the JSON column.',
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Fields.JsonRemap[GhostCol]',
                    Message: "Field 'GhostCol' does not exist on entity 'Widgets'.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Fields.JsonRemap[TextCol]',
                    Message: "JsonRemap for 'TextCol' has neither Rules nor a Preset, so it would rewrite nothing.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Fields.JsonRemap[JsonCol].Rules',
                    Message: "Each JsonRemap rule for 'JsonCol' needs a Path and a Mode.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Fields.JsonRemap[JsonCol].Rules',
                    Message: "Each JsonRemap rule for 'JsonCol' needs a Path and a Mode.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Fields.JsonRemap[Count]',
                    Message: "Field 'Count' is of type 'int', but JsonRemap requires a string or JSON column.",
                    Severity: 'Error',
                },
            ]);
        });

        it('counts Rules TargetField/Field and automatic system fields under Strict mode', () => {
            const passing = CloneConfigValidator.Validate(
                makeBaseEntity({
                    CloneConfiguration: {
                        Enabled: true,
                        Fields: {
                            Strict: true,
                            Copy: ['name', 'IsTemplate'],
                            Exclude: ['Count'],
                            Reset: { status: 'Draft' },
                            Ownership: ['OwnerID'],
                            ServerAllocated: ['Code'],
                            PromptFor: [],
                            JsonRemap: [{ Field: 'ConfigJson', Preset: 'dashboard-ui-config' }],
                            Rules: { Rules: [{ TargetField: 'ParentID' }] },
                        },
                    },
                })
            );
            expect(passing).toEqual([]);

            const passingLegacyField = CloneConfigValidator.Validate(
                makeBaseEntity({
                    CloneConfiguration: {
                        Enabled: true,
                        Fields: {
                            Strict: true,
                            Copy: ['Name', 'IsTemplate', 'Count', 'Status', 'OwnerID', 'Code', 'ConfigJson'],
                            Rules: { Rules: [{ Field: 'ParentID' }] },
                        },
                    },
                })
            );
            expect(passingLegacyField).toEqual([]);
        });
    });

    describe('Relationships, Hooks, and Derivation validation', () => {
        it('resolves relationship keys by ID, Name, RelatedEntity, RelatedEntity.JoinField, and FK RelatedEntity', () => {
            const rels: CloneConfigRelationshipMeta[] = [
                { ID: 'REL-1', Name: 'Child Items', RelatedEntity: 'Child Items', RelatedEntityJoinField: 'WidgetID' },
            ];
            const allEntities: CloneConfigEntityMeta[] = [
                { Name: 'Widgets', Fields: [] },
                { Name: 'Child Items', Fields: [] },
                { Name: 'MJ: Users', Fields: [] },
                { Name: 'Deep Descendant', Fields: [] },
                { Name: 'Deep.Dotted', Fields: [] },
            ];

            const errors = CloneConfigValidator.Validate(
                makeBaseEntity({
                    Relationships: rels,
                    CloneConfiguration: {
                        Enabled: true,
                        Relationships: {
                            'rel-1': { Policy: 'Deep' },
                            'child items': { Policy: 'Deep' },
                            'Child Items.WidgetID': { Policy: 'Deep' },
                            'MJ: Users': { Policy: 'Reference' },
                            'Deep Descendant.ChildID': { Policy: 'Skip' },
                            'Deep Descendant': { Policy: 'Skip' },
                            'Deep.Dotted': { Policy: 'Skip' },
                            'Unknown.Col': { Policy: 'Skip' },
                        },
                    },
                }),
                allEntities
            );

            expect(errors).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Relationships[Deep Descendant.ChildID]',
                    Message: "'Deep Descendant.ChildID' is not a direct relationship of 'Widgets'; it applies only where the clone reaches it through a descendant.",
                    Severity: 'Warning',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Relationships[Deep Descendant]',
                    Message: "'Deep Descendant' is not a relationship of 'Widgets', and a bare entity name applies only to the root's own relationships. Name the join column ('Deep Descendant.<JoinField>') for rows reached through a descendant.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Relationships[Deep.Dotted]',
                    Message: "'Deep.Dotted' is not a relationship of 'Widgets', and a bare entity name applies only to the root's own relationships. Name the join column ('Deep.Dotted.<JoinField>') for rows reached through a descendant.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Relationships[Unknown.Col]',
                    Message: "Relationship key 'Unknown.Col' does not match any known relationship or related entity on 'Widgets'.",
                    Severity: 'Error',
                },
            ]);
        });

        it('validates ServerGeneratedChildren only when allEntities is supplied and validates Derivation.Field', () => {
            const withoutAll = CloneConfigValidator.Validate(
                makeBaseEntity({
                    CloneConfiguration: {
                        Enabled: true,
                        Hooks: { ServerGeneratedChildren: ['UnknownChild'] },
                        Derivation: { Field: 'MissingDerField' },
                    },
                })
            );
            expect(withoutAll).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Derivation.Field',
                    Message: "Derivation field 'MissingDerField' does not exist on entity 'Widgets'.",
                    Severity: 'Error',
                },
            ]);

            const withAll = CloneConfigValidator.Validate(
                makeBaseEntity({
                    CloneConfiguration: {
                        Enabled: true,
                        Hooks: { ServerGeneratedChildren: ['mj: users', 'UnknownChild'] },
                        Derivation: { Field: 'ParentID' },
                    },
                }),
                [{ Name: 'MJ: Users', Fields: [] }]
            );
            expect(withAll).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Hooks.ServerGeneratedChildren[UnknownChild]',
                    Message: "ServerGeneratedChild entity 'UnknownChild' is not recognized in entity metadata.",
                    Severity: 'Error',
                },
            ]);
        });
    });

    describe('unhonored keys and prompt naming', () => {
        it('warns on every unhonored key in exact order and ignores honored Embeddings values', () => {
            const config = {
                Enabled: true,
                CreationPath: 'Custom',
                Embeddings: 'regenerate',
                Naming: { Fields: ['Name'] },
                Hooks: {
                    PreSaveOverrides: true,
                    RestoreAfterSave: true,
                    PostCloneAction: 'Run',
                },
                Fields: {
                    ClearTogether: [['Status', 'Code']],
                },
                Relationships: {
                    'Widget Items': { Policy: 'Deep', PreserveSequence: true, IncludeWhen: 'x > 0' },
                },
                Presets: [
                    {
                        Key: 'alpha',
                        Label: 'Alpha',
                        Relationships: {
                            'Widget Items': { Policy: 'Deep', PreserveSequence: false },
                        },
                    },
                    {
                        Label: 'NoKey',
                        Relationships: {
                            'Widget Items': { Policy: 'Skip', IncludeWhen: 'y' },
                        },
                    },
                ],
            } as CloneConfigEntityMeta['CloneConfiguration'];

            const warnings = CloneConfigValidator.Validate(makeBaseEntity({ CloneConfiguration: config })).filter(
                (e) => e.Severity === 'Warning'
            );

            expect(warnings.map((w) => w.PropertyPath)).toEqual([
                'CreationPath',
                'Embeddings',
                'Naming.Fields',
                'Hooks.PreSaveOverrides',
                'Hooks.RestoreAfterSave',
                'Hooks.PostCloneAction',
                'Fields.ClearTogether',
                'Relationships[Widget Items].PreserveSequence',
                'Relationships[Widget Items].IncludeWhen',
                'Presets[alpha].Relationships[Widget Items].PreserveSequence',
                'Presets[1].Relationships[Widget Items].IncludeWhen',
            ]);
            expect(warnings.every((w) => w.Message === `'${w.PropertyPath}' is not honored in this release of record cloning; it has no effect.`)).toBe(true);

            const copyEmbeddings = CloneConfigValidator.Validate(
                makeBaseEntity({ CloneConfiguration: { Enabled: true, Embeddings: 'skip' } as CloneConfigEntityMeta['CloneConfiguration'] })
            );
            expect(copyEmbeddings).toEqual([]);
        });

        it('validates prompt naming coverage across PromptFor, Rules, Reset, Exclude, ServerAllocated and Descendants PromptFor', () => {
            const errors = CloneConfigValidator.Validate(
                makeBaseEntity({
                    Fields: [
                        { Name: 'ID', IsPrimaryKey: true, IsNameField: true, Type: 'nvarchar' },
                        { Name: 'Name', IsPrimaryKey: false, IsNameField: true, Type: 'nvarchar' },
                        { Name: 'Slug', IsPrimaryKey: false, IsUnique: true, Type: 'nvarchar' },
                        { Name: 'Alias', IsPrimaryKey: false, IsInUniqueKey: true, Type: 'nvarchar' },
                        { Name: 'KeyCode', IsPrimaryKey: false, IsUnique: true, Type: 'nvarchar' },
                        { Name: 'DisplayTitle', IsPrimaryKey: false, IsUnique: true, Type: 'nvarchar' },
                        { Name: 'UncoveredUnique', IsPrimaryKey: false, IsUnique: true, Type: 'nvarchar' },
                    ],
                    CloneConfiguration: {
                        Enabled: true,
                        Naming: { Strategy: 'prompt' },
                        Fields: {
                            PromptFor: ['Name'],
                            Rules: { Rules: [{ Field: 'Slug' }] },
                            Reset: { Alias: '' },
                            Exclude: ['KeyCode'],
                            ServerAllocated: ['DisplayTitle'],
                        },
                        Descendants: {
                            ChildA: { Policy: 'Deep', Fields: { PromptFor: ['Code'] } },
                            ChildB: { Policy: 'Deep', Fields: { PromptFor: [] } },
                        },
                    },
                })
            );

            expect(errors).toEqual<CloneConfigValidationError[]>([
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Naming.Strategy',
                    Message: "Naming.Strategy 'prompt' needs 'UncoveredUnique' in Fields.PromptFor or set by a rule: otherwise the copy keeps the source's value.",
                    Severity: 'Error',
                },
                {
                    EntityName: 'Widgets',
                    PropertyPath: 'Descendants[ChildA].Fields.PromptFor',
                    Message: 'PromptFor under Descendants is not prompted: only the root\'s PromptFor fields are asked for.',
                    Severity: 'Warning',
                },
            ]);
        });
    });

    describe('cross-section ordering parity', () => {
        it('emits diagnostics across every validation section in deterministic section order', () => {
            const entity = makeBaseEntity({
                CloneConfiguration: {
                    Enabled: true,
                    MaxDepth: 0,
                    MaxRecords: -1,
                    CreationPath: 'Custom',
                    Fields: {
                        Strict: true,
                        Exclude: ['MissingExclude'],
                        Reset: { MissingReset: 'x' },
                        Ownership: ['MissingOwner'],
                        ServerAllocated: ['ReadOnlyComputed'],
                        PromptFor: ['MissingPrompt'],
                        ClearTogether: [['MissingClear']],
                        JsonRemap: [{ Field: 'Count' }],
                    },
                    Relationships: {
                        BadRel: { Policy: 'WrongPolicy', PreserveSequence: true },
                    },
                    Descendants: {
                        BadDesc: { Policy: 'WrongDesc', Fields: { PromptFor: ['Code'] } },
                    },
                    Naming: { Strategy: 'prompt' },
                    Hooks: { ServerGeneratedChildren: ['UnknownEntity'] },
                    Presets: [
                        {
                            Key: 'p1',
                            Label: 'P1',
                            TemplateSourceField: 'Status',
                            Relationships: { R: { Policy: 'BadPresetPolicy' } },
                        },
                    ],
                    Derivation: { Field: 'OwnerID' },
                } as CloneConfigEntityMeta['CloneConfiguration'],
            });

            const results = CloneConfigValidator.Validate(entity, [{ Name: 'Widgets', Fields: [] }]);
            expect(results.map((r) => [r.PropertyPath, r.Severity])).toEqual([
                ['MaxDepth', 'Error'],
                ['MaxRecords', 'Error'],
                ['Relationships[BadRel].Policy', 'Error'],
                ['Descendants[BadDesc].Policy', 'Error'],
                ['Presets[p1].Relationships[R].Policy', 'Error'],
                ['Presets[p1].TemplateSourceField', 'Error'],
                ['Fields.Exclude[MissingExclude]', 'Error'],
                ['Fields.Reset[MissingReset]', 'Error'],
                ['Fields.Ownership[MissingOwner]', 'Error'],
                ['Fields.ServerAllocated[ReadOnlyComputed]', 'Error'],
                ['Fields.PromptFor[MissingPrompt]', 'Error'],
                ['Fields.ClearTogether[MissingClear]', 'Error'],
                ['Fields.JsonRemap[Count]', 'Error'],
                ['Fields.JsonRemap[Count]', 'Error'],
                ['Fields.Strict', 'Error'],
                ['Relationships[BadRel]', 'Error'],
                ['Hooks.ServerGeneratedChildren[UnknownEntity]', 'Error'],
                ['Derivation.Field', 'Error'],
                ['CreationPath', 'Warning'],
                ['Fields.ClearTogether', 'Warning'],
                ['Relationships[BadRel].PreserveSequence', 'Warning'],
                ['Naming.Strategy', 'Error'],
                ['Naming.Strategy', 'Error'],
                ['Descendants[BadDesc].Fields.PromptFor', 'Warning'],
            ]);
        });
    });
});
