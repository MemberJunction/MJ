/**
 * @fileoverview Extensible `BaseExtensionContextProvider` plugin contract and
 * `ExtensionContextProviderRegistry` for the MemberJunction Browser Extension.
 *
 * Open Apps and vertical solutions subclass {@link BaseExtensionContextProvider} and
 * register themselves via `@RegisterClass(BaseExtensionContextProvider, '<DriverClass>')`.
 * {@link ExtensionContextProviderRegistry} discovers registered providers via
 * `MJGlobal.Instance.ClassFactory`, respects per-user enable/disable toggles, and builds
 * a merged braiding configuration fed directly into {@link BrowserContextEngine} for
 * Stage 1 & Stage 2 batched `RunViews()` execution under strict RLS/FLS.
 *
 * @module @memberjunction/browser-extension-core
 */

import type { UserInfo } from '@memberjunction/core';
import { BaseSingleton, MJGlobal, RequiresSubclass } from '@memberjunction/global';
import type {
    BraidedEntityContextMatch,
    BrowserContextRuleSpec,
    BrowserEntityFacetSpec,
    BrowserPageStateSnapshot,
    BrowserPlaybookDefinition,
} from '../types/extension-types.js';
import { MatchWildcardPattern } from '../security/SensitivePageGuard.js';
import type { BaseBrowserPageExtractor } from './BaseBrowserPageExtractor.js';

/**
 * Visual emphasis tone for a provider-contributed quick action button.
 */
export type ExtensionQuickActionTone = 'Primary' | 'Secondary' | 'Destructive';

/**
 * Runtime execution context passed to {@link ExtensionQuickAction.Execute}.
 */
export interface ExtensionActionExecutionContext {
    /** Current sanitized browser tab snapshot. */
    Snapshot: BrowserPageStateSnapshot;
    /** Matched braided entity context, or `null` when unmatched. */
    Match: BraidedEntityContextMatch | null;
    /** Authenticated MemberJunction user context (when signed in). */
    ContextUser?: UserInfo;
    /** Opens a relative path or absolute URL in the host MemberJunction portal. */
    OpenPortalUrl: (relativePathOrUrl: string) => Promise<void> | void;
    /** Opens the Unified Inbox capture workflow in the Side Panel. */
    OpenInboxCapture: (options?: {
        Mode?: 'private' | 'shared';
        EntityName?: string;
        RecordID?: string;
    }) => Promise<void> | void;
    /** Launches a guided walkthrough playbook by ID at an optional step index. */
    LaunchPlaybook: (playbookId: string, stepIndex?: number) => Promise<void> | void;
}

/**
 * Contextual quick action contributed by a {@link BaseExtensionContextProvider}.
 */
export interface ExtensionQuickAction {
    /** Stable identifier for the action within its provider (e.g. `'log-note'`, `'save-record'`). */
    ActionKey: string;
    /**
     * Owning provider's `ProviderKey`, populated by {@link BrowserContextEngine.GetQuickActionsForContext}
     * so colliding `ActionKey` values across distinct providers remain uniquely addressable.
     */
    ProviderKey?: string;
    /** End-user button label (plain English, no developer jargon). */
    Label: string;
    /** Font Awesome icon class (e.g. `'fa-solid fa-pen-to-square'`). */
    Icon: string;
    /** Visual button tone (`'Primary' | 'Secondary' | 'Destructive'`). */
    Tone: ExtensionQuickActionTone;
    /** Executes the action using the host runtime callbacks. */
    Execute: (context: ExtensionActionExecutionContext) => Promise<void> | void;
}

/**
 * Builds the canonical composite key (`<normalizedProviderKey>::<actionKey>`) identifying
 * an {@link ExtensionQuickAction} uniquely across providers.
 */
export function BuildProviderQuickActionCompositeKey(
    providerKey: string | undefined,
    actionKey: string
): string {
    const normalizedProvider = (providerKey ?? '').trim().toLowerCase();
    return `${normalizedProvider}::${actionKey}`;
}

/**
 * Accepted shorthand aliases for `ExtensionBrandProfile.EnabledContextProviders` and
 * {@link ExtensionContextProviderRegistry.GetActiveProviders}. Each alias expands to one or more
 * canonical `ProviderKey` / `OpenAppSlug` identifiers so brand configs using concise names
 * (such as `'linkedin'` or `'hubspot'`) resolve deterministically at runtime.
 */
export const CONTEXT_PROVIDER_KEY_ALIASES: Readonly<Record<string, readonly string[]>> = {
    linkedin: ['linkedin-person'],
    people: ['linkedin-person'],
    contacts: ['linkedin-person', 'company-website-org', 'bizapps-common'],
    organizations: ['company-website-org'],
    companies: ['company-website-org'],
    'company-website': ['company-website-org'],
    hubspot: ['bizapps-sales', 'coach-mark-playbooks'],
    sales: ['bizapps-sales'],
    deals: ['bizapps-sales'],
    crm: ['bizapps-sales'],
    events: ['bizapps-events'],
    badges: ['bizapps-events'],
    inbox: ['inbox-capture', 'mj-inbox'],
    gmail: ['inbox-capture'],
    outlook: ['inbox-capture'],
    guides: ['coach-mark-playbooks', 'mj-coach-marks'],
    playbooks: ['coach-mark-playbooks', 'mj-coach-marks'],
    'coach-marks': ['coach-mark-playbooks', 'mj-coach-marks'],
};

const VALID_PROVIDER_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

/**
 * Evaluates whether a URL matches a {@link BrowserContextRuleSpec}'s `UrlPattern`
 * and is not excluded by any entry in `ExcludeUrlPatterns`.
 */
export function MatchesBrowserContextRuleUrl(
    url: string,
    rule: Pick<BrowserContextRuleSpec, 'UrlPattern' | 'ExcludeUrlPatterns'>
): boolean {
    if (!url) {
        return false;
    }
    const matchesSingle = (pattern: string): boolean => {
        const trimmed = pattern.trim();
        if (!trimmed) {
            return false;
        }
        if (trimmed === '*://*/*' || trimmed === '*') {
            return true;
        }
        return MatchWildcardPattern(trimmed, url);
    };
    if (!matchesSingle(rule.UrlPattern)) {
        return false;
    }
    if (rule.ExcludeUrlPatterns && rule.ExcludeUrlPatterns.length > 0) {
        for (const excl of rule.ExcludeUrlPatterns) {
            if (matchesSingle(excl)) {
                return false;
            }
        }
    }
    return true;
}

/**
 * Validates that an entry in `EnabledContextProviders` is a well-formed provider key,
 * Open App slug, or supported shorthand alias (no whitespace, wildcards, or control chars).
 */
export function IsValidContextProviderAllowlistKey(rawKey: string): boolean {
    if (typeof rawKey !== 'string') {
        return false;
    }
    const trimmed = rawKey.trim();
    return trimmed.length > 0 && VALID_PROVIDER_KEY_PATTERN.test(trimmed);
}

/**
 * Expands a list of `EnabledContextProviders` entries (canonical `ProviderKey`s, `OpenAppSlug`s,
 * custom plugin keys, and {@link CONTEXT_PROVIDER_KEY_ALIASES}) into a normalized lowercase lookup set.
 */
export function ResolveContextProviderAllowlistKeys(rawKeys: readonly string[]): Set<string> {
    const resolved = new Set<string>();
    for (const raw of rawKeys) {
        const lower = raw.trim().toLowerCase();
        if (!lower) {
            continue;
        }
        resolved.add(lower);
        const mapped = CONTEXT_PROVIDER_KEY_ALIASES[lower];
        if (mapped) {
            for (const target of mapped) {
                resolved.add(target.toLowerCase());
            }
        }
    }
    return resolved;
}

/**
 * Metadata descriptor summarizing an installed {@link BaseExtensionContextProvider}
 * for both end-user Connected Apps UI (`FriendlyName`, `FriendlyDescription`) and
 * opt-in Level 3 Under the Hood inspection (`ProviderKey`, `OpenAppSlug`, `Priority`, `UrlPatterns`).
 */
export interface ExtensionContextProviderDescriptor {
    /** Unique provider key (e.g. `'linkedin-person'`, `'company-website-org'`). */
    ProviderKey: string;
    /** Owning Open App package slug (e.g. `'bizapps-common'`, `'mj-inbox'`). */
    OpenAppSlug: string;
    /** Plain-English end-user name displayed in Connected Apps (Level 2). */
    FriendlyName: string;
    /** Plain-English end-user description displayed in Connected Apps (Level 2). */
    FriendlyDescription: string;
    /** Concise display name for the provider. */
    DisplayName: string;
    /** Evaluation priority (lower numbers run first). */
    Priority: number;
    /** URL match patterns covered by this provider's context rules. */
    UrlPatterns: string[];
    /** Whether this provider is enabled out of the box when no user override exists. */
    EnabledByDefault: boolean;
    /** Font Awesome icon class rendered in the Connected Apps drawer. */
    IconClass: string;
    /** Driver class name surfaced strictly in Level 3 Under the Hood inspector. */
    DriverClassName: string;
}

/**
 * Options controlling how {@link ExtensionContextProviderRegistry.GetActiveProviders} and
 * {@link ExtensionContextProviderRegistry.BuildMergedBraidingConfig} match `enabledKeys`.
 */
export interface ActiveContextProviderFilterOptions {
    /**
     * When `true`, matches providers strictly by exact normalized `ProviderKey` without
     * `OpenAppSlug` matching or {@link CONTEXT_PROVIDER_KEY_ALIASES} expansion.
     * Use for resolved runtime user toggles; leave `false` (default) for brand allowlist
     * (`BrandProfile.EnabledContextProviders`) resolution.
     */
    ExactProviderKeys?: boolean;
}

/**
 * Merged braiding configuration produced by {@link ExtensionContextProviderRegistry.BuildMergedBraidingConfig}
 * for direct consumption by {@link BrowserContextEngine}.
 */
export interface MergedExtensionBraidingConfig {
    /** Active provider instances sorted by ascending `Priority`. */
    Providers: BaseExtensionContextProvider[];
    /** Metadata descriptors for all active providers. */
    Descriptors: ExtensionContextProviderDescriptor[];
    /** Merged Stage 1 context rules sorted by ascending `Priority`. */
    ContextRules: BrowserContextRuleSpec[];
    /** Merged Stage 2 cross-app entity facets. */
    EntityFacets: BrowserEntityFacetSpec[];
    /** Merged guided playbooks contributed by active providers. */
    Playbooks: BrowserPlaybookDefinition[];
    /** Direct custom extractor instances keyed by context rule `Name`. */
    CustomExtractorsByRuleName: Record<string, BaseBrowserPageExtractor>;
}

/**
 * Abstract base class for extensible Browser Extension context providers.
 *
 * Subclasses register with `@RegisterClass(BaseExtensionContextProvider, '<DriverClass>')`
 * and contribute Stage 1 rules, Stage 2 cross-app entity facets, optional custom page extractors,
 * guided playbooks, and contextual quick actions.
 */
@RequiresSubclass()
export abstract class BaseExtensionContextProvider {
    /** Unique stable identifier for this provider (e.g. `'linkedin-person'`). */
    public abstract readonly ProviderKey: string;
    /** Owning Open App slug (e.g. `'bizapps-common'`, `'mj-coach-marks'`, `'mj-inbox'`). */
    public abstract readonly OpenAppSlug: string;
    /** Plain-English end-user title shown in the Connected Apps drawer. */
    public abstract readonly FriendlyName: string;
    /** Plain-English end-user description shown in the Connected Apps drawer. */
    public abstract readonly FriendlyDescription: string;
    /** Human-readable provider display name. */
    public abstract readonly DisplayName: string;
    /** Evaluation priority (lower runs first; e.g. `10` before `50`). */
    public abstract readonly Priority: number;
    /** Whether this provider is enabled by default unless turned off by the user. */
    public readonly EnabledByDefault: boolean = true;
    /** Font Awesome icon class displayed in the Connected Apps drawer. */
    public readonly IconClass: string = 'fa-solid fa-plug';
    /**
     * Explicit stable ClassFactory driver class name (survives production JS bundling/minification).
     * When omitted, falls back to the `@RegisterClass` key captured by {@link ExtensionContextProviderRegistry}.
     */
    public readonly DriverClassName?: string;

    private registeredDriverClassName: string | null = null;

    /**
     * Returns Stage 1 anchor-entity lookup rules contributed by this provider.
     */
    public abstract GetContextRules(): BrowserContextRuleSpec[];

    /**
     * Returns Stage 2 cross-app entity facets contributed by this provider.
     */
    public GetEntityFacets(): BrowserEntityFacetSpec[] {
        return [];
    }

    /**
     * Returns an optional custom {@link BaseBrowserPageExtractor} instance for this provider's rules.
     */
    public GetCustomExtractor(): BaseBrowserPageExtractor | null {
        return null;
    }

    /**
     * Returns contextual quick actions surfaced in the Side Panel for the given page snapshot and match.
     */
    public GetQuickActions(
        _context: {
            Snapshot: BrowserPageStateSnapshot;
            Match: BraidedEntityContextMatch | null;
        }
    ): ExtensionQuickAction[] {
        return [];
    }

    /**
     * Returns optional guided walkthrough playbooks contributed by this provider.
     */
    public GetPlaybooks(): BrowserPlaybookDefinition[] {
        return [];
    }

    /**
     * Returns URL patterns matched by this provider (defaults to the unique `UrlPattern`s from {@link GetContextRules}).
     */
    public GetUrlPatterns(): string[] {
        const patterns = new Set<string>();
        for (const rule of this.GetContextRules()) {
            const trimmed = rule.UrlPattern.trim();
            if (trimmed) {
                patterns.add(trimmed);
            }
        }
        return Array.from(patterns);
    }

    /**
     * Checks whether a tab URL matches any URL pattern declared by this provider
     * (honoring `ExcludeUrlPatterns` on context rules when rules are defined).
     */
    public MatchesUrl(url: string): boolean {
        if (!url) {
            return false;
        }
        const rules = this.GetContextRules();
        if (rules.length > 0) {
            return rules.some((rule) => MatchesBrowserContextRuleUrl(url, rule));
        }
        const patterns = this.GetUrlPatterns();
        if (patterns.length === 0) {
            return false;
        }
        return patterns.some((pattern) => {
            const trimmed = pattern.trim();
            if (trimmed === '*://*/*' || trimmed === '*') {
                return true;
            }
            return MatchWildcardPattern(trimmed, url);
        });
    }

    /**
     * Records the `@RegisterClass` registration key captured during ClassFactory discovery so
     * production bundlers renaming class identifiers never alter the reported driver class name.
     */
    public SetRegisteredDriverClassName(driverClassName: string): void {
        const trimmed = driverClassName.trim();
        if (trimmed) {
            this.registeredDriverClassName = trimmed;
        }
    }

    /**
     * Resolves the stable registered driver class name for Level 3 Under the Hood inspection,
     * preferring an explicit `DriverClassName` property, then the `@RegisterClass` key captured
     * during discovery or from `ClassFactory`, before falling back to `this.constructor.name`.
     */
    public GetDriverClassName(): string {
        if (this.DriverClassName && this.DriverClassName.trim().length > 0) {
            return this.DriverClassName.trim();
        }
        if (this.registeredDriverClassName && this.registeredDriverClassName.trim().length > 0) {
            return this.registeredDriverClassName.trim();
        }
        try {
            const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
                BaseExtensionContextProvider
            );
            const matchedReg = registrations.find(
                (reg) => reg.SubClass === this.constructor && typeof reg.Key === 'string' && reg.Key.trim().length > 0
            );
            if (matchedReg?.Key) {
                return matchedReg.Key.trim();
            }
        } catch {
            // Fall through to constructor name
        }
        return this.constructor.name;
    }

    /**
     * Builds the strongly-typed {@link ExtensionContextProviderDescriptor} for UI & inspector surfaces.
     */
    public GetDescriptor(): ExtensionContextProviderDescriptor {
        return {
            ProviderKey: this.ProviderKey,
            OpenAppSlug: this.OpenAppSlug,
            FriendlyName: this.FriendlyName,
            FriendlyDescription: this.FriendlyDescription,
            DisplayName: this.DisplayName,
            Priority: this.Priority,
            UrlPatterns: this.GetUrlPatterns(),
            EnabledByDefault: this.EnabledByDefault,
            IconClass: this.IconClass,
            DriverClassName: this.GetDriverClassName(),
        };
    }
}

/**
 * Singleton registry discovering, filtering, and merging {@link BaseExtensionContextProvider}
 * plugins registered via `@RegisterClass(BaseExtensionContextProvider, '<DriverClass>')`
 * or explicitly via {@link RegisterProvider}.
 */
export class ExtensionContextProviderRegistry extends BaseSingleton<ExtensionContextProviderRegistry> {
    private readonly providersByKey = new Map<string, BaseExtensionContextProvider>();

    protected constructor() {
        super();
    }

    /**
     * Singleton instance backed by `@memberjunction/global`'s Global Object Store.
     */
    public static get Instance(): ExtensionContextProviderRegistry {
        return super.getInstance<ExtensionContextProviderRegistry>();
    }

    /**
     * Explicitly registers (or replaces by `ProviderKey`) a {@link BaseExtensionContextProvider} instance.
     */
    public RegisterProvider(provider: BaseExtensionContextProvider): void {
        const normalizedKey = provider.ProviderKey.trim();
        if (!normalizedKey) {
            throw new Error('BaseExtensionContextProvider.ProviderKey must be a non-empty string.');
        }
        this.providersByKey.set(normalizedKey, provider);
    }

    /**
     * Unregisters a provider by its `ProviderKey`.
     */
    public UnregisterProvider(providerKey: string): boolean {
        return this.providersByKey.delete(providerKey.trim());
    }

    /**
     * Returns an explicitly registered provider instance by `ProviderKey` (if registered via
     * {@link RegisterProvider}), without instantiating new ClassFactory instances.
     */
    public GetExplicitlyRegisteredProvider(
        providerKey: string
    ): BaseExtensionContextProvider | undefined {
        const normalized = providerKey.trim();
        if (!normalized) {
            return undefined;
        }
        const direct = this.providersByKey.get(normalized);
        if (direct) {
            return direct;
        }
        const lower = normalized.toLowerCase();
        for (const [key, provider] of this.providersByKey.entries()) {
            if (key.toLowerCase() === lower) {
                return provider;
            }
        }
        return undefined;
    }

    /**
     * Clears explicitly registered provider instances (primarily for test isolation).
     */
    public ClearRegisteredProviders(): void {
        this.providersByKey.clear();
    }

    /**
     * Discovers all `@RegisterClass(BaseExtensionContextProvider, ...)` subclasses from
     * `MJGlobal.Instance.ClassFactory`, merges them with explicitly registered providers
     * (explicit registrations take precedence on matching `ProviderKey`), and returns all
     * providers sorted by ascending `Priority`.
     */
    public DiscoverRegisteredProviders(): BaseExtensionContextProvider[] {
        const merged = new Map<string, BaseExtensionContextProvider>();

        const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
            BaseExtensionContextProvider
        );
        const seenKeys = new Set<string>();
        for (const reg of registrations) {
            const regKey = reg.Key ?? '';
            if (seenKeys.has(regKey)) {
                continue;
            }
            seenKeys.add(regKey);
            try {
                const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseExtensionContextProvider>(
                    BaseExtensionContextProvider,
                    reg.Key ?? null
                );
                if (instance && instance instanceof BaseExtensionContextProvider && instance.ProviderKey) {
                    if (reg.Key) {
                        instance.SetRegisteredDriverClassName(reg.Key);
                    }
                    merged.set(instance.ProviderKey, instance);
                }
            } catch {
                // Skip abstract or non-zero-arg subclasses cleanly
            }
        }

        // Explicitly registered instances override ClassFactory-discovered ones with the same key
        for (const [key, provider] of this.providersByKey.entries()) {
            merged.set(key, provider);
        }

        return this.sortProviders(Array.from(merged.values()));
    }

    /**
     * Returns active {@link BaseExtensionContextProvider} instances filtered by `enabledKeys`.
     * - When `enabledKeys` is omitted (`undefined`), returns all providers where `EnabledByDefault === true`.
     * - When `options?.ExactProviderKeys === true`, matches strictly by exact normalized `ProviderKey`
     *   (no `OpenAppSlug` matching and no {@link CONTEXT_PROVIDER_KEY_ALIASES} expansion) so runtime
     *   Connected Apps user toggles reliably disable individual providers.
     * - Otherwise (default brand-allowlist mode), expands aliases via {@link ResolveContextProviderAllowlistKeys}
     *   and matches either `ProviderKey` or `OpenAppSlug`.
     */
    public GetActiveProviders(
        enabledKeys?: readonly string[],
        options?: ActiveContextProviderFilterOptions
    ): BaseExtensionContextProvider[] {
        const allProviders = this.DiscoverRegisteredProviders();
        if (enabledKeys === undefined) {
            return allProviders.filter((p) => p.EnabledByDefault);
        }
        if (options?.ExactProviderKeys) {
            const exactSet = new Set<string>();
            for (const key of enabledKeys) {
                const normalized = key.trim().toLowerCase();
                if (normalized) {
                    exactSet.add(normalized);
                }
            }
            return allProviders.filter((p) => exactSet.has(p.ProviderKey.trim().toLowerCase()));
        }
        const allowSet = ResolveContextProviderAllowlistKeys(enabledKeys);
        return allProviders.filter(
            (p) =>
                allowSet.has(p.ProviderKey.toLowerCase()) ||
                allowSet.has(p.OpenAppSlug.toLowerCase())
        );
    }

    /**
     * Builds the merged Stage 1 rules, Stage 2 cross-app facets, playbooks, and custom extractor
     * map across all active providers for consumption by {@link BrowserContextEngine}.
     *
     * Isolates each provider contribution in a `try/catch` so a throwing third-party provider
     * never aborts startup or suppresses healthy providers.
     */
    public BuildMergedBraidingConfig(
        enabledKeys?: readonly string[],
        options?: ActiveContextProviderFilterOptions
    ): MergedExtensionBraidingConfig {
        const activeProviders = this.GetActiveProviders(enabledKeys, options);
        const contextRules: BrowserContextRuleSpec[] = [];
        const entityFacets: BrowserEntityFacetSpec[] = [];
        const playbooks: BrowserPlaybookDefinition[] = [];
        const descriptors: ExtensionContextProviderDescriptor[] = [];
        const customExtractorsByRuleName: Record<string, BaseBrowserPageExtractor> = {};
        const seenPlaybookIds = new Set<string>();

        for (const provider of activeProviders) {
            let customExtractor: BaseBrowserPageExtractor | null = null;
            try {
                customExtractor = provider.GetCustomExtractor();
            } catch (err: unknown) {
                console.warn(
                    `[ExtensionContextProviderRegistry] Provider "${provider.ProviderKey}" failed in GetCustomExtractor:`,
                    err
                );
            }

            try {
                for (const rule of provider.GetContextRules()) {
                    const normalizedRule: BrowserContextRuleSpec = {
                        ...rule,
                        Priority: rule.Priority ?? provider.Priority,
                    };
                    contextRules.push(normalizedRule);
                    if (customExtractor) {
                        customExtractorsByRuleName[normalizedRule.Name] = customExtractor;
                    }
                }
            } catch (err: unknown) {
                console.warn(
                    `[ExtensionContextProviderRegistry] Provider "${provider.ProviderKey}" failed in GetContextRules:`,
                    err
                );
            }

            try {
                for (const facet of provider.GetEntityFacets()) {
                    entityFacets.push({
                        ...facet,
                        ProviderKey: facet.ProviderKey ?? provider.ProviderKey,
                        OpenAppSlug: facet.OpenAppSlug ?? provider.OpenAppSlug,
                        CardTemplate: { ...facet.CardTemplate },
                    });
                }
            } catch (err: unknown) {
                console.warn(
                    `[ExtensionContextProviderRegistry] Provider "${provider.ProviderKey}" failed in GetEntityFacets:`,
                    err
                );
            }

            try {
                for (const playbook of provider.GetPlaybooks()) {
                    if (!seenPlaybookIds.has(playbook.Id)) {
                        seenPlaybookIds.add(playbook.Id);
                        playbooks.push(playbook);
                    }
                }
            } catch (err: unknown) {
                console.warn(
                    `[ExtensionContextProviderRegistry] Provider "${provider.ProviderKey}" failed in GetPlaybooks:`,
                    err
                );
            }

            try {
                descriptors.push(provider.GetDescriptor());
            } catch (err: unknown) {
                console.warn(
                    `[ExtensionContextProviderRegistry] Provider "${provider.ProviderKey}" failed in GetDescriptor:`,
                    err
                );
                descriptors.push({
                    ProviderKey: provider.ProviderKey,
                    OpenAppSlug: provider.OpenAppSlug,
                    FriendlyName: provider.FriendlyName,
                    FriendlyDescription: provider.FriendlyDescription,
                    DisplayName: provider.DisplayName,
                    Priority: provider.Priority,
                    UrlPatterns: [],
                    EnabledByDefault: provider.EnabledByDefault,
                    IconClass: provider.IconClass,
                    DriverClassName: provider.GetDriverClassName(),
                });
            }
        }

        contextRules.sort((a, b) => (a.Priority ?? 100) - (b.Priority ?? 100));

        return {
            Providers: activeProviders,
            Descriptors: descriptors,
            ContextRules: contextRules,
            EntityFacets: entityFacets,
            Playbooks: playbooks,
            CustomExtractorsByRuleName: customExtractorsByRuleName,
        };
    }

    private sortProviders(providers: BaseExtensionContextProvider[]): BaseExtensionContextProvider[] {
        return [...providers].sort((a, b) => {
            if (a.Priority !== b.Priority) {
                return a.Priority - b.Priority;
            }
            return a.ProviderKey.localeCompare(b.ProviderKey);
        });
    }
}
