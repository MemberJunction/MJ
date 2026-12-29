import { IsValidEmbedChrome, IsValidSnapshotPolicy } from '../common/embed-policy.js';
import { NormalizeUuid } from '../common/uuid.js';
import { ParseDocumentBlocks, type DocumentBlockSpec } from '../docs/document-blocks.js';
import { IsSlideLayoutKind } from './slide-deck-engine.js';

type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
interface JsonObject { [field: string]: JsonValue }
type Errors = string[];

function objectField(value: JsonValue, path: string, errors: Errors): JsonObject {
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    errors.push(`${path} must be an object`);
    return {};
}

function checkTypes(record: JsonObject, path: string, errors: Errors, fields: string[], type = 'string') {
    for (const field of fields) {
        if (field in record && typeof record[field] !== type) errors.push(`${path}.${field} must be a ${type}`);
    }
}

function choices(record: JsonObject, path: string, errors: Errors, fields: Record<string, readonly string[]>) {
    for (const [field, values] of Object.entries(fields)) {
        const value = record[field];
        if (field in record && (typeof value !== 'string' || !values.includes(value))) {
            errors.push(`${path}.${field} must be one of ${values.join(', ')}`);
        }
    }
}

function visualFields(raw: JsonValue, path: string, errors: Errors, region = false) {
    const visual = objectField(raw, path, errors);
    if (region) {
        checkTypes(visual, path, errors, ['Role']);
        choices(visual, path, errors, { Emphasis: ['normal','primary','secondary'], Alignment: ['start','center','end'] });
        const columns = visual.NumericColumns;
        if ('NumericColumns' in visual && (!Array.isArray(columns) || columns.some(col => typeof col !== 'string'))) {
            errors.push(`${path}.NumericColumns must be an array of strings`);
        }
        return;
    }
    choices(visual, path, errors, {
        Surface: ['light','dark','brand-hero','tinted'], FitPolicy: ['fixed','auto'],
        Motif: ['accent-rail','top-ribbon','corner-glow','editorial-rule','minimal']
    });
    checkTypes(visual, path, errors, ['SectionOrdinal']);
    if ('AxisLabels' in visual) {
        const axes = objectField(visual.AxisLabels, path + '.AxisLabels', errors);
        checkTypes(axes, path + '.AxisLabels', errors, ['Horizontal', 'Vertical']);
    }
    if ('ImageFocalPoint' in visual) {
        const point = objectField(visual.ImageFocalPoint, path + '.ImageFocalPoint', errors);
        for (const axis of ['X', 'Y']) {
            const value = point[axis];
            if (typeof value !== 'number' || value < 0 || value > 1) errors.push(`${path}.ImageFocalPoint.${axis} must be between 0 and 1`);
        }
    }
}

function validateView(record: JsonObject, path: string, errors: Errors) {
    checkTypes(record, path, errors, ['EntityName', 'ViewID', 'ViewName', 'ViewTypeID', 'ViewTypeName']);
    if (record.ViewTypeOverride !== null) checkTypes(record, path, errors, ['ViewTypeOverride']);
    if ('DisplayState' in record && typeof record.DisplayState !== 'string') {
        objectField(record.DisplayState, path + '.DisplayState', errors);
    }
    choices(record, path, errors, { EmbedDisplayMode: ['live', 'card', 'snapshot'] });
}

function validateSnapshot(raw: JsonValue, path: string, errors: Errors) {
    const snap = objectField(raw, path, errors);
    validateView(snap, path, errors);
    for (const key of ['FrozenAt', 'FrozenByUserID', 'FrozenByUserName']) {
        if (typeof snap[key] !== 'string') errors.push(`${path}.${key} must be a string`);
    }
    checkTypes(snap, path, errors, ['ArtifactContentSnapshot', 'ArtifactTypeSnapshot', 'SnapshotContentHash']);
    if (typeof snap.SecurityWarningAcknowledged !== 'boolean') errors.push(path + '.SecurityWarningAcknowledged must be boolean');
    if (typeof snap.TotalRowCount !== 'number' || !Number.isSafeInteger(snap.TotalRowCount) || snap.TotalRowCount < 0) {
        errors.push(path + '.TotalRowCount must be a nonnegative integer');
    }
    if ('Binding' in snap) checkTypes(objectField(snap.Binding, path + '.Binding', errors),
        path + '.Binding', errors, ['ArtifactID', 'BlockID', 'Kind', 'SourceTargetID']);
    if (!Array.isArray(snap.Rows)) errors.push(path + '.Rows must be an array');
    else snap.Rows.forEach((row, i) => objectField(row, `${path}.Rows[${i}]`, errors));
    if (!Array.isArray(snap.Columns)) errors.push(path + '.Columns must be an array');
    else snap.Columns.forEach((rawColumn, i) => {
        const location = `${path}.Columns[${i}]`;
        const column = objectField(rawColumn, location, errors);
        if (typeof column.Name !== 'string' || typeof column.DisplayName !== 'string') errors.push(location + ' needs Name and DisplayName');
        checkTypes(column, location, errors, ['Type', 'TargetEntityName', 'RecordIDFieldName', 'TargetEntityIcon']);
        checkTypes(column, location, errors, ['IsPrimaryKey', 'IsNameField', 'IsForeignKey'], 'boolean');
    });
}

function validateEmbed(record: JsonObject, path: string, errors: Errors) {
    if ('EmbedChrome' in record && !IsValidEmbedChrome(record.EmbedChrome)) errors.push(path + '.EmbedChrome is invalid');
    if ('RenditionID' in record && (typeof record.RenditionID !== 'string' || !record.RenditionID.trim())) {
        errors.push(path + '.RenditionID must be a nonempty string');
    }
    if ('SnapshotPolicy' in record && !IsValidSnapshotPolicy(record.SnapshotPolicy)) errors.push(path + '.SnapshotPolicy is invalid');
    if ('MediaPlayback' in record) {
        const playback = objectField(record.MediaPlayback, path + '.MediaPlayback', errors);
        for (const [key, value] of Object.entries(playback)) {
            if (!['AutoplayMuted', 'Loop', 'ShowControls'].includes(key) || typeof value !== 'boolean') {
                errors.push(path + '.MediaPlayback.' + key + ' is invalid');
            }
        }
    }
}

function validateBlock(raw: JsonValue, path: string, errors: Errors) {
    const block = objectField(raw, path, errors);
    for (const key of ['BlockID', 'Kind', 'Mode']) {
        const value = block[key];
        if (typeof value !== 'string' || !value.trim()) errors.push(`${path}.${key} is required`);
    }
    validateView(block, path, errors);
    validateEmbed(block, path, errors);
    checkTypes(block, path, errors, ['Title', 'ExtraFilter', 'OrderBy', 'QueryID', 'QueryName', 'CategoryPath', 'XColumn',
        'DashboardID', 'DashboardPartID', 'PartID', 'DashboardName', 'ComponentID', 'ComponentName', 'ArtifactID',
        'ArtifactType', 'SheetID', 'SheetChartID', 'SheetRange', 'LockedByUserID']);
    if (block.VersionID !== null) checkTypes(block, path, errors, ['VersionID']);
    checkTypes(block, path, errors, ['HeightPx', 'MaxRows', 'PageSize'], 'number');
    checkTypes(block, path, errors, ['Collapsed', 'Locked'], 'boolean');
    choices(block, path, errors, {
        Kind: ['EntityView', 'SavedQuery', 'DashboardPart', 'InteractiveComponent', 'Artifact'], Mode: ['Live', 'Frozen'],
        DisplayMode: ['grid', 'cards', 'summary', 'table', 'chart', 'kpi'], ChartType: ['bar', 'line', 'pie', 'area'],
        EmbedMode: ['Inline', 'Link']
    });
    for (const key of ['Parameters', 'ComponentSpec']) if (key in block) objectField(block[key], path + '.' + key, errors);
    for (const key of ['Fields', 'YColumns']) {
        const fields = block[key];
        if (key in block && (!Array.isArray(fields) || fields.some(f => typeof f !== 'string' || !f.trim()))) {
            errors.push(`${path}.${key} must be an array of field names`);
        }
    }
    if (typeof block.XColumn === 'string' && !block.XColumn.trim()) errors.push(path + '.XColumn must name a field');
    if (block.FrozenSnapshot != null) validateSnapshot(block.FrozenSnapshot, path + '.FrozenSnapshot', errors);
}

/** Validate typed export input too, since persisted versions can predate source validation. */
export function SlideBlockInputErrors(block: DocumentBlockSpec, path: string): string[] {
    const errors: Errors = [];
    validateBlock(JSON.parse(JSON.stringify(block)), path, errors);
    return errors;
}

/** The defaults here must be identical to the ones used in ParseDeckSpec and Yjs. */
export function SlideIdentityErrors(slides: readonly { SlideID?: string; Regions?: readonly { RegionID?: string }[] }[]): string[] {
    const errors: Errors = [];
    const ids = new Set<string>();
    slides.forEach((slide, index) => {
        const id = NormalizeUuid(slide?.SlideID) || `slide-${index + 1}`;
        if (ids.has(id)) errors.push(`Duplicate SlideID at Slides[${index}]: ${id}`);
        ids.add(id);
        const regions = new Set<string>();
        if (Array.isArray(slide?.Regions)) slide.Regions.forEach((region, i) => {
            const key = NormalizeUuid(region?.RegionID) || `region-${i + 1}`;
            if (regions.has(key)) errors.push(`Duplicate RegionID at Slides[${index}].Regions[${i}]: ${key}`);
            regions.add(key);
        });
    });
    return errors;
}

function validateRegion(raw: JsonValue, path: string, errors: Errors) {
    const region = objectField(raw, path, errors);
    validateEmbed(region, path, errors);
    checkTypes(region, path, errors, ['RegionID','Label','MarkdownContent','BigNumberValue','BigNumberLabel',
        'BigNumberDelta','ImageUrl','ImageAlt','QuoteAttribution','LockedByUserID']);
    checkTypes(region, path, errors, ['Locked','AllowEditors'], 'boolean');
    checkTypes(region, path, errors, ['RevealStep'], 'number');
    choices(region, path, errors, {
        Kind: ['rich-text','mj-block','callout','table','image','big-number','quote'],
        CalloutTone: ['NOTE','TIP','IMPORTANT','WARNING','CAUTION']
    });
    if ('Visual' in region) visualFields(region.Visual, path + '.Visual', errors, true);
    if ('BlockSpec' in region) validateBlock(region.BlockSpec, path + '.BlockSpec', errors);
    if (typeof region.MarkdownContent === 'string') {
        for (const segment of ParseDocumentBlocks(region.MarkdownContent)) {
            if (segment.BlockSpec) errors.push(...SlideBlockInputErrors(segment.BlockSpec, path + '.MarkdownContent line ' + segment.StartLine));
        }
    }
}

function validateSlide(raw: JsonValue, path: string, errors: Errors) {
    const slide = objectField(raw, path, errors);
    checkTypes(slide, path, errors, ['SlideID','Title','Subtitle','SpeakerNotes','LockedByUserID']);
    checkTypes(slide, path, errors, ['Locked','Hidden','AllowEditors'], 'boolean');
    checkTypes(slide, path, errors, ['SlideNumber'], 'number');
    choices(slide, path, errors, { Transition: ['none','fade','slide','zoom'] });
    if (typeof slide.Layout !== 'string' || !IsSlideLayoutKind(slide.Layout)) errors.push(path + '.Layout must name a slide layout');
    if ('Visual' in slide) visualFields(slide.Visual, path + '.Visual', errors);
    if (Array.isArray(slide.Regions)) slide.Regions.forEach((r,i) => validateRegion(r, `${path}.Regions[${i}]`, errors));
    else if ('Regions' in slide) errors.push(path + '.Regions must be an array');
}

/** Strict source editor boundary. Legacy artifact loading separately normalizes scalar values. */
export function ValidateSlideDeckJsonInput(input: string | object): { Valid: boolean; Errors: string[] } {
    const errors: Errors = [];
    let parsed: JsonValue;
    try { parsed = JSON.parse(typeof input === 'string' ? input : JSON.stringify(input)); }
    catch { return { Valid: false, Errors: ['Invalid JSON'] }; }
    const root = objectField(parsed, 'Deck', errors);
    checkTypes(root, 'Deck', errors, ['DeckID','Title','Subtitle','UpdatedAt']);
    choices(root, 'Deck', errors, { AspectRatio: ['16:9','4:3'], SchemaVersion: ['1.0'] });
    if ('Master' in root) {
        const master = objectField(root.Master, 'Master', errors);
        checkTypes(master, 'Master', errors, ['HeaderText','FooterText','OrganizationName','LogoUrl','BrandKitID','BrandKitVersionID','LegalFooterText']);
        checkTypes(master, 'Master', errors, ['ShowSlideNumbers','ShowDate'], 'boolean');
    }
    if ('Theme' in root) {
        const theme = objectField(root.Theme, 'Theme', errors);
        checkTypes(theme, 'Theme', errors, ['ThemeID','Name','PrimaryColor','AccentColor','BackgroundColor','SurfaceColor','TextColor',
            'MutedTextColor','HeadingFont','BodyFont','LogoDataUri','BrandName','BrandKitID','SecondaryGradientColor']);
        checkTypes(theme, 'Theme', errors, ['CardRadiusPx'], 'number');
        if ('LogoVariants' in theme) checkTypes(objectField(theme.LogoVariants, 'Theme.LogoVariants', errors),
            'Theme.LogoVariants', errors, ['ForDarkSurface','ForLightSurface']);
    }
    if (!Array.isArray(root.Slides) || !root.Slides.length) errors.push('Slides must be a non-empty array');
    else {
        root.Slides.forEach((slide, i) => validateSlide(slide, `Slides[${i}]`, errors));
        if (!errors.length) errors.push(...SlideIdentityErrors(root.Slides as JsonObject[]));
    }
    return { Valid: errors.length === 0, Errors: errors };
}
