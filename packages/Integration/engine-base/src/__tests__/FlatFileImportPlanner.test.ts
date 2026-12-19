import { describe, it, expect } from 'vitest';
import {
    FormatCellAddress,
    SpreadsheetEngine,
    type WorkbookSpec,
} from '@memberjunction/core-entities';
import {
    BuildAiColumnMappingPromptPayload,
    ComputeEntityLoadOrder,
    ComputeLayoutFingerprint,
    ExpandGroupedRows,
    FormatExpandedExternalId,
    ParseAiColumnMappingSuggestions,
    ParseDelimitedText,
    ParseFlatFileInput,
    ParseXlsxBytes,
    RunPreflightValidation,
    SplitAndLinkRows,
    SuggestColumnMappings,
    type FlatFileEntityDescriptor,
    type FlatFileMappingSpec,
    type FlatFileSavedLayout,
} from '../flat-file/index.js';

// ─── Shared Generic Domain Fixtures ──────────────────────────────────

const CUSTOMER_ENTITY_ID_UPPER = 'A1111111-1111-4111-8111-111111111111';
const ORDER_ENTITY_ID_UPPER = 'B2222222-2222-4222-8222-222222222222';
const ORDER_LINE_ENTITY_ID_UPPER = 'C3333333-3333-4333-8333-333333333333';

function createCommerceEntities(): FlatFileEntityDescriptor[] {
    return [
        {
            ID: ORDER_LINE_ENTITY_ID_UPPER,
            Name: 'Order Lines',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                {
                    Name: 'OrderID',
                    Type: 'uniqueidentifier',
                    AllowsNull: false,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    // Lowercase UUID intentionally tests case-insensitive UUID matching against SQL Server/PostgreSQL
                    RelatedEntityID: ORDER_ENTITY_ID_UPPER.toLowerCase(),
                    RelatedEntityName: 'Orders',
                },
                { Name: 'ProductSKU', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 20 },
                { Name: 'UnitPrice', Type: 'decimal', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                { Name: 'LineSequence', Type: 'int', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
            ],
        },
        {
            ID: CUSTOMER_ENTITY_ID_UPPER,
            Name: 'Customers',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                { Name: 'FirstName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 50 },
                { Name: 'LastName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 50 },
                { Name: 'Email', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 100 },
                { Name: 'IsActive', Type: 'bit', AllowsNull: true, HasDefault: true, IsPrimaryKey: false },
            ],
        },
        {
            ID: ORDER_ENTITY_ID_UPPER,
            Name: 'Orders',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                {
                    Name: 'CustomerID',
                    Type: 'uniqueidentifier',
                    AllowsNull: false,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    RelatedEntityID: CUSTOMER_ENTITY_ID_UPPER.toLowerCase(),
                    RelatedEntityName: 'Customers',
                },
                { Name: 'OrderDate', Type: 'date', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                { Name: 'TotalAmount', Type: 'decimal', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
            ],
        },
    ];
}

function buildWorkbookFromRows(
    sheetsData: Array<{ Name: string; Rows: Array<Array<string | number | boolean>> }>
): WorkbookSpec {
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook(
        'Test Workbook',
        sheetsData.map(s => s.Name),
        10,
        6
    );
    sheetsData.forEach((sheetSpec, sIdx) => {
        const ws = wb.Worksheets[sIdx];
        sheetSpec.Rows.forEach((rowVals, rIdx) => {
            rowVals.forEach((val, cIdx) => {
                const rowNum = rIdx + 1;
                const colNum = cIdx + 1;
                const addr = FormatCellAddress(rowNum, colNum);
                ws.Cells[addr] = {
                    RowID: ws.Rows[rIdx].RowID,
                    ColumnID: ws.Columns[cIdx].ColumnID,
                    Address: addr,
                    RawValue: val,
                };
            });
        });
    });
    return wb;
}

// ─── Parser Tests ────────────────────────────────────────────────────

describe('FlatFileParser', () => {
    it('parses RFC-4180 CSV with BOM, quoted commas, embedded LF/CRLF, escaped quotes, pipes, emoji, duplicate headers, and ragged rows', () => {
        const csv =
            '\uFEFFID,Name,Notes,Tags,Email,Email\r\n' +
            '1,"Smith, Jane","Line 1\nLine 2\r\n""Quoted""","a|b|c",jane@example.com,alt@example.com\r\n' +
            '2,"Roe, Alex","Celebration 🎉","x|y"\r\n' +
            '3,"Extra, Col","Short","only",a@b.com,c@d.com,bonus-val\r\n';

        const sheet = ParseDelimitedText(csv, { FileName: 'contacts.csv' });

        expect(sheet.Format).toBe('csv');
        expect(sheet.SheetName).toBe('contacts');
        expect(sheet.Headers).toEqual(['ID', 'Name', 'Notes', 'Tags', 'Email', 'Email_2', 'Column_7']);
        expect(sheet.RowCount).toBe(3);

        expect(sheet.Rows[0]).toEqual({
            ID: '1',
            Name: 'Smith, Jane',
            Notes: 'Line 1\nLine 2\r\n"Quoted"',
            Tags: 'a|b|c',
            Email: 'jane@example.com',
            Email_2: 'alt@example.com',
            Column_7: null,
        });
        expect(sheet.Rows[1]['Notes']).toBe('Celebration 🎉');
        expect(sheet.Rows[1]['Tags']).toBe('x|y');
        expect(sheet.Rows[1]['Email']).toBeNull();
        expect(sheet.Rows[2]['Column_7']).toBe('bonus-val');
    });

    it('auto-detects TSV files and profiles all column data types accurately', () => {
        const tsv = [
            'RecordUUID\tEmail\tActive\tQty\tPrice\tScore\tOrderDate\tUpdatedAt\tLabel',
            '11111111-1111-4111-8111-111111111111\ta@example.com\ttrue\t3\t$19.99\t4.5\t2026-03-15\t2026-03-15T10:30:00Z\tAlpha',
            '22222222-2222-4222-8222-222222222222\tb@example.com\tfalse\t7\t$1,250.00\t9.25\t2026-03-16\t2026-03-16T14:45:00Z\tBeta',
        ].join('\n');

        const sheets = ParseFlatFileInput({ FileName: 'metrics.tsv', ContentText: tsv });
        expect(sheets).toHaveLength(1);
        const sheet = sheets[0];
        expect(sheet.Format).toBe('tsv');

        const typeByCol = new Map(sheet.Columns.map(c => [c.Name, c.InferredType]));
        expect(typeByCol.get('RecordUUID')).toBe('uuid');
        expect(typeByCol.get('Email')).toBe('email');
        expect(typeByCol.get('Active')).toBe('boolean');
        expect(typeByCol.get('Qty')).toBe('integer');
        expect(typeByCol.get('Price')).toBe('currency');
        expect(typeByCol.get('Score')).toBe('number');
        expect(typeByCol.get('OrderDate')).toBe('date');
        expect(typeByCol.get('UpdatedAt')).toBe('datetime');
        expect(typeByCol.get('Label')).toBe('string');
    });

    it('round-trips multi-sheet XLSX bytes via SpreadsheetEngine.ExportToXlsxBytes -> ParseXlsxBytes', () => {
        const wb = buildWorkbookFromRows([
            {
                Name: 'Customers',
                Rows: [
                    ['CustomerCode', 'FirstName', 'Email', 'Active'],
                    ['CUST-1', 'Alice', 'alice@example.com', true],
                    ['CUST-2', 'Bob 🎉', 'bob@example.com', false],
                ],
            },
            {
                Name: 'Orders',
                Rows: [
                    ['OrderCode', 'CustomerCode', 'TotalAmount'],
                    ['ORD-10', 'CUST-1', 149.95],
                ],
            },
        ]);

        const bytes = SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, { SkipEvaluate: true });
        const sheets = ParseXlsxBytes(bytes, 'commerce.xlsx');

        // Hidden _mj_sheets_meta sheet must be filtered out
        expect(sheets.map(s => s.SheetName)).toEqual(['Customers', 'Orders']);
        expect(sheets[0].Format).toBe('xlsx');
        expect(sheets[0].RowCount).toBe(2);
        expect(sheets[0].Rows[1]['FirstName']).toBe('Bob 🎉');
        expect(sheets[0].Rows[0]['Active']).toBe(true);
        expect(sheets[1].Rows[0]['TotalAmount']).toBe(149.95);

        // Unified entry point should return identical results for .xlsx
        const viaUnified = ParseFlatFileInput({ FileName: 'commerce.xlsx', ContentBytes: bytes });
        expect(viaUnified).toHaveLength(2);
        expect(viaUnified[0].Fingerprint.Hash).toBe(sheets[0].Fingerprint.Hash);
    });
});

// ─── Topological Load Order Tests ────────────────────────────────────

describe('ComputeEntityLoadOrder', () => {
    it('orders a 3-level parent -> child -> grandchild FK graph across mixed-case UUIDs', () => {
        const order = ComputeEntityLoadOrder(createCommerceEntities());

        expect(order.HasCycles).toBe(false);
        expect(order.CycleEntities).toEqual([]);
        expect(order.SelfReferencingEntities).toEqual([]);
        expect(order.OrderedEntityNames).toEqual(['Customers', 'Orders', 'Order Lines']);
        expect(order.Layers.map(l => ({ Name: l.EntityName, Layer: l.Layer }))).toEqual([
            { Name: 'Customers', Layer: 0 },
            { Name: 'Orders', Layer: 1 },
            { Name: 'Order Lines', Layer: 2 },
        ]);
    });

    it('records self-referencing FKs cleanly without flagging a cycle', () => {
        const categories: FlatFileEntityDescriptor = {
            ID: 'D4444444-4444-4444-8444-444444444444',
            Name: 'Categories',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                {
                    Name: 'ParentCategoryID',
                    Type: 'uniqueidentifier',
                    AllowsNull: true,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    RelatedEntityID: 'd4444444-4444-4444-8444-444444444444',
                    RelatedEntityName: 'Categories',
                },
                { Name: 'Name', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
            ],
        };

        const order = ComputeEntityLoadOrder([categories]);
        expect(order.HasCycles).toBe(false);
        expect(order.CycleEntities).toEqual([]);
        expect(order.SelfReferencingEntities).toEqual(['Categories']);
        expect(order.Layers[0].Layer).toBe(0);
    });

    it('detects real 2-node dependency cycles deterministically', () => {
        const entityA: FlatFileEntityDescriptor = {
            ID: 'E1111111-1111-4111-8111-111111111111',
            Name: 'Accounts',
            Fields: [
                {
                    Name: 'PrimaryContactID',
                    Type: 'uniqueidentifier',
                    AllowsNull: true,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    RelatedEntityID: 'E2222222-2222-4222-8222-222222222222',
                    RelatedEntityName: 'Contacts',
                },
            ],
        };
        const entityB: FlatFileEntityDescriptor = {
            ID: 'E2222222-2222-4222-8222-222222222222',
            Name: 'Contacts',
            Fields: [
                {
                    Name: 'AccountID',
                    Type: 'uniqueidentifier',
                    AllowsNull: false,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    RelatedEntityID: 'E1111111-1111-4111-8111-111111111111',
                    RelatedEntityName: 'Accounts',
                },
            ],
        };

        const order = ComputeEntityLoadOrder([entityB, entityA]);
        expect(order.HasCycles).toBe(true);
        expect(order.CycleEntities).toEqual(['Accounts', 'Contacts']);
    });
});

// ─── Grouped-Row Expansion Tests ─────────────────────────────────────

describe('ExpandGroupedRows', () => {
    it('expands Quantity=3 into 3 rows with cent-exact split (10.00 / 3 => 3.34 + 3.33 + 3.33)', () => {
        const result = ExpandGroupedRows(
            [
                { LineID: 'LINE-1', Quantity: '3', Amount: '$10.00' },
                { LineID: 'LINE-2', Quantity: 1, Amount: 25.0 },
                { LineID: 'LINE-3', Quantity: 3, Amount: -10.0 },
            ],
            {
                QuantityColumn: 'Quantity',
                SplitAmountColumns: ['Amount'],
                SequenceFieldName: 'LineSequence',
                ExternalIdSuffixFormat: '#{n}',
            },
            'orders.csv',
            'orders'
        );

        expect(result.Issues).toEqual([]);
        expect(result.ExpandedRecordCount).toBe(4); // (3-1) + (1-1) + (3-1)
        expect(result.Rows).toHaveLength(7);

        const firstThree = result.Rows.slice(0, 3);
        const amounts = firstThree.map(r => r.Values['Amount'] as number);
        expect(amounts).toEqual([3.34, 3.33, 3.33]);
        expect(Math.round(amounts.reduce((a, b) => a + b, 0) * 100)).toBe(1000);
        expect(firstThree.map(r => r.Values['LineSequence'])).toEqual([1, 2, 3]);
        expect(firstThree.map(r => FormatExpandedExternalId('LINE-1', r.ExpansionIndex ?? 0))).toEqual([
            'LINE-1#1',
            'LINE-1#2',
            'LINE-1#3',
        ]);

        const negativeThree = result.Rows.slice(4, 7).map(r => r.Values['Amount'] as number);
        expect(negativeThree).toEqual([-3.34, -3.33, -3.33]);
        expect(Math.round(negativeThree.reduce((a, b) => a + b, 0) * 100)).toBe(-1000);
    });

    it('flags Quantity <= 0, fractional quantities, and quantities exceeding MaxExpansionPerRow', () => {
        const result = ExpandGroupedRows(
            [
                { LineID: 'L1', Quantity: '0', Amount: '10.00' },
                { LineID: 'L2', Quantity: '-2', Amount: '10.00' },
                { LineID: 'L3', Quantity: '1.5', Amount: '10.00' },
                { LineID: 'L4', Quantity: '25', Amount: '10.00' },
            ],
            {
                QuantityColumn: 'Quantity',
                MaxExpansionPerRow: 10,
                SplitAmountColumns: ['Amount'],
            },
            'orders.csv',
            'orders'
        );

        expect(result.Rows).toHaveLength(0);
        expect(result.Issues).toHaveLength(4);
        expect(result.Issues.map(i => i.Code)).toEqual([
            'INVALID_EXPANSION_QUANTITY',
            'INVALID_EXPANSION_QUANTITY',
            'INVALID_EXPANSION_QUANTITY',
            'EXPANSION_LIMIT_EXCEEDED',
        ]);
    });
});

// ─── Split, Cross-Link, Deduplication & Pre-Flight Tests ─────────────

describe('SplitAndLinkRows & RunPreflightValidation', () => {
    it('splits combined wide rows into deduped parents and expanded children in topological order', () => {
        const csv = [
            'CustCode,FirstName,LastName,Email,OrderCode,OrderDate,OrderTotal,LineCode,ProductSKU,Qty,LineTotal',
            'C1,Alice,Smith,alice@example.com,O1,2026-04-01,10.00,L1,SKU-A,3,10.00',
            'C1,Alice,Smith,alice@example.com,O1,2026-04-01,10.00,L2,SKU-B,1,5.00',
        ].join('\n');

        const sheet = ParseDelimitedText(csv, { FileName: 'combined.csv', SheetName: 'Combined' });
        const entities = createCommerceEntities();

        const spec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: sheet.Fingerprint.Hash,
            Name: 'Combined Commerce Import',
            RejectOnValidationError: true,
            EntitySlices: [
                {
                    SliceID: 'slice-customers',
                    SourceFileName: 'combined.csv',
                    SourceSheetName: 'Combined',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['CustCode'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'LastName', DestinationField: 'LastName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                },
                {
                    SliceID: 'slice-orders',
                    SourceFileName: 'combined.csv',
                    SourceSheetName: 'Combined',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderCode'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'OrderTotal', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'CustomerID',
                            ParentEntityName: 'Customers',
                            SourceParentKeyColumn: 'CustCode',
                            IsRequired: true,
                        },
                    ],
                },
                {
                    SliceID: 'slice-lines',
                    SourceFileName: 'combined.csv',
                    SourceSheetName: 'Combined',
                    TargetEntityName: 'Order Lines',
                    ExternalKeyColumns: ['LineCode'],
                    FieldMappings: [
                        { SourceColumn: 'ProductSKU', DestinationField: 'ProductSKU' },
                        { SourceColumn: 'LineTotal', DestinationField: 'UnitPrice' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'OrderID',
                            ParentEntityName: 'Orders',
                            SourceParentKeyColumn: 'OrderCode',
                            IsRequired: true,
                        },
                    ],
                    RowExpansion: {
                        QuantityColumn: 'Qty',
                        SplitAmountColumns: ['LineTotal'],
                        SequenceFieldName: 'LineSequence',
                    },
                },
            ],
        };

        const plan = SplitAndLinkRows([sheet], spec, entities);

        expect(plan.DryRun.IsValid).toBe(true);
        expect(plan.DryRun.ErrorCount).toBe(0);
        expect(plan.LoadOrder.OrderedEntityNames).toEqual(['Customers', 'Orders', 'Order Lines']);
        // Repeated customer and order rows collapsed automatically on shared sheet
        expect(plan.PlannedByEntity.get('Customers')).toHaveLength(1);
        expect(plan.PlannedByEntity.get('Orders')).toHaveLength(1);
        expect(plan.DryRun.DeduplicatedCount).toBe(2);
        // 3 expanded from L1 + 1 from L2 = 4 order lines
        const lines = plan.PlannedByEntity.get('Order Lines') ?? [];
        expect(lines).toHaveLength(4);
        expect(lines.map(l => l.ExternalID)).toEqual(['L1#1', 'L1#2', 'L1#3', 'L2']);
        expect(lines.slice(0, 3).map(l => l.Fields['UnitPrice'])).toEqual([3.34, 3.33, 3.33]);
    });

    it('cross-links separate files and accepts parents provided via existingParentKeysByEntity', () => {
        const ordersSheet = ParseDelimitedText(
            'OrderCode,CustCode,OrderDate,TotalAmount\nORD-1,CUST-EXISTING,2026-04-02,75.50\n',
            { FileName: 'orders.csv', SheetName: 'orders' }
        );
        const entities = createCommerceEntities();
        const spec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: ordersSheet.Fingerprint.Hash,
            Name: 'Orders Against Existing Customers',
            RejectOnValidationError: true,
            EntitySlices: [
                {
                    SliceID: 'slice-orders',
                    SourceFileName: 'orders.csv',
                    SourceSheetName: 'orders',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderCode'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'CustomerID',
                            ParentEntityName: 'Customers',
                            SourceParentKeyColumn: 'CustCode',
                            IsRequired: true,
                        },
                    ],
                },
            ],
        };

        // Without existing parent keys -> dangling reference error
        const withoutExisting = SplitAndLinkRows([ordersSheet], spec, entities);
        expect(withoutExisting.DryRun.IsValid).toBe(false);
        expect(withoutExisting.DryRun.Issues.some(i => i.Code === 'DANGLING_PARENT_REFERENCE')).toBe(true);

        // With existing parent keys from prior sync (different case) -> valid
        const existingMap = new Map<string, Set<string>>([
            ['Customers', new Set(['cust-existing'])],
        ]);
        const withExisting = SplitAndLinkRows([ordersSheet], spec, entities, existingMap);
        expect(withExisting.DryRun.IsValid).toBe(true);
        expect(withExisting.DryRun.ErrorCount).toBe(0);
    });

    it('rejects missing required fields, bad data types, max-length violations, and duplicate keys on pre-flight', () => {
        const csv = [
            'OrderCode,CustCode,OrderDate,TotalAmount,ProductSKU',
            'ORD-1,CUST-1,not-a-date,not-a-number,THIS-SKU-IS-WAY-TOO-LONG-FOR-20-CHARS',
            'ORD-1,CUST-MISSING,2026-04-05,50.00,',
        ].join('\n');

        const sheet = ParseDelimitedText(csv, { FileName: 'bad.csv', SheetName: 'bad' });
        const entities = createCommerceEntities();

        const spec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: sheet.Fingerprint.Hash,
            Name: 'Bad Orders',
            RejectOnValidationError: true,
            EntitySlices: [
                {
                    SliceID: 's-orders',
                    SourceFileName: 'bad.csv',
                    SourceSheetName: 'bad',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderCode'],
                    DeduplicateWithinFile: false,
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'CustomerID',
                            ParentEntityName: 'Customers',
                            SourceParentKeyColumn: 'CustCode',
                            IsRequired: true,
                        },
                    ],
                },
                {
                    SliceID: 's-lines',
                    SourceFileName: 'bad.csv',
                    SourceSheetName: 'bad',
                    TargetEntityName: 'Order Lines',
                    ExternalKeyColumns: ['OrderCode', 'ProductSKU'],
                    FieldMappings: [
                        { SourceColumn: 'ProductSKU', DestinationField: 'ProductSKU' },
                        { SourceColumn: 'TotalAmount', DestinationField: 'UnitPrice' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'OrderID',
                            ParentEntityName: 'Orders',
                            SourceParentKeyColumn: 'OrderCode',
                            IsRequired: true,
                        },
                    ],
                },
            ],
        };

        const existingCustomers = new Map<string, Set<string>>([['Customers', new Set(['CUST-1'])]]);
        const plan = SplitAndLinkRows([sheet], spec, entities, existingCustomers);
        const report = RunPreflightValidation(plan, entities, existingCustomers);

        expect(report.IsValid).toBe(false);
        const codes = new Set(report.Issues.map(i => i.Code));
        expect(codes.has('INVALID_FIELD_TYPE')).toBe(true);
        expect(codes.has('MAX_LENGTH_EXCEEDED')).toBe(true);
        expect(codes.has('DUPLICATE_EXTERNAL_KEY')).toBe(true);
        expect(codes.has('DANGLING_PARENT_REFERENCE')).toBe(true);
        expect(codes.has('MISSING_REQUIRED_FIELD')).toBe(true);
        expect(codes.has('MISSING_EXTERNAL_KEY')).toBe(true);
    });
});

// ─── Layout Fingerprinting, Heuristics & AI Suggestion Tests ─────────

describe('Layout Fingerprints, Heuristics & AI Suggestion Validation', () => {
    it('computes identical fingerprints across whitespace/casing/punctuation and column reorder', () => {
        const fp1 = ComputeLayoutFingerprint(['First Name', 'Last Name', 'Email Address']);
        const fp2 = ComputeLayoutFingerprint(['  first_name ', 'LAST-NAME', 'email_address']);
        const fp3 = ComputeLayoutFingerprint(['Email Address', 'First Name', 'Last Name']);
        const fpDifferent = ComputeLayoutFingerprint(['First Name', 'Last Name', 'Phone']);

        expect(fp1.Hash).toBe(fp2.Hash);
        expect(fp1.Hash).toBe(fp3.Hash);
        expect(fp1.Hash).not.toBe(fpDifferent.Hash);
        expect(fp1.Hash).toHaveLength(16);
    });

    it('matches saved layout first and falls back to heuristics when no layout matches', () => {
        const sheet = ParseDelimitedText(
            'fname,surname,email_address\nAlice,Smith,alice@example.com\n',
            { FileName: 'customers.csv', SheetName: 'Customers' }
        );
        const entities = createCommerceEntities();

        // Heuristic fallback when no saved layout
        const heuristic = SuggestColumnMappings([sheet], entities, []);
        expect(heuristic.MatchedSavedLayout).toBeNull();
        expect(heuristic.Suggestions.find(s => s.SourceColumn === 'fname')?.SuggestedFieldName).toBe('FirstName');
        expect(heuristic.Suggestions.find(s => s.SourceColumn === 'surname')?.SuggestedFieldName).toBe('LastName');
        expect(heuristic.Suggestions.find(s => s.SourceColumn === 'email_address')?.SuggestedFieldName).toBe('Email');

        // Saved layout match takes precedence with Confidence = 1.0
        const savedLayout: FlatFileSavedLayout = {
            LayoutID: 'layout-cust-v1',
            Name: 'Standard Customer Export',
            FingerprintHash: sheet.Fingerprint.Hash,
            NormalizedHeaders: sheet.Fingerprint.NormalizedHeaders,
            UpdatedAt: '2026-04-01T00:00:00Z',
            UsageCount: 4,
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: sheet.Fingerprint.Hash,
                Name: 'Standard Customer Export',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's1',
                        SourceFileName: 'customers.csv',
                        SourceSheetName: 'Customers',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['email_address'],
                        FieldMappings: [
                            { SourceColumn: 'fname', DestinationField: 'FirstName' },
                            { SourceColumn: 'surname', DestinationField: 'LastName' },
                            { SourceColumn: 'email_address', DestinationField: 'Email' },
                        ],
                    },
                ],
            },
        };

        const fromSaved = SuggestColumnMappings([sheet], entities, [savedLayout]);
        expect(fromSaved.MatchedSavedLayout?.LayoutID).toBe('layout-cust-v1');
        expect(fromSaved.Suggestions).toHaveLength(3);
        expect(fromSaved.Suggestions.every(s => s.MatchedBy === 'saved-layout' && s.Confidence === 1)).toBe(true);
    });

    it('builds PII-minimized AI prompts and strictly rejects hallucinated AI suggestions', () => {
        const sheet = ParseDelimitedText(
            'CustEmail,OrderDt\nalice.secret@example.com,2026-04-10\n',
            { FileName: 'sales.csv', SheetName: 'Sales' }
        );
        const entities = createCommerceEntities();

        const payload = BuildAiColumnMappingPromptPayload([sheet], entities);
        expect(payload.SourceSheets[0].Columns[0].SampleValues[0]).toBe('a***@example.com');

        const aiRawJson = '```json\n' + JSON.stringify({
            Suggestions: [
                {
                    SourceColumn: 'CustEmail',
                    SourceSheetName: 'Sales',
                    SuggestedEntityName: 'Customers',
                    SuggestedFieldName: 'Email',
                    Confidence: 0.94,
                    Rationale: 'Customer email column',
                },
                {
                    // Hallucinated source column -> must be rejected
                    SourceColumn: 'NonExistentColumn',
                    SourceSheetName: 'Sales',
                    SuggestedEntityName: 'Customers',
                    SuggestedFieldName: 'FirstName',
                    Confidence: 0.99,
                    Rationale: 'Hallucinated column',
                },
                {
                    // Hallucinated entity field -> must be rejected
                    SourceColumn: 'OrderDt',
                    SourceSheetName: 'Sales',
                    SuggestedEntityName: 'Orders',
                    SuggestedFieldName: 'InventedField',
                    Confidence: 0.91,
                    Rationale: 'Hallucinated field',
                },
                {
                    // Hallucinated entity -> must be rejected
                    SourceColumn: 'OrderDt',
                    SourceSheetName: 'Sales',
                    SuggestedEntityName: 'MadeUpEntity',
                    SuggestedFieldName: 'OrderDate',
                    Confidence: 0.88,
                    Rationale: 'Hallucinated entity',
                },
            ],
        }) + '\n```';

        const validated = ParseAiColumnMappingSuggestions(aiRawJson, [sheet], entities);
        expect(validated).toHaveLength(1);
        expect(validated[0]).toMatchObject({
            SourceColumn: 'CustEmail',
            SuggestedEntityName: 'Customers',
            SuggestedFieldName: 'Email',
            Confidence: 0.94,
            MatchedBy: 'ai',
        });
    });
});
