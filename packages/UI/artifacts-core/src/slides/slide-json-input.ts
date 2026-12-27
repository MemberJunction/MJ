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

function validateRegion(raw: JsonValue, path: string, errors: Errors) {
    const region = objectField(raw, path, errors);
    checkTypes(region, path, errors, ['RegionID','Label','MarkdownContent','BigNumberValue','BigNumberLabel',
        'BigNumberDelta','ImageUrl','ImageAlt','QuoteAttribution','LockedByUserID']);
    checkTypes(region, path, errors, ['Locked','AllowEditors'], 'boolean');
    checkTypes(region, path, errors, ['RevealStep'], 'number');
    choices(region, path, errors, {
        Kind: ['rich-text','mj-block','callout','table','image','big-number','quote'],
        CalloutTone: ['NOTE','TIP','IMPORTANT','WARNING','CAUTION']
    });
    if ('Visual' in region) visualFields(region.Visual, path + '.Visual', errors, true);
    if ('BlockSpec' in region) {
        const block = objectField(region.BlockSpec, path + '.BlockSpec', errors);
        checkTypes(block, path + '.BlockSpec', errors, ['Title','BlockID','Kind','Mode','EntityName','QueryName']);
        for (const key of ['BlockID','Kind','Mode']) if (!block[key]) errors.push(`${path}.BlockSpec.${key} is required`);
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
    else root.Slides.forEach((slide, i) => validateSlide(slide, `Slides[${i}]`, errors));
    return { Valid: errors.length === 0, Errors: errors };
}
