# Brand Kits & Brands Guide

> **Video walkthrough:** Watch the live 5-minute Web Studio demo — jump to **`00:18` (Brand Kits & Custom Entity Form)** in the [MJ Pages Guide](./MJ_PAGES_GUIDE.md#live-video-walkthrough-504-1080p) ([direct MP4](https://github.com/MemberJunction/MJ/releases/download/docs-media-web-studio-v1/MemberJunction-Web-Studio-Demo.mp4)).


MemberJunction treats brand identity as governed data. A **Brand** names an identity (an organization, a product line, an event); a **Brand Kit** holds the editable design system for that identity (palette, typography, imagery rules, voice, generation guardrails, logo and font files); and a **Brand Kit Version** freezes that design system into an immutable, published snapshot that downstream surfaces can pin to. Every consumer — Explorer themes, public MJ Pages, Video Studio productions, AI copywriting and media generation — resolves branding through one cache-backed engine, `BrandKitEngine`, so they all agree on what "on brand" means. Consumers that **pin** a published version are never retroactively changed by a later edit; consumers that **follow latest** change only when a new version is published; and consumers that read the live kit directly (such as Video Studio's kit pickers) see working-copy edits immediately — see [Consumer guarantees](#consumer-guarantees).

This guide covers the data model, `BrandKitEngine` resolution and publishing, the coexistence of Video Studio's text-to-speech `Voice` with copywriting `EditorialVoice`, how `WebTokens` and palettes become CSS custom properties with a WCAG audit, the reusable `@memberjunction/ng-brand-kits` Angular components, and a production checklist.

![Web Studio Brand Kits view for Northstar Labs: swatch palette with WCAG 2.1 AA contrast ratios, typography scale, SVG logo assets, and NeverInvent guardrails](./assets/web-studio/web-studio-brand-kits.png)

*MJ Explorer **Web Studio → Brand Kits** (`BrandKitsResource`) displaying the seeded `Northstar Labs Brand Kit` (`v3 · Published`) — live WCAG 2.1 AA contrast audit via `CompileBrandKitCssVariables`, typography scale, `MJ: Brand Kit Assets` previews, `NeverInvent` guardrails, and `GenerationPolicy`.*

![Custom MJ: Brand Kits Entity Form reusing the Brand Kit Overview preview and governance grid](./assets/web-studio-forms/03-brand-kit-entity-form.png)

*The custom `MJ: Brand Kits` Entity Form embedding `<mj-brand-kit-overview>` directly alongside editable kit fields, assets, and generation policy controls.*

---

## Contents

1. [Why brand data is versioned](#why-brand-data-is-versioned)
2. [Data model](#data-model)
3. [`BrandKitEngine`](#brandkitengine)
4. [Resolving a Brand Kit: pinned vs follow-latest](#resolving-a-brand-kit-pinned-vs-follow-latest)
5. [Publishing an immutable version](#publishing-an-immutable-version)
6. [Generation policy, reference assets and `NeverInvent`](#generation-policy-reference-assets-and-neverinvent)
7. [`Voice` (TTS) and `EditorialVoice` (copywriting)](#voice-tts-and-editorialvoice-copywriting)
8. [`WebTokens`, CSS variables and WCAG audits](#webtokens-css-variables-and-wcag-audits)
9. [Angular components: `@memberjunction/ng-brand-kits`](#angular-components-memberjunctionng-brand-kits)
10. [Worked example: Northstar Labs and Summit 2027](#worked-example-northstar-labs-and-summit-2027)
11. [Production security & privacy checklist](#production-security--privacy-checklist)
12. [Related reading](#related-reading)

---

## Why brand data is versioned

Branding is consumed in places that must never drift after they ship:

- A published landing page for `Summit 2027` should keep rendering in the colors it was approved with, even after the marketing team starts drafting next year's palette.
- A rendered Video Studio film carries the logo, fonts and narration voice that were in force when it was produced.
- An AI agent writing campaign copy must apply the editorial rules (banned phrases, preferred terms, reading level) the brand owner approved — not whatever is half-edited in the live kit.

So the live `MJ: Brand Kits` row is the **editable working copy**, and `MJ: Brand Kit Versions` holds **immutable snapshots**. Consumers either **pin** a specific version ID (strongest guarantee), **follow latest** (the current *published* snapshot once the kit has one), or read the **live kit directly** (no snapshot guarantee). The three modes give different guarantees; see [Consumer guarantees](#consumer-guarantees).

```mermaid
flowchart LR
    edit["Brand owner edits live kit (MJ: Brand Kits + MJ: Brand Kit Assets)"] --> publish["BrandKitEngine.PublishBrandKitVersion"]
    publish --> v2["Brand Kit Version 2 (Published)"]
    publish --> v1["Brand Kit Version 1 (Superseded)"]
    v2 --> latest["Follow-latest consumers (Explorer theme, live kit pickers)"]
    v1 --> pinned["Pinned consumers (published page versions, finished productions)"]
    v2 --> pinnedNew["Newly published consumers pin Version 2"]
    edit --> direct["Direct-live consumers (Video Studio kit pickers, kit editors) see edits immediately"]
```

---

## Data model

All four entities live in the `__mj` schema and are generated into `@memberjunction/core-entities` (see the classes `MJBrandEntity`, `MJBrandKitEntity`, `MJBrandKitVersionEntity`, `MJBrandKitAssetEntity`).

```mermaid
erDiagram
    BRAND |o--o{ BRAND : "ParentBrandID (optional)"
    BRAND |o--o{ BRAND_KIT : "BrandID (optional)"
    COMPANY |o--o{ BRAND_KIT : "CompanyID (optional legacy scope)"
    BRAND_KIT ||--o{ BRAND_KIT_ASSET : "BrandKitID"
    BRAND_KIT ||--o{ BRAND_KIT_VERSION : "BrandKitID"
    BRAND_KIT_VERSION |o--o| BRAND_KIT : "CurrentPublishedVersionID"
    BRAND_KIT_ASSET }o--|| FILE : "FileID"
    THEME }o--o| BRAND_KIT : "BrandKitID"
    PAGE }o--o| BRAND_KIT : "BrandKitID"
    PAGE_VERSION }o--o| BRAND_KIT_VERSION : "PinnedBrandKitVersionID"

    BRAND {
        uuid ID PK
        string Name
        string Slug
        uuid ParentBrandID FK
        uuid EntityID FK
        string RecordID
        string WebsiteURL
        json Configuration
        string Status
    }
    BRAND_KIT {
        uuid ID PK
        string Name
        uuid BrandID FK
        uuid CompanyID FK
        bool IsDefault
        string Status
        json Style
        json Voice
        json GenerationPolicy
        json NeverInvent
        json Configuration
        uuid CurrentPublishedVersionID FK
    }
    BRAND_KIT_VERSION {
        uuid ID PK
        uuid BrandKitID FK
        int VersionNumber
        string Status
        json Configuration
        json AssetSnapshot
        string ChangeSummary
        datetime PublishedAt
        uuid PublishedByUserID FK
    }
    BRAND_KIT_ASSET {
        uuid ID PK
        uuid BrandKitID FK
        string Name
        string AssetType
        uuid FileID FK
        bool IsPrimary
        int Sequence
        bool IsGenerationReference
        json Configuration
    }
```

### `MJ: Brands`

| Field | Notes |
|---|---|
| `Name`, `Slug` | Display name and URL-safe identifier. |
| `ParentBrandID` | Optional parent for sub-brands (for example `Summit 2027` under `Northstar Labs`). Kit resolution walks this chain. |
| `EntityID` / `RecordID` | Optional polymorphic link to the record that owns the brand (an organization, product, or event row). |
| `WebsiteURL` | Canonical site. |
| `Configuration` / `ConfigurationObject` | `MJBrandEntity_IBrandConfiguration`: `LegalName`, `Tagline`, `DefaultPostalAddress`, `PrivacyPolicyURL`, `TermsOfServiceURL`, `SocialProfiles`, `DefaultLocale`, `Custom`. Used for compliance footers and legal copy. |
| `Status` | `'Active' \| 'Archived' \| 'Inactive'`. |

### `MJ: Brand Kits` (the live, editable kit)

| Field | Typed accessor | Shape |
|---|---|---|
| `Style` | `StyleObject` | `MJBrandKitEntity_IBrandStyle` — `Palette` (`Name`, `Value`, `Usage?`), `Typography` (`Role`, `FontFamily`, `FontAssetID?`, `Weight?`, `Notes?`), `ImageryStyle?`, `Keep?`, `Avoid?`, `Motion?` |
| `Voice` | `VoiceObject` | `MJBrandKitEntity_IBrandVoice` — **text-to-speech** settings: `Provider`, `VoiceID`, `ModelName?`, `Settings?`, `PronunciationNotes?` |
| `GenerationPolicy` | `GenerationPolicyObject` | `AllowGeneratedImages?`, `AllowGeneratedVideo?`, `AllowSyntheticPeople?`, `StylePrompt?`, `AvoidSubjects?`, `MaxGenerationCostPerRun?` |
| `NeverInvent` | `NeverInventObject` | `string[]` of facts AI must never fabricate (statistics, quotes, customer names, prices) |
| `Configuration` | `ConfigurationObject` | `MJBrandKitEntity_IBrandKitExtraConfiguration` — `EditorialVoice?`, `CanonConceptRefs?`, `WebTokens?`, `DefaultCanonGraphID?`, `Custom?` |
| `BrandID` | — | Owning brand. |
| `CompanyID` | — | Legacy company scope; `NULL` means organization-wide. |
| `IsDefault`, `Status` | — | Default kit per scope; `'Active' \| 'Inactive'`. |
| `CurrentPublishedVersionID` | — | Pointer to the version follow-latest consumers resolve. Maintained by `PublishBrandKitVersion`. |

Always use the typed `*Object` accessors (they have typed setters too) rather than parsing or building JSON strings by hand.

### `MJ: Brand Kit Versions` (immutable snapshots)

| Field | Notes |
|---|---|
| `VersionNumber` | Monotonic per kit, starting at `1`. |
| `Status` | `'Draft' \| 'Published' \| 'Superseded' \| 'Archived'`. Exactly one `Published` version per kit at a time; publishing moves the prior one to `Superseded`. |
| `Configuration` / `ConfigurationObject` | `MJBrandKitVersionEntity_IBrandKitConfiguration`: `Style`, `TTSVoice`, `EditorialVoice`, `GenerationPolicy`, `NeverInvent`, `CanonConceptRefs`, `WebTokens`, `Custom`. |
| `AssetSnapshot` / `AssetSnapshotObject` | Frozen array of `AssetID`, `FileID`, `Name`, `AssetType`, `IsPrimary`, `PublicURL?`, `AltText?`. |
| `ChangeSummary`, `PublishedAt`, `PublishedByUserID` | Audit metadata. |

### `MJ: Brand Kit Assets`

| Field | Notes |
|---|---|
| `AssetType` | `'Font' \| 'Image' \| 'Logo' \| 'LogoMark' \| 'Music' \| 'Other' \| 'Screenshot' \| 'SoundEffect' \| 'Video'` |
| `FileID` | The `MJ: Files` row holding the bytes. |
| `IsPrimary`, `Sequence` | Ordering and the primary asset of each type. |
| `IsGenerationReference` | Only these assets may be sent to an external generation vendor. A database CHECK restricts the flag to visual types (`Image`, `Screenshot`, `Logo`, `LogoMark`, `Video`). |
| `Usage`, `LicenseNotes`, `Configuration` | Usage guidance, license terms and extensible metadata. |

The server-side subclass [`MJBrandKitEntityServer`](../packages/MJCoreEntitiesServer/src/custom/MJBrandKitEntityServer.server.ts) enforces **one default kit per `CompanyID` scope** in `ValidateAsync`.

---

## `BrandKitEngine`

[`BrandKitEngine`](../packages/MJCoreEntities/src/engines/BrandKitEngine.ts) (`@memberjunction/core-entities`) is a `BaseEngine` that caches `MJ: Brand Kits`, `MJ: Brand Kit Assets`, `MJ: Brands` and `MJ: Brand Kit Versions` on both the browser and server tiers. Because it is a `BaseEngine`, saves and remote invalidations update the cached arrays automatically and the `$` observables (`BrandKits$`, `BrandKitAssets$`, `Brands$`, `BrandKitVersions$`) re-emit — see [Caching & Pub/Sub](./CACHING_AND_PUBSUB_GUIDE.md).

| Member | Purpose |
|---|---|
| `Config(forceRefresh?, contextUser?, provider?)` | Loads the four caches. A no-op once loaded; call it at every entry point. |
| `Brands`, `BrandKits`, `BrandKitAssets`, `BrandKitVersions` | Cached arrays. |
| `GetBrand(brandId)` / `GetVersion(versionId)` | UUID-safe lookups (`UUIDsEqual`). |
| `GetVersionsForKit(brandKitId)` | Versions newest-first. |
| `GetKitsForBrand(brandId)` | `Active` kits for a brand, default first. |
| `GetKitsForCompany(companyId)` / `GetDefaultKit(companyId)` | Legacy company-scoped lookup and default selection (company default, then organization-wide default). |
| `GetAssets(brandKitId)` | Assets ordered by `Sequence`, then `Name`. |
| `GetGenerationReferenceAssets(brandKitId)` | Only assets with `IsGenerationReference === true`. |
| `ResolveBrandKit(options)` | Pinned or follow-latest snapshot resolution → `ResolvedBrandKit`. |
| `PublishBrandKitVersion(options)` | Immutable publish (atomic only on transaction-capable providers) → `PublishBrandKitVersionResult`. |
| `GetEffectiveGenerationPolicy(kit)` | Fail-closed policy evaluation → `EffectiveBrandGenerationPolicy`. |

The module also exports `LoadBrandKitThemeSync()`, which registers `BrandKitEngine.Instance` as the resolver behind `ThemeEngine.ResolveThemeWithBrandKit` in `@memberjunction/theme-engine` without creating a circular package dependency.

---

## Resolving a Brand Kit: pinned vs follow-latest

`ResolveBrandKit(options: ResolveBrandKitOptions)` accepts any of:

| Option | Meaning |
|---|---|
| `brandKitVersionId` | **Pinned mode.** Resolve exactly this immutable version. |
| `brandKitId` | Resolve this kit (follow-latest). When combined with `brandKitVersionId`, the version must belong to the kit or the call returns `null`. |
| `brandId` | Resolve the brand's default `Active` kit, walking `ParentBrandID` upward until a brand with a kit is found (cycle-safe). |
| `companyId` | Legacy fallback: the company's default kit, else the organization-wide default. |

```mermaid
flowchart TD
    start["ResolveBrandKit(options)"] --> hasPin{"brandKitVersionId supplied?"}
    hasPin -->|yes| loadPin["GetVersion(brandKitVersionId)"]
    loadPin --> pinOk{"Found, not Draft, and owned by brandKitId (if given)?"}
    pinOk -->|no| nullA["return null"]
    pinOk -->|yes| fromPinned["Build from version snapshot (IsPinnedVersion = true)"]
    hasPin -->|no| target["Pick kit: brandKitId, else brandId (walk ParentBrandID), else GetDefaultKit(companyId)"]
    target --> kitOk{"Kit found?"}
    kitOk -->|no| nullB["return null"]
    kitOk -->|yes| hasCurrent{"CurrentPublishedVersionID set?"}
    hasCurrent -->|yes| curOk{"Version exists, belongs to kit, Status = Published?"}
    curOk -->|no| nullC["return null (fail closed)"]
    curOk -->|yes| fromLatest["Build from current published snapshot (IsPinnedVersion = false)"]
    hasCurrent -->|no| fromLive["Synthesize from live kit + assets (never published, or pointer cleared)"]
```

Key behaviours:

- **Snapshots are authoritative once a version resolves.** When resolution goes through a version row (pinned, or follow-latest with a non-empty `CurrentPublishedVersionID`), `Style`, `Voice`, `EditorialVoice`, `GenerationPolicy`, `NeverInvent`, `WebTokens`, `CanonConceptRefs` and `AssetSnapshot` come *only* from the version's JSON, so later edits to the live kit do not leak into that result.
- **Pinned resolution accepts `Published`, `Superseded` and `Archived` versions** — that is the point of pinning — but rejects `Draft`.
- **Follow-latest fails closed.** If `CurrentPublishedVersionID` points at a missing, foreign or non-`Published` row, the result is `null` rather than silently falling back to the mutable live kit.
- **An empty `CurrentPublishedVersionID` synthesizes from the live kit.** The follow-latest path checks only the pointer, not the version history: a kit that was never published — or whose pointer was cleared — resolves from the mutable working copy and assets (`IsPinnedVersion = false`, `BrandKitVersion = null`). Treat a `null` `BrandKitVersion` on a follow-latest result as "unversioned" if your surface needs snapshot semantics.
- **Pinned resolution identifies the kit from the version.** With `brandKitVersionId`, `brandId` is ignored and `brandKitId` is used only as an ownership check: when supplied, a version belonging to a different kit returns `null`. Always pass the expected `brandKitId` alongside a pinned version ID so a stale or tampered pin cannot resolve another kit's snapshot. The pinned version's owning kit must also be present in the engine cache, or resolution returns `null`.
- **Results are deep-isolated.** All JSON payloads are cloned, and the `Brand`, `BrandKit` and `BrandKitVersion` members of `ResolvedBrandKit` are detached, read-only snapshots of the cached rows. Treat them as values: to *edit* a kit, load it with `GetEntityObject` and save it normally.

### Consumer guarantees

| Mode | How it resolves | Guarantee |
|---|---|---|
| Pinned | `ResolveBrandKit({ brandKitVersionId, brandKitId })` | The exact snapshot, immutable. `Draft` pins, foreign pins (when `brandKitId` is supplied) and pins whose kit is not cached return `null`. |
| Follow-latest | `ResolveBrandKit({ brandKitId })` / `({ brandId })` | The current `Published` snapshot when `CurrentPublishedVersionID` is set (fails closed on a bad pointer); the **live working copy** when the pointer is empty. |
| Direct-live | `BrandKitEngine.Instance.BrandKits`, `GetAssets`, or loading `MJ: Brand Kits` rows | No snapshot guarantee — sees every saved edit. Video Studio's kit pickers and the kit editors read this way. |

`ResolvedBrandKit` fields: `Brand`, `BrandKit`, `BrandKitVersion`, `IsPinnedVersion`, `VersionNumber`, `Configuration`, `Style`, `Voice`, `EditorialVoice`, `GenerationPolicy`, `NeverInvent`, `WebTokens`, `CanonConceptRefs`, `AssetSnapshot`.

```typescript
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { BrandKitEngine, ResolvedBrandKit } from '@memberjunction/core-entities';

/**
 * Resolves branding for a surface the caller has already authorized. Pass `pinnedVersionId`
 * when the surface was published against a specific snapshot; omit it to follow the kit's
 * current published version. `brandKitId` is always supplied so a pin can only resolve a
 * version that belongs to the surface's own kit.
 */
export async function ResolveSurfaceBranding(
    brandKitId: string,
    pinnedVersionId: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedBrandKit | null> {
    const engine = BrandKitEngine.Instance;
    await engine.Config(false, contextUser, provider);

    const resolved = pinnedVersionId
        ? await engine.ResolveBrandKit({ brandKitVersionId: pinnedVersionId, brandKitId })
        : await engine.ResolveBrandKit({ brandKitId });

    if (!resolved) {
        LogError(`No resolvable brand kit ${brandKitId} (pinned version: ${pinnedVersionId ?? 'none'})`);
    }
    return resolved;
}
```

On the server, always pass the request's `contextUser` and provider to `Config` — never rely on the global provider in per-request code. Note that `BrandKitEngine` is a process-wide cache: rows are loaded once (by whichever user and provider first configured it, often a system user) and `ResolveBrandKit` performs **no per-caller authorization**. Authorize the caller and validate that the kit and version IDs belong to the surface being rendered *before* resolving, and hand public clients only the rendering data they need (for example `WebTokens`, `Style` and public asset URLs, as MJ Pages does with `ToPageBrandResolution`) rather than the full `BrandKit`/`BrandKitVersion` rows.

---

## Publishing an immutable version

`PublishBrandKitVersion(options: PublishBrandKitVersionOptions)` snapshots the kit and makes it the current published version.

| Option | Notes |
|---|---|
| `brandKitId` | Required. |
| `publishedByUser` | **Required on the server** (`ProviderType === 'Database'`); recorded as `PublishedByUserID` and used for every save. Client-side it defaults to the provider's current user. |
| `changeSummary` | Human-readable release notes. |
| `sourceDraftVersionId` | Promote a `Draft` version of the same kit instead of snapshotting the live kit. Its configuration (and asset snapshot, if present) seed the published version. |
| `configuration` | `Partial<IBrandKitConfiguration>` merged on top of the snapshot. `Style`, `EditorialVoice` and `WebTokens` merge one level deep; a malformed `GenerationPolicy` override fails closed (everything disallowed). |
| `provider` | Override the engine's provider. |

What happens:

```mermaid
sequenceDiagram
    autonumber
    participant Caller
    participant Engine as BrandKitEngine
    participant DB as Database provider
    Caller->>Engine: PublishBrandKitVersion(options)
    Engine->>Engine: Serialize per (provider, brandKitId)
    Engine->>DB: Load kit and existing versions
    Engine->>DB: Snapshot live kit (or Draft) plus assets, merge overrides
    Engine->>DB: Open atomic unit (transaction group, entity transaction, or compensating rollback)
    Engine->>DB: Insert version N+1 (Status = Published)
    Engine->>DB: Prior Published versions to Superseded
    Engine->>DB: Kit.CurrentPublishedVersionID = new version
    DB-->>Engine: Commit, or roll back on any failure
    Engine->>Engine: Sync local cache (own provider only)
    Engine-->>Caller: Success, Version, SupersededVersionIDs, BrandKit
```

- Concurrent publishes of the same kit through the same provider are **serialized**, so version numbers never collide.
- The insert, the supersede updates and the pointer update are committed **atomically only when the provider is transaction-capable** — through a transaction group when the provider offers one, otherwise an entity transaction. On a provider with neither, the engine saves each row in turn and, on failure, runs a **compensating rollback** (restore superseded statuses, delete the new version). Compensation is not atomic: other readers can briefly observe intermediate state, and a compensation step can itself fail. When it does, `ErrorMessage` carries `(rollback errors: …)` and the failures are logged — reconcile manually by checking that exactly one version is `Published` and that `CurrentPublishedVersionID` points at it.
- The method **never throws** for business failures; it returns `Success: false` with `ErrorMessage`.

```typescript
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { BrandKitEngine } from '@memberjunction/core-entities';

/** Publishes the live Northstar Labs kit and returns the new version ID to pin. */
export async function PublishSummitRefresh(
    brandKitId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const result = await BrandKitEngine.Instance.PublishBrandKitVersion({
        brandKitId,
        changeSummary: 'Summit 2027 refresh: pill buttons and comfortable density',
        publishedByUser: contextUser,
        provider, // the request-scoped provider; omit only in single-provider processes
        configuration: {
            WebTokens: { BorderRadiusPx: 12, ButtonStyle: 'pill', Density: 'comfortable' },
        },
    });

    if (!result.Success || !result.Version) {
        LogError(`Brand kit publish failed: ${result.ErrorMessage ?? 'unknown error'}`);
        return null;
    }
    return result.Version.ID; // store as PinnedBrandKitVersionID on the consumer
}
```

**Pinning pattern.** When a downstream artifact is published (an MJ Pages page version, a finished production), record the `MJ: Brand Kit Versions` ID it was rendered with. `MJ: Page Versions.PinnedBrandKitVersionID` is exactly this field: when a version carries a pin, the public page renderer resolves *only* that snapshot and, if it cannot, renders neutral default tokens and logs the failure rather than following the mutable live kit. Older page versions with no pin follow the page's `BrandKitID` / `BrandID` instead — a *missing* pin falls back to follow-latest, a *failed* pin never does. See the [MJ Pages Guide](./MJ_PAGES_GUIDE.md).

---

## Generation policy, reference assets and `NeverInvent`

Generative features (Video Studio stills and B-roll, AI image prompts, copy agents) consult three brand controls.

### `GetEffectiveGenerationPolicy(kit)`

Returns an `EffectiveBrandGenerationPolicy`:

```text
{ AllowGeneratedImages, AllowGeneratedVideo, AllowSyntheticPeople, AvoidSubjects, StylePrompt?, MaxGenerationCostPerRun? }
```

| Situation | Result |
|---|---|
| `kit` is `null`, or `GenerationPolicy` is `NULL` | `DEFAULT_BRAND_GENERATION_POLICY`: images and video allowed, **synthetic people disallowed**, no subjects/style/cap. |
| A boolean is missing | That boolean's default. |
| A boolean holds anything other than `true`/`false` | `false` (fail closed). |
| The JSON is malformed or not an object | Everything disallowed, logged once. Never throws. |
| `AvoidSubjects` | Only string entries kept. |
| `MaxGenerationCostPerRun` | Kept only when a finite number `>= 0`. |

For a resolved snapshot, use `ResolvedBrandKit.GenerationPolicy`, which applies the same rules to the version's policy.

### `GetGenerationReferenceAssets(brandKitId)`

Returns only assets with `IsGenerationReference === true`. **These are the only brand files that may be transmitted to an external media vendor.** Fonts, music and other non-visual assets cannot carry the flag (database CHECK), and unflagged logos stay in-house.

### `NeverInvent`

A list of fact categories AI must never fabricate — for example `"attendance figures"`, `"customer quotes"`, `"pricing"`. Agents receive it alongside the brief so the prompt can require that such facts come from supplied data or be omitted.

```typescript
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BrandKitEngine, EffectiveBrandGenerationPolicy, MJBrandKitAssetEntity, MJBrandKitEntity } from '@memberjunction/core-entities';

export interface GenerationGate {
    Policy: EffectiveBrandGenerationPolicy;
    References: MJBrandKitAssetEntity[];
    MayGenerateHeroImage: boolean;
}

/**
 * Decides whether a hero image may be generated for this kit and which files may accompany the request.
 * `GetGenerationReferenceAssets` reads the engine cache, so the engine is configured with the
 * caller's user and provider first — an unconfigured engine returns no reference assets.
 */
export async function EvaluateHeroImageGate(
    kit: MJBrandKitEntity,
    wantsPeople: boolean,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<GenerationGate> {
    const engine = BrandKitEngine.Instance;
    await engine.Config(false, contextUser, provider);
    const policy = engine.GetEffectiveGenerationPolicy(kit);
    const references = engine.GetGenerationReferenceAssets(kit.ID);
    const mayGenerate = policy.AllowGeneratedImages && (!wantsPeople || policy.AllowSyntheticPeople);
    return { Policy: policy, References: references, MayGenerateHeroImage: mayGenerate };
}
```

---

## `Voice` (TTS) and `EditorialVoice` (copywriting)

Two different "voices" coexist and must not be confused:

| | `Voice` | `EditorialVoice` |
|---|---|---|
| Meaning | How the brand **sounds** when synthesized speech narrates (Video Studio). | How the brand **writes** (copy agents, page and email copy). |
| Live kit storage | `MJ: Brand Kits.Voice` (`VoiceObject`: `Provider`, `VoiceID`, `ModelName?`, `Settings?`, `PronunciationNotes?`) | `MJ: Brand Kits.Configuration.EditorialVoice` |
| Version storage | `Configuration.TTSVoice` | `Configuration.EditorialVoice` |
| `ResolvedBrandKit` member | `Voice` | `EditorialVoice` |
| Fields | TTS provider and voice settings | `ToneTraits`, `VoiceDescription`, `KeyMessagingPillars`, `TargetAudience`, `ReadingLevel`, `BannedPhrases`, `PreferredTerms`, `SampleCopySnippets` |

`Voice` keeps its original column and meaning so existing Video Studio kits and productions keep working unchanged; the version snapshot simply stores it under the unambiguous name `TTSVoice`. `EditorialVoice` was added alongside it, in the kit's extensible `Configuration`, rather than overloading the TTS column. See the [Video Studio Guide](./VIDEO_STUDIO_GUIDE.md) for how productions consume `Voice`, `NeverInvent` and reference assets.

```typescript
import { IBrandEditorialVoice, ResolvedBrandKit } from '@memberjunction/core-entities';

/** Builds the copywriting section of an agent prompt from the resolved snapshot. Never uses TTS settings. */
export function BuildEditorialGuidance(resolved: ResolvedBrandKit): string {
    // A kit can carry NeverInvent restrictions without any EditorialVoice, so never return early.
    const editorial: IBrandEditorialVoice = resolved.EditorialVoice ?? {};
    const lines: string[] = [];
    if (editorial.VoiceDescription) lines.push(`Voice: ${editorial.VoiceDescription}`);
    if (editorial.ToneTraits?.length) lines.push(`Tone: ${editorial.ToneTraits.join(', ')}`);
    if (editorial.ReadingLevel) lines.push(`Reading level: ${editorial.ReadingLevel}`);
    if (editorial.BannedPhrases?.length) lines.push(`Never write: ${editorial.BannedPhrases.join('; ')}`);
    for (const [avoid, prefer] of Object.entries(editorial.PreferredTerms ?? {})) {
        lines.push(`Say "${prefer}" instead of "${avoid}"`);
    }
    if (resolved.NeverInvent.length) lines.push(`Never invent: ${resolved.NeverInvent.join('; ')}`);
    return lines.join('\n');
}
```

---

## `WebTokens`, CSS variables and WCAG audits

`WebTokens` (`MJBrandKitVersionEntity_IBrandWebTokens`, stored under `Configuration.WebTokens`) carry web presentation choices that are not colors:

| Token | Values |
|---|---|
| `BorderRadiusPx` | Corner radius in pixels. |
| `ButtonStyle` | `'rounded' \| 'pill' \| 'square'` |
| `Density` | `'compact' \| 'comfortable' \| 'spacious'` |
| `LightMarkFileID`, `DarkMarkFileID`, `WordmarkFileID`, `FaviconFileID` | `MJ: Files` IDs for logo variants. |

**`BrandKitEngine` resolves tokens; it does not emit CSS or compute contrast.** Two separate packages turn a resolved snapshot into CSS, each for its own surface:

```mermaid
flowchart LR
    engine["BrandKitEngine.ResolveBrandKit (Style, WebTokens, AssetSnapshot)"] --> theme["@memberjunction/theme-engine: ThemeEngine.ResolveThemeWithBrandKit"]
    engine --> pages["@memberjunction/public-pages-core: CompileBrandKitCssVariables"]
    theme --> explorerCss["Explorer --mj-* overlay CSS (--mj-brand-primary, radii, fonts, logos)"]
    theme --> themeAudit["BuildContrastReport (light + dark, with clamp suggestions)"]
    pages --> pageCss["Public page --mj-page-* variables in a nonce-protected style tag"]
    pages --> pageAudit["ContrastReport (PassesAA, Checks, Warnings)"]
```

### Explorer themes — `@memberjunction/theme-engine`

When an `MJ: Themes` row has a `BrandKitID`, `ThemeEngine.ResolveThemeWithBrandKit(theme, options)` asks the registered resolver (`BrandKitEngine`, via `LoadBrandKitThemeSync()`) for the kit — optionally pinned with `options.brandKitVersionId` — then `ThemeEngine.DeriveBrandKitTokenOverrides` maps palette entries named `primary`/`brand`, `accent`, `secondary`, `tertiary` onto theme seeds and `--mj-brand-*` tokens, typography onto `--mj-font-family*`, `WebTokens` onto radius and control-height tokens, and logo snapshot entries onto theme logos. Explicit `theme.Overrides` always win over brand-derived values. The theme engine's `BuildContrastReport` audits light and dark modes against WCAG AA (`AA_TEXT = 4.5`, `AA_LARGE = 3`) and suggests a lightness clamp for any failing pair. See [Theming](./THEMING.md) and the [theme engine README](../packages/ThemeEngine/README.md).

### Public pages — `@memberjunction/public-pages-core`

Public MJ Pages compile brand tokens with `CompileBrandKitCssVariables(input)` from `@memberjunction/public-pages-core` (`packages/PublicPagesCore/`), documented in the [MJ Pages Guide](./MJ_PAGES_GUIDE.md):

- **Palette roles.** Palette entry names map to semantic roles by synonym (case- and separator-insensitive; first match wins): `Primary` (`primary`, `brand`, `main`), `Accent` (`accent`, `secondary`, `highlight`), `Background` (`background`, `bg`, `page`, `canvas`), `Surface` (`surface`, `card`, `panel`), `Text` (`text`, `foreground`, `body`, `ink`), `Muted` (`muted`, `subtle`, `textmuted`, `secondarytext`), `Border` (`border`, `divider`, `outline`). Missing roles fall back to an accessible neutral palette.
- **Emitted variables.** `--mj-page-primary`, `--mj-page-on-primary`, `--mj-page-accent`, `--mj-page-on-accent`, `--mj-page-bg`, `--mj-page-surface`, `--mj-page-text`, `--mj-page-text-muted`, `--mj-page-border`, `--mj-page-font-body`, `--mj-page-font-heading`, `--mj-page-font-mono`, `--mj-page-radius`, `--mj-page-button-radius`, `--mj-page-section-spacing`.
- **WebTokens mapping.** `BorderRadiusPx` is clamped to `0..64` (default `8`); `ButtonStyle: 'pill'` produces a full pill, `'square'` a zero radius; `Density` sets section spacing (`compact` `2rem`, `comfortable` `3.5rem`, `spacious` `5rem`).
- **WCAG 2.1 audit.** Normal text pairs require `4.5:1`, large text and UI `3:1`. Ratios are compared unrounded and displayed truncated (a `4.4986:1` pair shows `4.49`, never `4.50`). `--mj-page-on-primary` and `--mj-page-on-accent` are chosen automatically (white, else `#111111`, else whichever contrasts more).
- **Override safety.** Page `ThemeTokenOverrides` are validated; bare hex values that CSS would ignore are dropped, and non-auditable values (for example `var(--x)` or alpha hex) render but mark the report as not passing.

```typescript
import { LogStatus } from '@memberjunction/core';
import { ResolvedBrandKit } from '@memberjunction/core-entities';
import { CompileBrandKitCssVariables, CompiledBrandKitCss } from '@memberjunction/public-pages-core';

/** Compiles page CSS variables from a resolved snapshot and surfaces any accessibility warnings. */
export function CompileSummitPageTokens(resolved: ResolvedBrandKit): CompiledBrandKitCss {
    const compiled = CompileBrandKitCssVariables({
        Style: resolved.Style ? { Palette: resolved.Style.Palette, Typography: resolved.Style.Typography } : null,
        WebTokens: resolved.WebTokens,
        Selector: ':root',
    });
    if (!compiled.Contrast.PassesAA) {
        for (const warning of compiled.Contrast.Warnings) {
            LogStatus(`[brand audit] ${warning}`);
        }
    }
    return compiled; // compiled.CssText goes into a nonce-protected <style>
}
```

---

## Angular components: `@memberjunction/ng-brand-kits`

`@memberjunction/ng-brand-kits` (`packages/Angular/Generic/brand-kits`, public API in [`public-api.ts`](../packages/Angular/Generic/brand-kits/src/public-api.ts)) contains reusable, router-free components and helpers. Import the standalone components directly or through `BrandKitsModule`.

| Export | Kind | Purpose |
|---|---|---|
| `BrandKitCreatorComponent` (`<mj-brand-kit-creator>`) | Component | Guided "new brand kit" form with live 16:9 preview, logo upload, logo color suggestions and font pickers. Inputs: `Companies` (`BrandKitCompanyOption[]`), `InitialCompanyId`, `LogoPreviewUrl`. Outputs: `Saved` (new kit ID), `Cancelled`, `OpenMoreSettings`. |
| `BrandKitAssetsEditorComponent` (`<mj-brand-kit-assets-editor>`) | Component | Lists, uploads, orders and flags assets for a kit. Inputs: `BrandKit`, `Readonly`. Output: `AssetsChanged`. |
| `BrandKitGenerationPolicyEditorComponent` (`<mj-brand-kit-generation-policy-editor>`) | Component | Edits `GenerationPolicy`. Inputs: `BrandKit`, `Readonly`, `ShowSaveButton`. Outputs: `PolicySaved`, `PolicyChanged`. |
| `CreateBrandKitAssetFromUpload`, `MintBrandKitFilePreviewUrl` | Functions | Create an `MJ: Brand Kit Assets` row from an upload event; mint preview URLs. |
| `SuggestColorsFromRgbaPixels`, `SampleLogoColorsFromImageUrl` | Functions | k-means palette suggestions from a logo. |
| `DeleteBrandKitWithAssets` | Function | Deletes a kit's asset rows one at a time, then the kit. **Not atomic:** it stops at the first failed asset delete and returns `Success: false`, leaving earlier assets already deleted and the kit in place. Always check `Success` / `ErrorMessage` and retry or clean up. |
| `VISUAL_GENERATION_REFERENCE_ASSET_TYPES`, `IMAGE_THUMBNAIL_ASSET_TYPES` | Constants | Asset-type sets matching the database rules. |

These components are already composed in two Explorer surfaces: the `MJ: Brand Kits` entity form (assets and generation-policy panels) and Video Studio's **Brand Kits** page (`VideoStudioBrandKitsResource`). Reuse them rather than building new editors.

```html
<mj-brand-kit-assets-editor
    [BrandKit]="SelectedKit"
    [Readonly]="!CanEdit"
    (AssetsChanged)="OnAssetsChanged($event)">
</mj-brand-kit-assets-editor>

<mj-brand-kit-generation-policy-editor
    [BrandKit]="SelectedKit"
    [Readonly]="!CanEdit"
    (PolicySaved)="OnPolicySaved($event)">
</mj-brand-kit-generation-policy-editor>
```

Pass a full `MJBrandKitEntity` loaded through the component's provider (not a `ResolvedBrandKit.BrandKit` snapshot, which is read-only).

---

## Worked example: Northstar Labs and Summit 2027

A complete set-up of a parent brand, an event sub-brand and its kit, then a first publish. All data is synthetic.

```typescript
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import {
    BrandKitEngine,
    MJBrandEntity,
    MJBrandKitEntity,
    MJBrandKitEntity_IBrandStyle,
    IBrandKitExtraConfiguration,
} from '@memberjunction/core-entities';

const NORTHSTAR_STYLE: MJBrandKitEntity_IBrandStyle = {
    Palette: [
        { Name: 'Primary', Value: '#1d4ed8', Usage: 'Buttons, links, key accents' },
        { Name: 'Accent', Value: '#0f766e', Usage: 'Highlights and badges' },
        { Name: 'Background', Value: '#ffffff' },
        { Name: 'Surface', Value: '#f4f6fb' },
        { Name: 'Text', Value: '#111827' },
        { Name: 'Muted', Value: '#4b5563' },
        { Name: 'Border', Value: '#d1d5db' },
    ],
    Typography: [
        { Role: 'Headline', FontFamily: 'Inter', Weight: 700 },
        { Role: 'Body', FontFamily: 'Inter', Weight: 400 },
    ],
    ImageryStyle: 'Bright, candid conference photography; no stock handshakes',
};

const NORTHSTAR_EXTRA: IBrandKitExtraConfiguration = {
    EditorialVoice: {
        ToneTraits: ['confident', 'warm', 'precise'],
        ReadingLevel: 'Grade 9',
        BannedPhrases: ['world-class', 'synergy'],
        PreferredTerms: { attendees: 'members' },
    },
    WebTokens: { BorderRadiusPx: 10, ButtonStyle: 'rounded', Density: 'comfortable' },
};

async function saveOrFail(entity: MJBrandEntity | MJBrandKitEntity, label: string): Promise<boolean> {
    const saved = await entity.Save();
    if (!saved) {
        LogError(`${label} save failed: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return saved;
}

/** Creates Northstar Labs, its Summit 2027 sub-brand and kit, then publishes version 1. */
export async function SeedNorthstarSummit(contextUser: UserInfo, provider: IMetadataProvider): Promise<string | null> {
    const parent = await provider.GetEntityObject<MJBrandEntity>('MJ: Brands', contextUser);
    parent.NewRecord();
    parent.Name = 'Northstar Labs';
    parent.Slug = 'northstar-labs';
    parent.Status = 'Active';
    parent.ConfigurationObject = { LegalName: 'Northstar Labs (demo)', Tagline: 'Research, together.' };
    if (!(await saveOrFail(parent, 'Brand'))) return null;

    const summit = await provider.GetEntityObject<MJBrandEntity>('MJ: Brands', contextUser);
    summit.NewRecord();
    summit.Name = 'Summit 2027';
    summit.Slug = 'summit-2027';
    summit.ParentBrandID = parent.ID;
    summit.Status = 'Active';
    if (!(await saveOrFail(summit, 'Sub-brand'))) return null;

    const kit = await provider.GetEntityObject<MJBrandKitEntity>('MJ: Brand Kits', contextUser);
    kit.NewRecord();
    kit.Name = 'Northstar Labs Core';
    kit.BrandID = parent.ID; // Summit 2027 inherits this kit through ParentBrandID
    kit.Status = 'Active';
    kit.IsDefault = false; // only one default per CompanyID scope; brand-based resolution does not need it
    kit.StyleObject = NORTHSTAR_STYLE;
    kit.ConfigurationObject = NORTHSTAR_EXTRA;
    kit.NeverInventObject = ['attendance figures', 'speaker quotes', 'ticket prices'];
    kit.GenerationPolicyObject = { AllowGeneratedImages: true, AllowGeneratedVideo: false, AllowSyntheticPeople: false };
    if (!(await saveOrFail(kit, 'Brand kit'))) return null;

    const engine = BrandKitEngine.Instance;
    await engine.Config(true, contextUser, provider);
    const published = await engine.PublishBrandKitVersion({
        brandKitId: kit.ID,
        changeSummary: 'Initial Northstar Labs kit',
        publishedByUser: contextUser,
        provider,
    });
    if (!published.Success || !published.Version) {
        LogError(`Publish failed: ${published.ErrorMessage ?? 'unknown error'}`);
        return null;
    }

    // Resolving by the sub-brand walks ParentBrandID and lands on the parent's published snapshot.
    const resolved = await engine.ResolveBrandKit({ brandId: summit.ID });
    return resolved?.BrandKitVersion?.ID ?? null;
}
```

---

## Production security & privacy checklist

- [ ] **Pin what you publish.** Store the `MJ: Brand Kit Versions` ID on every published artifact (for pages, `PinnedBrandKitVersionID`). Follow-latest is for live, internal surfaces only.
- [ ] **Publish on the server with a real principal.** Server-side `PublishBrandKitVersion` requires `publishedByUser`; never publish as a system user on behalf of an end user without recording who.
- [ ] **Treat resolver output as read-only.** Do not mutate or `Save()` the `Brand`/`BrandKit`/`BrandKitVersion` snapshots on `ResolvedBrandKit`.
- [ ] **Only `IsGenerationReference` assets leave the building.** Send nothing else to external image/video vendors, and audit any new generation path against `GetGenerationReferenceAssets`.
- [ ] **Respect fail-closed policy.** Do not "repair" a malformed `GenerationPolicy` by defaulting to allowed; fix the data. `AllowSyntheticPeople` defaults to `false` deliberately.
- [ ] **Carry `NeverInvent` into every generative prompt** that writes facts, and require supplied data for those categories — even when the kit has no `EditorialVoice`.
- [ ] **Keep logo and font files public only when intended.** `MJ: Files` holding brand assets used on public pages need public-safe URLs (`PublicURL` in the asset snapshot); internal drafts and licensed fonts with restrictive `LicenseNotes` should not be exposed.
- [ ] **Audit contrast before publishing.** Check `CompiledBrandKitCss.Contrast.PassesAA` for public pages and the theme engine's `BuildContrastReport` for Explorer themes; resolve warnings rather than overriding on-color tokens by hand.
- [ ] **No personal data in brand JSON.** `Configuration`, `EditorialVoice.SampleCopySnippets` and `Brand.Configuration` are broadly readable design data — never place customer names, emails or private contact details there.
- [ ] **Scope permissions.** Grant create/update on `MJ: Brand Kits`, `MJ: Brand Kit Assets` and `MJ: Brand Kit Versions` to brand owners only; public surfaces need read access to published versions, not the live kit.
- [ ] **Authorize before resolving.** `BrandKitEngine` caches are process-wide and `ResolveBrandKit` does no per-caller checks. Verify the caller may see the surface, pass `brandKitId` with every pinned `brandKitVersionId`, and return only rendering data to public clients.
- [ ] **Compare IDs with `UUIDsEqual`** (see [UUID Comparison](./UUID_COMPARISON_GUIDE.md)) — SQL Server and PostgreSQL return UUIDs in different case.

---

## Related reading

- [MJ Pages Guide](./MJ_PAGES_GUIDE.md) — pinned brand tokens on public pages, `CompileBrandKitCssVariables`, nonce CSP.
- [Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md) — where brand resolution sits in the public request lifecycle.
- [Split Tests Guide](./SPLIT_TESTS_GUIDE.md) — testing branded variants without changing the pinned kit.
- [Video Studio Guide](./VIDEO_STUDIO_GUIDE.md) — TTS `Voice`, reference assets and `NeverInvent` in productions.
- [Theming](./THEMING.md) — Explorer theme seeds, tokens and overlays.
- [Caching & Pub/Sub](./CACHING_AND_PUBSUB_GUIDE.md) — how `BaseEngine` caches stay fresh.
- [App Color Architecture](./APP_COLOR_ARCHITECTURE.md) — how `--mj-*` tokens map to Explorer and public surfaces.
- [`packages/ThemeEngine/README.md`](../packages/ThemeEngine/README.md) — theme engine architecture and token compilation.
