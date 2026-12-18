/**
 * @fileoverview Built-in Dashboard Part Type IDs and extensible L0 part-type registry.
 * Pure TypeScript, zero DOM, zero UI framework dependencies.
 */

import { NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { IsNonEmptyString } from '@memberjunction/interactive-component-types';

/** `MJ: Dashboard Part Types` ID for a View panel. */
export const VIEW_PART_TYPE_ID = '6C975185-297C-420D-BD59-F5402AF35399';

/** `MJ: Dashboard Part Types` ID for a Query panel. */
export const QUERY_PART_TYPE_ID = '0EBDB415-EE18-46D4-B12E-03F3770921BA';

/** `MJ: Dashboard Part Types` ID for an Artifact panel. */
export const ARTIFACT_PART_TYPE_ID = '7191FBEE-C686-4D5F-94BA-1B4C6BF700C5';

/** `MJ: Dashboard Part Types` ID for a WebURL panel. */
export const WEB_URL_PART_TYPE_ID = '549188C0-01B3-453C-9985-D6B5AF8F789C';

/** `MJ: Dashboard Part Types` ID for a Component panel (`ComponentPanelRenderer`). */
export const COMPONENT_PART_TYPE_ID = 'D853C60E-B179-4B80-BFF3-B3BAF7A6559F';

/** Normalized cross-platform dashboard part kind. */
export type DashboardPartKind = 'view' | 'query' | 'artifact' | 'component' | 'weburl' | 'unknown';

/** Metadata descriptor for a registered dashboard part type. */
export interface DashboardPartTypeDescriptor {
    /** Stable UUID matching `MJ: Dashboard Part Types.ID` (or custom identifier). */
    Id: string;
    /** Canonical name (e.g., `'View'`, `'Query'`, `'Artifact'`, `'WebURL'`, `'Component'`). */
    Name: string;
    /** Normalized cross-platform kind. */
    Kind: DashboardPartKind;
    /** Default Font Awesome icon class. */
    DefaultIcon: string;
    /** True for built-in non-Component Data & Views parts (`View`, `Query`, `Artifact`, `WebURL`). */
    IsBuiltInDataView: boolean;
}

/** Built-in MemberJunction dashboard part types. */
export const BUILT_IN_DASHBOARD_PART_TYPES: readonly DashboardPartTypeDescriptor[] = [
    {
        Id: VIEW_PART_TYPE_ID,
        Name: 'View',
        Kind: 'view',
        DefaultIcon: 'fa-solid fa-table',
        IsBuiltInDataView: true,
    },
    {
        Id: QUERY_PART_TYPE_ID,
        Name: 'Query',
        Kind: 'query',
        DefaultIcon: 'fa-solid fa-database',
        IsBuiltInDataView: true,
    },
    {
        Id: ARTIFACT_PART_TYPE_ID,
        Name: 'Artifact',
        Kind: 'artifact',
        DefaultIcon: 'fa-solid fa-wand-magic-sparkles',
        IsBuiltInDataView: true,
    },
    {
        Id: WEB_URL_PART_TYPE_ID,
        Name: 'WebURL',
        Kind: 'weburl',
        DefaultIcon: 'fa-solid fa-globe',
        IsBuiltInDataView: true,
    },
    {
        Id: COMPONENT_PART_TYPE_ID,
        Name: 'Component',
        Kind: 'component',
        DefaultIcon: 'fa-solid fa-cubes',
        IsBuiltInDataView: false,
    },
];

/** Built-in non-Component dashboard part types supported natively on Card Grid via `PartType.DriverClass`. */
const BUILT_IN_DATA_VIEW_PART_TYPES = new Set<string>(['view', 'query', 'artifact', 'weburl']);

/**
 * Returns true when `partTypeName` names one of the built-in Data & Views part types
 * (`View`, `Query`, `Artifact`, `WebURL`) that mount via their `MJ: Dashboard Part Types` `DriverClass`.
 */
export function IsBuiltInDataViewPartType(partTypeName: string | null | undefined): boolean {
    const clean = partTypeName?.trim().toLowerCase();
    return Boolean(clean && BUILT_IN_DATA_VIEW_PART_TYPES.has(clean));
}

/**
 * Resolves a {@link DashboardPartKind} from a Dashboard Part Type name and optional `partTypeId`.
 * Recognizes `COMPONENT_PART_TYPE_ID` (`UUIDsEqual`) as `'component'` even when metadata lookup fails.
 */
export function KindFromPartType(name: string, partTypeId?: string): DashboardPartKind {
    if (IsNonEmptyString(partTypeId)) {
        if (UUIDsEqual(partTypeId, COMPONENT_PART_TYPE_ID)) return 'component';
        if (UUIDsEqual(partTypeId, QUERY_PART_TYPE_ID)) return 'query';
        if (UUIDsEqual(partTypeId, ARTIFACT_PART_TYPE_ID)) return 'artifact';
        if (UUIDsEqual(partTypeId, VIEW_PART_TYPE_ID)) return 'view';
        if (UUIDsEqual(partTypeId, WEB_URL_PART_TYPE_ID)) return 'weburl';
    }
    const normalized = (name ?? '').trim().toLowerCase();
    if (normalized === 'view') return 'view';
    if (normalized === 'query') return 'query';
    if (normalized === 'artifact') return 'artifact';
    if (normalized === 'component') return 'component';
    if (normalized === 'weburl' || normalized === 'web url' || normalized === 'url') return 'weburl';
    return 'unknown';
}

/**
 * Returns the canonical `MJ: Dashboard Part Types` UUID for a normalized {@link DashboardPartKind},
 * or `''` for `'unknown'`.
 */
export function PartTypeIdForKind(kind: DashboardPartKind): string {
    switch (kind) {
        case 'component': return COMPONENT_PART_TYPE_ID;
        case 'query': return QUERY_PART_TYPE_ID;
        case 'artifact': return ARTIFACT_PART_TYPE_ID;
        case 'view': return VIEW_PART_TYPE_ID;
        case 'weburl': return WEB_URL_PART_TYPE_ID;
        default: return '';
    }
}

/**
 * Returns the canonical `MJ: Dashboard Part Types.Name` for a normalized {@link DashboardPartKind}.
 */
export function PartTypeNameForKind(kind: DashboardPartKind): string {
    switch (kind) {
        case 'component': return 'Component';
        case 'query': return 'Query';
        case 'artifact': return 'Artifact';
        case 'view': return 'View';
        case 'weburl': return 'WebURL';
        default: return 'Custom';
    }
}

/**
 * Lightweight, framework-agnostic registry of dashboard part types.
 * Pre-populated with {@link BUILT_IN_DASHBOARD_PART_TYPES} and extensible with custom host part types.
 */
export class DashboardPartTypeRegistry {
    private readonly byId = new UUIDMap<DashboardPartTypeDescriptor>();
    private readonly byName = new Map<string, DashboardPartTypeDescriptor>();

    constructor(initialDescriptors: readonly DashboardPartTypeDescriptor[] = BUILT_IN_DASHBOARD_PART_TYPES) {
        for (const descriptor of initialDescriptors) {
            this.Register(descriptor);
        }
    }

    /** Registers or updates a dashboard part type descriptor. */
    public Register(descriptor: DashboardPartTypeDescriptor): void {
        const cleanId = descriptor.Id.trim();
        const cleanName = descriptor.Name.trim();
        if (!cleanId || !cleanName) {
            return;
        }
        const normalized: DashboardPartTypeDescriptor = {
            ...descriptor,
            Id: cleanId,
            Name: cleanName,
        };
        this.byId.Set(cleanId, normalized);
        this.byName.set(cleanName.toLowerCase(), normalized);
    }

    /** Resolves a part type descriptor by UUID (case-insensitive via `UUIDMap`). */
    public FindById(id: string | null | undefined): DashboardPartTypeDescriptor | undefined {
        if (!id || !id.trim()) return undefined;
        return this.byId.Get(id.trim());
    }

    /** Resolves a part type descriptor by name (case-insensitive, trimmed). */
    public FindByName(name: string | null | undefined): DashboardPartTypeDescriptor | undefined {
        if (!name || !name.trim()) return undefined;
        return this.byName.get(name.trim().toLowerCase());
    }

    /** Resolves the normalized {@link DashboardPartKind} using registered descriptors before built-in fallbacks. */
    public ResolveKind(name: string | null | undefined, partTypeId?: string | null): DashboardPartKind {
        const byIdMatch = this.FindById(partTypeId);
        if (byIdMatch) return byIdMatch.Kind;
        const byNameMatch = this.FindByName(name);
        if (byNameMatch) return byNameMatch.Kind;
        return KindFromPartType(name ?? '', partTypeId ?? undefined);
    }

    /** Lists all registered part type descriptors. */
    public ListAll(): DashboardPartTypeDescriptor[] {
        const seen = new Set<string>();
        const out: DashboardPartTypeDescriptor[] = [];
        for (const descriptor of this.byName.values()) {
            const key = NormalizeUUID(descriptor.Id);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ ...descriptor });
        }
        return out;
    }
}
