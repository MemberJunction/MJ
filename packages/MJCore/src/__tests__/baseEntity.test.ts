import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EntityField } from '../generic/baseEntity';
import { EntityFieldInfo, EntityFieldTSType } from '../generic/entityInfo';
import { ValidationResult, ValidationErrorInfo, ValidationErrorType, WarningManager } from '@memberjunction/global';

// Create minimal mock EntityFieldInfo for testing EntityField
function createMockFieldInfo(overrides: Partial<EntityFieldInfo> = {}): EntityFieldInfo {
    const base = {
        Name: 'TestField',
        DisplayNameOrName: 'Test Field',
        Type: 'nvarchar',
        SQLFullType: 'nvarchar(100)',
        TSType: EntityFieldTSType.String,
        MaxLength: 100,
        ReadOnly: false,
        SkipValidation: false,
        AllowsNull: true,
        DefaultValue: null,
        Entity: 'MJTestEntity',
        IsSpecialDateField: false,
        // The validation ladder calls this for value-list fields. Borrow the REAL implementation
        // rather than stubbing it true: it only reads ValueListTypeEnum / EntityFieldValues off
        // `this`, so a duck-typed mock gets genuine behaviour (and, with neither set, the
        // not-a-value-list path). Value-list coverage itself lives in
        // baseEntity.valueListValidation.test.ts, against real EntityFieldInfo instances.
        ValueIsPermittedByValueList: EntityFieldInfo.prototype.ValueIsPermittedByValueList,
        ...overrides
    };
    return base as unknown as EntityFieldInfo;
}

describe('EntityField', () => {
    describe('constructor', () => {
        it('should create a field with null value by default', () => {
            const fieldInfo = createMockFieldInfo();
            const field = new EntityField(fieldInfo);

            // When no initial value or default is provided, the constructor sets Value to null
            expect(field.Value).toBeNull();
            expect(field.Name).toBe('TestField');
        });

        it('should set initial value when provided', () => {
            const fieldInfo = createMockFieldInfo();
            const field = new EntityField(fieldInfo, 'initial value');

            expect(field.Value).toBe('initial value');
        });

        it('should set boolean default value from string "1"', () => {
            const fieldInfo = createMockFieldInfo({
                TSType: EntityFieldTSType.Boolean,
                DefaultValue: '1'
            });
            const field = new EntityField(fieldInfo);

            expect(field.Value).toBe(true);
        });

        it('should set boolean default value from string "true"', () => {
            const fieldInfo = createMockFieldInfo({
                TSType: EntityFieldTSType.Boolean,
                DefaultValue: 'true'
            });
            const field = new EntityField(fieldInfo);

            expect(field.Value).toBe(true);
        });

        it('should set boolean default to false for other string', () => {
            const fieldInfo = createMockFieldInfo({
                TSType: EntityFieldTSType.Boolean,
                DefaultValue: '0'
            });
            const field = new EntityField(fieldInfo);

            expect(field.Value).toBe(false);
        });

        it('should set numeric default value', () => {
            const fieldInfo = createMockFieldInfo({
                TSType: EntityFieldTSType.Number,
                DefaultValue: '42'
            });
            const field = new EntityField(fieldInfo);

            expect(field.Value).toBe(42);
        });

        it('should handle numeric default of null string', () => {
            const fieldInfo = createMockFieldInfo({
                TSType: EntityFieldTSType.Number,
                DefaultValue: 'null'
            });
            const field = new EntityField(fieldInfo);

            expect(field.Value).toBeNull();
        });

        it('should set uniqueidentifier default to null', () => {
            const fieldInfo = createMockFieldInfo({
                TSType: EntityFieldTSType.String,
                Type: 'uniqueidentifier',
                IsUniqueIdentifier: true,
                DefaultValue: 'newsequentialid()'
            });
            const field = new EntityField(fieldInfo);

            expect(field.Value).toBeNull();
        });
    });

    describe('Dirty tracking', () => {
        it('should not be dirty initially', () => {
            const fieldInfo = createMockFieldInfo();
            const field = new EntityField(fieldInfo, 'initial');

            expect(field.Dirty).toBe(false);
        });

        it('should be dirty after value change', () => {
            const fieldInfo = createMockFieldInfo();
            // Constructor with initial value sets both Value and OldValue to 'initial'
            const field = new EntityField(fieldInfo, 'initial');
            field.Value = 'changed';

            expect(field.Dirty).toBe(true);
        });

        it('should not be dirty when value is set to same value', () => {
            const fieldInfo = createMockFieldInfo();
            // Constructor with initial value sets both Value and OldValue to 'same'
            const field = new EntityField(fieldInfo, 'same');
            field.Value = 'same';

            expect(field.Dirty).toBe(false);
        });
    });

    describe('Validate', () => {
        it('should pass validation for valid string within maxLength', () => {
            const fieldInfo = createMockFieldInfo({ MaxLength: 50 });
            const field = new EntityField(fieldInfo, 'short string');

            const result = field.Validate();

            expect(result.Success).toBe(true);
            expect(result.Errors).toHaveLength(0);
        });

        it('should fail validation when string exceeds maxLength', () => {
            const fieldInfo = createMockFieldInfo({
                MaxLength: 5,
                TSType: EntityFieldTSType.String
            });
            const field = new EntityField(fieldInfo, 'this is too long');

            const result = field.Validate();

            expect(result.Success).toBe(false);
            expect(result.Errors.length).toBeGreaterThan(0);
        });

        it('should fail validation when required field is null', () => {
            const fieldInfo = createMockFieldInfo({
                AllowsNull: false,
                DefaultValue: null
            });
            const field = new EntityField(fieldInfo);
            field.Value = null;

            const result = field.Validate();

            expect(result.Success).toBe(false);
        });

        it('should pass validation when field is ReadOnly', () => {
            const fieldInfo = createMockFieldInfo({
                ReadOnly: true,
                AllowsNull: false
            });
            const field = new EntityField(fieldInfo);
            field.Value = null;

            const result = field.Validate();

            expect(result.Success).toBe(true);
        });

        it('should pass validation when SkipValidation is true', () => {
            const fieldInfo = createMockFieldInfo({
                SkipValidation: true,
                AllowsNull: false
            });
            const field = new EntityField(fieldInfo);
            field.Value = null;

            const result = field.Validate();

            expect(result.Success).toBe(true);
        });

        it('JSON ExtendedType fails on invalid JSON and passes on valid JSON', () => {
            const fieldInfo = createMockFieldInfo({ ExtendedType: 'JSON' });
            const bad = new EntityField(fieldInfo, '{nope}');
            expect(bad.Validate().Success).toBe(false);
            const good = new EntityField(fieldInfo, '{"ok":true}');
            expect(good.Validate().Success).toBe(true);
        });

        it('Color ExtendedType fails on non-colors and passes on hex', () => {
            const fieldInfo = createMockFieldInfo({ ExtendedType: 'Color' });
            const bad = new EntityField(fieldInfo, 'not-a-color');
            expect(bad.Validate().Success).toBe(false);
            const good = new EntityField(fieldInfo, '#aabbcc');
            expect(good.Validate().Success).toBe(true);
        });

        it('Image ExtendedType rejects javascript: URLs and accepts data URIs and https', () => {
            const fieldInfo = createMockFieldInfo({ ExtendedType: 'Image', MaxLength: 0 });
            const bad = new EntityField(fieldInfo, 'javascript:alert(1)');
            expect(bad.Validate().Success).toBe(false);
            const url = new EntityField(fieldInfo, 'https://cdn.example.com/a.png');
            expect(url.Validate().Success).toBe(true);
            const data = new EntityField(fieldInfo, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
            expect(data.Validate().Success).toBe(true);
        });

        it('should fail validation when a uniqueidentifier field is set to empty or whitespace string', () => {
            const fieldInfo = createMockFieldInfo({
                Name: 'EnvironmentID',
                Type: 'uniqueidentifier',
                IsUniqueIdentifier: true,
                AllowsNull: false,
                DefaultValue: 'F51358F3-9447-4176-B313-BF8025FD8D09',
            });
            const emptyField = new EntityField(fieldInfo);
            emptyField.Value = '';
            const emptyResult = emptyField.Validate();
            expect(emptyResult.Success).toBe(false);
            expect(emptyResult.Errors[0].Source).toBe('EnvironmentID');

            const blankField = new EntityField(fieldInfo);
            blankField.Value = '   ';
            expect(blankField.Validate().Success).toBe(false);

            const validField = new EntityField(fieldInfo);
            validField.Value = 'F51358F3-9447-4176-B313-BF8025FD8D09';
            expect(validField.Validate().Success).toBe(true);
        });

        // Active-status (deprecated/disabled) enforcement lives at BaseEntity.Get/Set/SetMany — NOT on
        // the low-level EntityField accessors. So EntityField.Value / Dirty / Validate must NEVER emit a
        // deprecation warning, even for a deprecated field: they are framework-internal value machinery.
        // (Enforcement at the BaseEntity layer is covered in baseEntity.activeStatus.test.ts.)
        it('does not warn for a deprecated field via EntityField.Value, Dirty, or Validate', () => {
            const fieldInfo = createMockFieldInfo({ Status: 'Deprecated' } as Partial<EntityFieldInfo>);
            const field = new EntityField(fieldInfo, 'initial');

            const spy = vi.spyOn(WarningManager.Instance, 'RecordFieldDeprecationWarning').mockReturnValue(true);
            try {
                field.Value = 'changed';   // setter
                void field.Value;          // getter
                expect(field.Dirty).toBe(true); // dirty check reads Value
                field.Validate();          // validation reads Value

                expect(spy).not.toHaveBeenCalled();
            } finally {
                spy.mockRestore();
            }
        });
    });
});

describe('ValidationResult', () => {
    it('should default to not success', () => {
        const result = new ValidationResult();

        expect(result.Success).toBe(false);
        expect(result.Errors).toEqual([]);
    });
});

describe('ValidationErrorInfo', () => {
    it('should construct with field name, message, and value', () => {
        const error = new ValidationErrorInfo('Name', 'Name is required', null);

        expect(error.Source).toBe('Name');
        expect(error.Message).toBe('Name is required');
        expect(error.Value).toBeNull();
    });

    it('should construct with error type', () => {
        const error = new ValidationErrorInfo('Name', 'Name is required', null, ValidationErrorType.Failure);

        expect(error.Type).toBe(ValidationErrorType.Failure);
    });
});

describe('EntityFieldTSType', () => {
    it('should have expected type constants', () => {
        expect(EntityFieldTSType.String).toBeDefined();
        expect(EntityFieldTSType.Number).toBeDefined();
        expect(EntityFieldTSType.Boolean).toBeDefined();
        expect(EntityFieldTSType.Date).toBeDefined();
    });
});
