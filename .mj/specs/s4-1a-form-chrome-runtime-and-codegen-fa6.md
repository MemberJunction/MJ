# S4.1a: Form Chrome Runtime, Header Slot, DefaultWidthMode & CodeGen FA6 Icons

- **Slice:** `Slice 1: S4.1a-Form-Chrome-Runtime-Header-Slot-And-CodeGen-FA6` (`639B0E0D-35A4-4660-8E35-AC91A9F75255`)
- **Packages:** `@memberjunction/core` (`packages/MJCore`), `@memberjunction/ng-base-forms` (`packages/Angular/Generic/base-forms`), `@memberjunction/codegen-lib` (`packages/CodeGenLib`)
- **Primary Docs:** [MJCore README](../../packages/MJCore/readme.md) · [Base Forms README](../../packages/Angular/Generic/base-forms/README.md) · [CodeGenLib README](../../packages/CodeGenLib/README.md)

## Scope & Architecture

### 1. Core Form Configuration Defaults (`@memberjunction/core`)

- **`DEFAULT_AUTO_LEFT_NAV_AT = 2`** in `packages/MJCore/src/generic/entityConfiguration.ts`: lowers the automatic `'left-nav'` threshold from `8` to `2` non-More first-class rail groups so multi-group forms (`Overview + Details`, `Details + PrimaryRelated`) switch automatically to left-nav while single-group forms (`Details + More`) remain `'accordion'`.
- **`IEntityFormConfiguration.DefaultWidthMode`** in `packages/MJCore/src/generic/JSONType-interfaces/IEntityConfiguration.ts` (and `packages/MJCore/docs/JSONType-interfaces/IEntityConfiguration.ts`): adds optional `DefaultWidthMode?: 'centered' | 'full-width'` for `Entity.ConfigurationObject.UI.Form.DefaultWidthMode`.

### 2. Form Chrome Runtime, `slot: 'header'`, Width Defaults & Initial Group Focus (`@memberjunction/ng-base-forms`)

- **Non-More Group Threshold (`src/lib/chrome/resolve-form-chrome.ts`):** Both `BuildDefaultChromeSpec` and `addMissingRelatedGroups` pass `groups.filter((g) => !g.IsMore).length` to `ResolveFormLayout(formConfig, count)`, keeping `Details + More` as `'accordion'` while promoting `>= 2` non-More groups to `'left-nav'`.
- **Persistent `slot: 'header'` (`src/lib/panel-slot/base-form-panel.ts`, `src/lib/panel-slot/slot-order.ts`, `src/lib/container/record-form-container.component.*`):**
  - Extends `FormPanelSlot` with `'header'` and assigns `'header': -3_000_000` in `SLOT_BANDS`.
  - Mounts `<mj-form-panel-slot Entity="{{EffectiveEntityInfo?.Name || ''}}" Slot="header" [Record]="EffectiveRecord" [FormComponent]="fc" [FormContext]="EffectiveFormContext">` inside `.mj-forms-panels-container` above `.mj-forms-layout-row`, styled with semantic `--mj-*` CSS design tokens in `record-form-container.component.css`.
  - Excludes `slot: 'header'` panels from left-nav rail group membership (`slot-order` / `form-chrome-coordinator.service.ts` / `resolve-form-chrome.ts`) so header banners remain visible across rail tab switches and never appear as rail tabs.
- **`DefaultWidthMode` Resolution (`src/lib/base-form-component.ts`, `src/lib/container/record-form-container.component.ts`):**
  - Exposes `public DefaultWidthMode: FormWidthMode = 'centered'` on `BaseFormComponent`.
  - Resolves `EntityInfo?.ConfigurationObject?.UI?.Form?.DefaultWidthMode ?? this.DefaultWidthMode ?? 'centered'` when no explicit width preference is persisted via `UserInfoEngine`, while preserving toolbar toggle overrides (`'Use full width'` / `'Center content'`), with zero `localStorage` usage.
- **Saved Lead Overview vs. Unsaved Details Focus (`ResolveInitialChromeActiveGroupKey`):**
  - Saved records (`IsSaved === true`) honor a valid persisted `activeGroup` or open on the Lead group (`IsLead === true`).
  - Unsaved records (`!IsSaved`) evaluate explicit `UnsavedLeadGroupKey` first and otherwise focus `DETAILS_SECTION_KEY` when the first group is Lead (`IsLead === true`) and `DETAILS_SECTION_KEY` exists.

### 3. Angular CodeGen Font Awesome 6 Free Solid Icons (`@memberjunction/codegen-lib`)

- **`packages/CodeGenLib/src/Angular/angular-codegen.ts`:** Updates `getIconForCategory` and all generated form section, related-entity, and organic-key icon strings to emit **Font Awesome 6 Free Solid** (`fa-solid fa-*`) exclusively, with `normalizeIconClass(icon)` upgrading legacy `fa fa-*` and FA Pro (`fa-light`, `fa-duotone`, `fa-thin`) classes to `fa-solid fa-*` equivalents.

## Acceptance Criteria Mapping

- `S1-AC-1`: `DEFAULT_AUTO_LEFT_NAV_AT = 2` and `IEntityFormConfiguration.DefaultWidthMode` verified by `packages/MJCore/src/__tests__/entityConfiguration.test.ts` and `metadata.configuration.test.ts`.
- `S1-AC-2`: Non-More group count layout threshold verified by `packages/Angular/Generic/base-forms/src/__tests__/resolve-form-chrome.test.ts`.
- `S1-AC-3`: `slot: 'header'` priority `-3_000_000`, DOM placement above `.mj-forms-layout-row`, persistence across rail switches, and rail exclusion verified by `resolve-form-chrome.test.ts` and `packages/Angular/Generic/base-forms/src/lib/container/record-form-container-header-and-width.dom.test.ts`.
- `S1-AC-4`: `DefaultWidthMode` entity/component fallback and `UserInfoEngine` toolbar override verified by `record-form-container-header-and-width.dom.test.ts`.
- `S1-AC-5`: Saved Lead Overview vs. unsaved `DETAILS_SECTION_KEY` initial focus (preserving explicit `UnsavedLeadGroupKey`) verified by `resolve-form-chrome.test.ts` and `record-form-container-header-and-width.dom.test.ts`.
- `S1-AC-6`: Strictly FA6 Free Solid (`fa-solid fa-*`) emission with zero legacy/Pro prefixes verified by `packages/CodeGenLib/src/__tests__/angular-codegen-icons.test.ts`.
- `S1-AC-7`: Clean TypeScript builds, zero `any` types / `localStorage` / cross-package re-exports, updated READMEs, `.mj/specs/s4-1a-form-chrome-runtime-and-codegen-fa6.md`, and `.changeset/s4-1a-form-chrome-runtime-and-codegen-fa6.md`.

## Verification Commands

```bash
pnpm --filter @memberjunction/core build
pnpm --filter @memberjunction/core test
pnpm --filter @memberjunction/ng-base-forms build
pnpm --filter @memberjunction/ng-base-forms test
pnpm --filter @memberjunction/codegen-lib build
pnpm --filter @memberjunction/codegen-lib test
node scripts/check-spec-antipatterns.mjs packages
npm run check:guards
npm run check:standards
npm run check:ui
npm run check:changeset
```
