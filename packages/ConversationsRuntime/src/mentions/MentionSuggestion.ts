/**
 * @fileoverview The data shape a mention-suggestion engine returns.
 *
 * ## Why this lives here and not in the composer
 *
 * `@memberjunction/ng-composer` declares a structurally identical `MentionSuggestion` as its
 * **rendering** contract — what a dropdown row and an inserted chip display. This is the
 * **data** contract: what a suggestion engine produces, independent of anything drawing it.
 *
 * They are the same shape today because the Angular composer was the only consumer. Now that a
 * React Native host renders the same suggestions with entirely different primitives, the producer
 * needs a home that does not live inside one renderer's package — a native app cannot depend on an
 * Angular library for a plain object, and MJ does not permit cross-package re-exports.
 *
 * The shapes are kept assignable on purpose, so the Angular shim can hand a runtime suggestion
 * straight to the composer with no mapping layer.
 */

/**
 * A configuration preset attached to a mention suggestion (e.g. an agent's Fast / Standard /
 * High Power presets).
 *
 * Deliberately generic — a suggestion engine has no knowledge of what a preset IS. Producers map
 * their domain objects (e.g. `MJ: AI Agent Configurations` rows) into this shape.
 */
export interface MentionSuggestionPreset {
    /** Stable identifier, carried by the inserted chip. */
    ID: string;
    /** Machine name, carried by the inserted chip. */
    Name: string;
    /** Friendly label shown in a preset picker (falls back to {@link Name}). */
    DisplayName?: string;
    /** Optional descriptive text shown under the preset label. */
    Description?: string;
    /** The preset preselected on insert. First preset wins when none is flagged. */
    IsDefault?: boolean;
}

/**
 * Population filter narrowing which categories of `@` suggestions are returned.
 */
export type MentionPopulationFilter = 'all' | 'my-agents' | 'shared' | 'people';

/**
 * Field scope restricting which fields a non-empty `@` search query matches against.
 */
export type MentionSearchField = 'all' | 'name' | 'capabilities' | 'lineage';

/**
 * Display section grouping key assigned to `@` mention suggestions.
 */
export type MentionGroupKey = 'frequent' | 'my-agents' | 'shared' | 'people' | 'results';

/**
 * One item in a mention-autocomplete list, and the payload an inserted mention carries.
 *
 * `type` is an open string so a host can add its own vocabulary; the shipped producers use
 * `'agent' | 'user' | 'entity' | 'query' | 'skill'`. Renderers use it only for cosmetics (chip
 * palette, badge label) and for the plain-text serialization prefix.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MentionSuggestion {
    /** Open discriminator chosen by the producer. */
    type: string;
    /** Record id the mention resolves to. */
    id: string;
    /** Machine name. */
    name: string;
    /** Name as shown to a person. */
    displayName: string;
    /** Secondary line — an agent's description, a user's email. */
    description?: string;
    /** Image for the row and the chip (e.g. an agent's `LogoURL`). */
    imageUrl?: string;
    /** Font Awesome (or custom) icon class for the row and the chip. */
    icon?: string;
    /** Accent colour for the chip/badge (e.g. a skill's own Color metadata). */
    color?: string;
    /** Optional presets — 2+ presets warrant a preset picker on the inserted chip. */
    presets?: MentionSuggestionPreset[];
    /** Producer-defined extra payload; renderers never inspect it. */
    data?: Record<string, unknown>;
    /** Section key used to group suggestions in the dropdown. */
    group?: MentionGroupKey;
    /** Human-readable section heading corresponding to {@link group}. */
    groupLabel?: string;
    /** Provenance / inheritance label (e.g. `'Chief of Staff · My Agent'`, `'Shared'`). */
    lineage?: string;
    /** True when this suggestion is a personal derived agent instance owned by the current user. */
    isMyAgent?: boolean;
    /** True when this suggestion matches the user's default chat agent. */
    isDefaultChatAgent?: boolean;
    /** True when this suggestion is already active in the current conversation thread. */
    isInCurrentThread?: boolean;
    /** Decayed frequency + recency score for this item. */
    frecencyScore?: number;
}

/**
 * A person a composer's `@` list can offer. Deliberately minimal: a host passes the people who
 * belong to one chat (its members, say), not whole `UserInfo` records.
 */
export interface MentionPerson {
    /** The person's `MJ: Users` ID, carried by the inserted mention. */
    ID: string;
    /** The name shown in the list and on the chip. */
    Name: string;
    /** Optional secondary line, such as an email address. */
    Email?: string | null;
}

/**
 * Narrows one composer's `@` list. The suggestion engine is a process-wide singleton shared by
 * every composer on the page, so anything that differs per chat travels with the request rather
 * than living on the engine; two composers with different scopes never see each other's lists.
 */
export interface MentionSuggestionScope {
    /** When set, only these agents are offered. Null or omitted offers every agent the user can run. */
    AllowedAgentIDs?: readonly string[] | null;
    /**
     * When set, these are the people offered, in place of the engine's own user list (which holds
     * only the current user). Null or omitted keeps the engine's list.
     */
    People?: readonly MentionPerson[] | null;
    /** Restricts suggestions to a specific population slice (`'all'` by default). */
    PopulationFilter?: MentionPopulationFilter;
    /** Restricts query matching to a specific field set (`'all'` by default). */
    SearchField?: MentionSearchField;
    /** Agent IDs already participating in the active thread (boosted in ranking & Frequent group). */
    InThreadAgentIDs?: readonly string[];
    /** Current user's preferred default chat agent ID (boosted in ranking & Frequent group). */
    DefaultChatAgentID?: string | null;
}
