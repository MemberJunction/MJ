import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, Output } from '@angular/core';
import {
    BlockRegistry,
    CompileBrandKitCssVariables,
    ContrastReport,
    IBlockDefinition,
    IBrandKitStyleInput,
    IBrandWebTokensInput,
    IPageBlock,
    IPageSpec,
    IPageVariantOverride,
    IsPageJsonObject,
    ListVariantKeys,
    MAX_VARIANT_KEY_LENGTH,
    PageJsonObject,
    PageJsonValue,
    PageSpecDiagnostic,
    ValidatePageSpec,
} from '@memberjunction/public-pages-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    AddBlockToSpec,
    AddVariantOverride,
    BlockPropField,
    BlockPropItemField,
    BuildBlockPalette,
    BuildPropFields,
    ClonePageSpec,
    CreateEmptyPageSpec,
    CreateObjectListItem,
    FindBlock,
    FormatJsonValue,
    IsSameBlockID,
    IsValidVariantKey,
    MoveBlockInSpec,
    PaletteGroup,
    ParseJsonInput,
    ParseNumberInput,
    PropValueAsBoolean,
    PropValueAsObjectList,
    PropValueAsStringList,
    PropValueAsText,
    RemoveBlockFromSpec,
    RemoveVariantOverride,
    SetBlockProp,
    SetVariantBlockHidden,
    SetVariantBlockPropOverrides,
    SetVariantText,
} from '../page-spec-editing';

/**
 * `<mj-page-block-editor>` — registry-driven editor for one `IPageSpec`.
 *
 * Presentational (L1): no data access. Holds the spec as immutable state and emits a fresh copy on
 * every edit through `SpecChange`, plus the live `ValidatePageSpec` findings through
 * `DiagnosticsChange`. Prop inputs are generated from each block's `BlockPropSchema.Kind`; the
 * WCAG contrast audit comes from `CompileBrandKitCssVariables` over the supplied BrandKit tokens.
 */
@Component({
    standalone: true,
    selector: 'mj-page-block-editor',
    imports: [MJButtonDirective],
    templateUrl: './page-block-editor.component.html',
    styleUrls: ['./page-block-editor.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageBlockEditorComponent {
    private readonly cdr = inject(ChangeDetectorRef);

    private _spec: IPageSpec = CreateEmptyPageSpec();
    private _registry: BlockRegistry = BlockRegistry.Default;
    private _brandStyle: IBrandKitStyleInput | null = null;
    private _brandWebTokens: IBrandWebTokensInput | null = null;

    /** The spec being edited. The editor works on its own copy; edits arrive via `SpecChange`. */
    @Input()
    set Spec(value: IPageSpec | null | undefined) {
        this._spec = value ? ClonePageSpec(value) : CreateEmptyPageSpec();
        this.refreshDerivedState();
    }
    get Spec(): IPageSpec {
        return this._spec;
    }

    /** Block registry backing the palette and prop schemas. Defaults to `BlockRegistry.Default`. */
    @Input()
    set Registry(value: BlockRegistry | null | undefined) {
        this._registry = value ?? BlockRegistry.Default;
        this.Palette = BuildBlockPalette(this._registry);
        this.refreshDerivedState();
    }
    get Registry(): BlockRegistry {
        return this._registry;
    }

    /** BrandKit style (palette + typography) audited for WCAG contrast. */
    @Input()
    set BrandStyle(value: IBrandKitStyleInput | null | undefined) {
        this._brandStyle = value ?? null;
        this.refreshContrast();
    }
    get BrandStyle(): IBrandKitStyleInput | null {
        return this._brandStyle;
    }

    /** BrandKit web tokens (radius, density, button shape) fed to the CSS compiler. */
    @Input()
    set BrandWebTokens(value: IBrandWebTokensInput | null | undefined) {
        this._brandWebTokens = value ?? null;
        this.refreshContrast();
    }
    get BrandWebTokens(): IBrandWebTokensInput | null {
        return this._brandWebTokens;
    }

    /** When true every control is disabled (for example a published version). */
    @Input() Readonly = false;

    /** Emits a fresh spec copy after every edit. */
    @Output() SpecChange = new EventEmitter<IPageSpec>();
    /** Emits the current `ValidatePageSpec` errors + warnings after every edit. */
    @Output() DiagnosticsChange = new EventEmitter<PageSpecDiagnostic[]>();

    public Palette: PaletteGroup[] = BuildBlockPalette(BlockRegistry.Default);
    public Diagnostics: PageSpecDiagnostic[] = [];
    public Contrast: ContrastReport | null = null;
    public SelectedBlockID: string | null = null;
    public SelectedFields: BlockPropField[] = [];
    public VariantKeys: string[] = [];
    public SelectedVariantKey: string | null = null;
    public NewVariantKey = '';
    /** `maxlength` for the new-variant-key input (matches `MJ: Split Test Variants.VariantKey`). */
    public readonly MaxVariantKeyLength = MAX_VARIANT_KEY_LENGTH;
    public VariantError: string | null = null;
    /** Per-input JSON parse errors keyed by `<blockID>.<propKey>` (or `variant.<key>.<blockID>`). */
    public JsonErrors: Record<string, string> = {};

    // ── Derived view state ────────────────────────────────────────────────────────────────────

    public get Blocks(): IPageBlock[] {
        return this._spec.Blocks;
    }

    public get SelectedBlock(): IPageBlock | null {
        return FindBlock(this._spec.Blocks, this.SelectedBlockID);
    }

    public get SelectedDefinition(): IBlockDefinition | null {
        const block = this.SelectedBlock;
        return block ? this._registry.Get(block.Type) : null;
    }

    public get SelectedVariant(): IPageVariantOverride | null {
        return this.SelectedVariantKey ? (this._spec.VariantOverrides?.[this.SelectedVariantKey] ?? null) : null;
    }

    public get ErrorCount(): number {
        return this.Diagnostics.filter((d) => d.Severity === 'error').length;
    }

    public get WarningCount(): number {
        return this.Diagnostics.filter((d) => d.Severity === 'warning').length;
    }

    public BlockDisplayName(block: IPageBlock): string {
        return this._registry.Get(block.Type)?.DisplayName ?? block.Type;
    }

    public BlockHasErrors(block: IPageBlock): boolean {
        const index = this._spec.Blocks.indexOf(block);
        const prefix = `Blocks[${index}]`;
        return this.Diagnostics.some((d) => d.Severity === 'error' && (d.Path === prefix || d.Path.startsWith(`${prefix}.`)));
    }

    public IsSelectedBlock(block: IPageBlock): boolean {
        return IsSameBlockID(block.ID, this.SelectedBlockID);
    }

    public IsBlockHiddenInVariant(blockID: string): boolean {
        return (this.SelectedVariant?.HiddenBlockIDs ?? []).some((id) => IsSameBlockID(id, blockID));
    }

    public VariantOverrideJson(blockID: string): string {
        return FormatJsonValue(this.SelectedVariant?.BlockPropOverrides?.[blockID]);
    }

    // Template value adapters (the core helpers, exposed to the template).
    public readonly AsText = PropValueAsText;
    public readonly AsBoolean = PropValueAsBoolean;
    public readonly AsStringList = PropValueAsStringList;
    public readonly AsObjectList = PropValueAsObjectList;
    public readonly AsJson = FormatJsonValue;

    public ItemValue(item: PageJsonObject, field: BlockPropItemField): PageJsonValue | undefined {
        return item[field.Key];
    }

    public JsonErrorFor(key: string): string | null {
        return this.JsonErrors[key] ?? null;
    }

    // ── Block operations ──────────────────────────────────────────────────────────────────────

    public AddBlock(type: string): void {
        if (this.Readonly) {
            return;
        }
        const result = AddBlockToSpec(this._spec, this._registry, type);
        if (result) {
            this.SelectedBlockID = result.BlockID;
            this.commit(result.Spec);
        }
    }

    public SelectBlock(blockID: string): void {
        this.SelectedBlockID = IsSameBlockID(this.SelectedBlockID, blockID) ? null : blockID;
        this.refreshSelectedFields();
        this.cdr.markForCheck();
    }

    public MoveBlock(blockID: string, delta: number): void {
        if (!this.Readonly) {
            this.commit(MoveBlockInSpec(this._spec, blockID, delta));
        }
    }

    public RemoveBlock(blockID: string): void {
        if (this.Readonly) {
            return;
        }
        if (IsSameBlockID(this.SelectedBlockID, blockID)) {
            this.SelectedBlockID = null;
        }
        this.commit(RemoveBlockFromSpec(this._spec, blockID));
    }

    // ── Prop editing ──────────────────────────────────────────────────────────────────────────

    public OnTextPropInput(key: string, text: string): void {
        this.updateSelectedProp(key, text === '' ? undefined : text);
    }

    public OnNumberPropInput(key: string, text: string): void {
        const parsed = ParseNumberInput(text);
        if (parsed !== null) {
            this.updateSelectedProp(key, parsed);
        }
    }

    public OnBooleanPropChange(key: string, checked: boolean): void {
        this.updateSelectedProp(key, checked);
    }

    public OnJsonPropChange(key: string, text: string): void {
        const errorKey = `${this.SelectedBlockID}.${key}`;
        if (!text.trim()) {
            this.clearJsonError(errorKey);
            this.updateSelectedProp(key, undefined);
            return;
        }
        const parsed = ParseJsonInput(text);
        if (!parsed.Ok) {
            this.JsonErrors = { ...this.JsonErrors, [errorKey]: parsed.Error };
            this.cdr.markForCheck();
            return;
        }
        this.clearJsonError(errorKey);
        this.updateSelectedProp(key, parsed.Value);
    }

    public OnStringListItemInput(key: string, index: number, text: string): void {
        const list = [...PropValueAsStringList(this.SelectedBlock?.Props[key])];
        list[index] = text;
        this.updateSelectedProp(key, list);
    }

    public AddStringListItem(key: string): void {
        this.updateSelectedProp(key, [...PropValueAsStringList(this.SelectedBlock?.Props[key]), '']);
    }

    public RemoveStringListItem(key: string, index: number): void {
        const list = PropValueAsStringList(this.SelectedBlock?.Props[key]).filter((_, i) => i !== index);
        this.updateSelectedProp(key, list);
    }

    public OnObjectListItemInput(key: string, index: number, itemKey: string, value: PageJsonValue | undefined): void {
        if (itemKey === '__proto__' || itemKey === 'constructor' || itemKey === 'prototype') {
            return;
        }
        const items = PropValueAsObjectList(this.SelectedBlock?.Props[key]).map((item) => ({ ...item }));
        const target = items[index];
        if (!target) {
            return;
        }
        if (value === undefined) {
            if (Object.prototype.hasOwnProperty.call(target, itemKey)) {
                delete target[itemKey];
            }
        } else {
            Object.defineProperty(target, itemKey, {
                value,
                writable: true,
                enumerable: true,
                configurable: true,
            });
        }
        this.updateSelectedProp(key, items);
    }

    public OnObjectListItemNumber(key: string, index: number, itemKey: string, text: string): void {
        const parsed = ParseNumberInput(text);
        if (parsed !== null) {
            this.OnObjectListItemInput(key, index, itemKey, parsed);
        }
    }

    public OnObjectListItemJson(key: string, index: number, itemKey: string, text: string): void {
        const parsed = text.trim() ? ParseJsonInput(text) : null;
        if (parsed && !parsed.Ok) {
            this.JsonErrors = { ...this.JsonErrors, [`${this.SelectedBlockID}.${key}.${index}.${itemKey}`]: parsed.Error };
            this.cdr.markForCheck();
            return;
        }
        this.OnObjectListItemInput(key, index, itemKey, parsed?.Ok ? parsed.Value : undefined);
    }

    public AddObjectListItem(key: string): void {
        const definition = this.SelectedDefinition;
        if (definition) {
            const items = PropValueAsObjectList(this.SelectedBlock?.Props[key]);
            this.updateSelectedProp(key, [...items, CreateObjectListItem(definition, key)]);
        }
    }

    public RemoveObjectListItem(key: string, index: number): void {
        const items = PropValueAsObjectList(this.SelectedBlock?.Props[key]).filter((_, i) => i !== index);
        this.updateSelectedProp(key, items);
    }

    // ── Variant overrides ─────────────────────────────────────────────────────────────────────

    public SelectVariant(key: string | null): void {
        this.SelectedVariantKey = key && this.VariantKeys.includes(key) ? key : null;
        this.cdr.markForCheck();
    }

    public AddVariant(): void {
        const key = this.NewVariantKey.trim();
        if (!IsValidVariantKey(key)) {
            this.VariantError = `Variant keys use letters, digits, _ or - (for example B or hero-test), at most ${MAX_VARIANT_KEY_LENGTH} characters.`;
            this.cdr.markForCheck();
            return;
        }
        this.VariantError = null;
        this.NewVariantKey = '';
        this.SelectedVariantKey = key;
        this.commit(AddVariantOverride(this._spec, key));
    }

    public OnNewVariantKeyInput(text: string): void {
        this.NewVariantKey = text;
    }

    public RemoveVariant(key: string | null): void {
        if (!key) {
            return;
        }
        if (this.SelectedVariantKey === key) {
            this.SelectedVariantKey = null;
        }
        this.commit(RemoveVariantOverride(this._spec, key));
    }

    public OnVariantTextInput(field: 'Title' | 'MetaDescription', text: string): void {
        if (this.SelectedVariantKey) {
            this.commit(SetVariantText(this._spec, this.SelectedVariantKey, field, text));
        }
    }

    public OnVariantBlockHiddenChange(blockID: string, hidden: boolean): void {
        if (this.SelectedVariantKey) {
            this.commit(SetVariantBlockHidden(this._spec, this.SelectedVariantKey, blockID, hidden));
        }
    }

    public OnVariantOverrideJsonChange(blockID: string, text: string): void {
        const key = this.SelectedVariantKey;
        if (!key) {
            return;
        }
        const errorKey = `variant.${key}.${blockID}`;
        const parsed = text.trim() ? ParseJsonInput(text) : null;
        if (parsed && (!parsed.Ok || !IsPageJsonObject(parsed.Value))) {
            this.JsonErrors = { ...this.JsonErrors, [errorKey]: parsed.Ok ? 'Prop overrides must be a JSON object.' : parsed.Error };
            this.cdr.markForCheck();
            return;
        }
        this.clearJsonError(errorKey);
        const overrides = parsed?.Ok && IsPageJsonObject(parsed.Value) ? parsed.Value : null;
        this.commit(SetVariantBlockPropOverrides(this._spec, key, blockID, overrides));
    }

    // ── Internals ─────────────────────────────────────────────────────────────────────────────

    private updateSelectedProp(key: string, value: PageJsonValue | undefined): void {
        if (this.Readonly || !this.SelectedBlockID) {
            return;
        }
        this.commit(SetBlockProp(this._spec, this.SelectedBlockID, key, value));
    }

    private clearJsonError(key: string): void {
        if (key in this.JsonErrors) {
            const next = { ...this.JsonErrors };
            delete next[key];
            this.JsonErrors = next;
        }
    }

    /** Adopts an edited spec, recomputes derived state, and notifies the host. */
    private commit(next: IPageSpec): void {
        this._spec = next;
        this.refreshDerivedState();
        this.SpecChange.emit(ClonePageSpec(next));
        this.DiagnosticsChange.emit([...this.Diagnostics]);
        this.cdr.markForCheck();
    }

    private refreshDerivedState(): void {
        const result = ValidatePageSpec(this._spec, { Registry: this._registry });
        this.Diagnostics = [...result.Errors, ...result.Warnings];
        this.VariantKeys = ListVariantKeys(this._spec);
        if (this.SelectedVariantKey && !this.VariantKeys.includes(this.SelectedVariantKey)) {
            this.SelectedVariantKey = null;
        }
        if (this.SelectedBlockID && !FindBlock(this._spec.Blocks, this.SelectedBlockID)) {
            this.SelectedBlockID = null;
        }
        this.refreshSelectedFields();
        this.refreshContrast();
    }

    private refreshSelectedFields(): void {
        const block = this.SelectedBlock;
        const definition = this.SelectedDefinition;
        this.SelectedFields = block && definition ? BuildPropFields(definition, block.Props) : [];
    }

    private refreshContrast(): void {
        this.Contrast = CompileBrandKitCssVariables({
            Style: this._brandStyle,
            WebTokens: this._brandWebTokens,
            ThemeTokenOverrides: this._spec.ThemeTokenOverrides ?? null,
        }).Contrast;
        this.cdr.markForCheck();
    }
}
