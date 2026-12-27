/**
 * Built-in curated PII detection profiles and entity-type classification helpers.
 */

import type {
    PIIEntityType,
    PIIPolicyProfile,
    PIIProfileDefinition,
    PIIStage1EntityType,
    PIIStage2EntityType,
    PIIStage2Mode,
} from './types.js';

/** All 16 Stage-1 deterministic structured PII and credential entity types. */
export const STAGE1_ENTITY_TYPES: readonly PIIStage1EntityType[] = [
    'US_SSN',
    'US_ITIN',
    'US_EIN',
    'CREDIT_CARD',
    'IBAN_CODE',
    'US_NPI',
    'US_ABA_ROUTING',
    'EMAIL_ADDRESS',
    'PHONE_NUMBER',
    'IP_ADDRESS',
    'US_PASSPORT',
    'US_DRIVER_LICENSE',
    'API_KEY',
    'JWT',
    'BEARER_TOKEN',
    'PEM_PRIVATE_KEY',
];

/** All 10 Stage-2 semantic / unstructured NER and clinical PHI entity types. */
export const STAGE2_SEMANTIC_ENTITY_TYPES: readonly PIIStage2EntityType[] = [
    'PERSON',
    'LOCATION',
    'ORGANIZATION',
    'DATE_TIME',
    'FINANCIAL_ACCOUNT',
    'MEDICAL_CONDITION',
    'MEDICAL_MEDICATION',
    'US_MBI',
    'HEALTH_PLAN_ID',
    'MRN',
];

/** Credential-only subset used by `CredentialsOnly` profile. */
export const CREDENTIAL_ENTITY_TYPES: readonly PIIStage1EntityType[] = [
    'API_KEY',
    'JWT',
    'BEARER_TOKEN',
    'PEM_PRIVATE_KEY',
];

const STAGE2_ENTITY_SET: ReadonlySet<string> = new Set(STAGE2_SEMANTIC_ENTITY_TYPES);
const STAGE1_ENTITY_SET: ReadonlySet<string> = new Set(STAGE1_ENTITY_TYPES);

/** Accept canonical built-in names and non-empty custom labels in external policies. */
export function IsValidPIIEntityType(value: string): value is PIIEntityType {
    return typeof value === 'string' &&
        (STAGE1_ENTITY_SET.has(value) || STAGE2_ENTITY_SET.has(value) || /^CUSTOM:\S.*$/.test(value));
}

/** Registry of built-in policy profiles. */
export const PII_PROFILE_DEFINITIONS: Readonly<Record<PIIPolicyProfile, PIIProfileDefinition>> = {
    StructuredPII: {
        Name: 'StructuredPII',
        Description: 'High-precision deterministic structured PII and credentials with zero NER noise.',
        EntityTypes: STAGE1_ENTITY_TYPES,
        DefaultScoreThreshold: 0.70,
        DefaultStage2Mode: 'AmbiguousOnly',
        DefaultStage2FailureMode: 'FallbackToStage1',
        IgnoreLoopbackAndPrivateIPs: true,
    },
    CredentialsOnly: {
        Name: 'CredentialsOnly',
        Description: 'Secrets, API keys, JWTs, bearer tokens, and PEM private keys only.',
        EntityTypes: CREDENTIAL_ENTITY_TYPES,
        DefaultScoreThreshold: 0.80,
        DefaultStage2Mode: 'Off',
        DefaultStage2FailureMode: 'FallbackToStage1',
        IgnoreLoopbackAndPrivateIPs: true,
    },
    EnterpriseNER: {
        Name: 'EnterpriseNER',
        Description: 'Structured PII plus high-precision PERSON and LOCATION semantic NER.',
        EntityTypes: [...STAGE1_ENTITY_TYPES, 'PERSON', 'LOCATION'],
        DefaultScoreThreshold: 0.70,
        EntityScoreThresholds: {
            PERSON: 0.70,
            LOCATION: 0.75,
        },
        DefaultStage2Mode: 'AmbiguousOnly',
        DefaultStage2FailureMode: 'FallbackToStage1',
        IgnoreLoopbackAndPrivateIPs: true,
    },
    HIPAA_SafeHarbor: {
        Name: 'HIPAA_SafeHarbor',
        Description: 'Structured PII plus clinical/PHI identifiers and semantic categories; fails closed if Stage 2 is unavailable.',
        EntityTypes: [
            ...STAGE1_ENTITY_TYPES,
            'PERSON',
            'LOCATION',
            'ORGANIZATION',
            'DATE_TIME',
            'FINANCIAL_ACCOUNT',
            'MEDICAL_CONDITION',
            'MEDICAL_MEDICATION',
            'US_MBI',
            'HEALTH_PLAN_ID',
            'MRN',
        ],
        DefaultScoreThreshold: 0.65,
        DefaultStage2Mode: 'Always',
        DefaultStage2FailureMode: 'FailClosed',
        IgnoreLoopbackAndPrivateIPs: true,
    },
    PCIDSS: {
        Name: 'PCIDSS',
        Description: 'Payment card numbers, banking identifiers, and credentials with fail-closed Stage-2 escalation.',
        EntityTypes: [
            'CREDIT_CARD',
            'US_ABA_ROUTING',
            'IBAN_CODE',
            'FINANCIAL_ACCOUNT',
            ...CREDENTIAL_ENTITY_TYPES,
        ],
        DefaultScoreThreshold: 0.70,
        DefaultStage2Mode: 'AmbiguousOnly',
        DefaultStage2FailureMode: 'FailClosed',
        IgnoreLoopbackAndPrivateIPs: true,
    },
};

/** Returns the profile definition for a named policy profile. */
export function GetProfileDefinition(profile: PIIPolicyProfile): PIIProfileDefinition {
    return PII_PROFILE_DEFINITIONS[profile];
}

/** Type guard verifying whether a string is a valid built-in `PIIPolicyProfile`. */
export function IsValidPIIPolicyProfile(value: string): value is PIIPolicyProfile {
    return Object.prototype.hasOwnProperty.call(PII_PROFILE_DEFINITIONS, value);
}

/**
 * Returns `true` when an entity type requires Stage-2 semantic/unstructured detection
 * (Stage-2 NER/PHI categories or `CUSTOM:*` labels).
 */
export function IsSemanticEntityType(entityType: PIIEntityType): boolean {
    return STAGE2_ENTITY_SET.has(entityType) || entityType.startsWith('CUSTOM:');
}

/**
 * Returns `true` when the given `profile` and/or explicit `entityTypes` require Stage-2
 * semantic or fail-closed detection — meaning `EnableStage2: 'Off'` cannot safely be used.
 */
export function PolicyRequiresStage2Detection(
    profile: PIIPolicyProfile = 'StructuredPII',
    entityTypes?: readonly PIIEntityType[]
): boolean {
    const profileDef = GetProfileDefinition(profile);
    return (
        profileDef.DefaultStage2FailureMode === 'FailClosed' ||
        profileDef.EntityTypes.some((e) => IsSemanticEntityType(e)) ||
        (entityTypes?.some((e) => IsSemanticEntityType(e)) ?? false)
    );
}

/**
 * Validates that `enableStage2` is compatible with `profile` and `entityTypes`.
 * Returns a human-readable error message when `enableStage2 === 'Off'` conflicts with a
 * fail-closed/semantic profile or semantic `entityTypes`, or `null` when valid.
 */
export function ValidateStage2ModeForPolicy(
    enableStage2: PIIStage2Mode | undefined,
    profile: PIIPolicyProfile = 'StructuredPII',
    entityTypes?: readonly PIIEntityType[]
): string | null {
    if (enableStage2 !== 'Off' || !PolicyRequiresStage2Detection(profile, entityTypes)) {
        return null;
    }
    const profileDef = GetProfileDefinition(profile);
    const profileRequires =
        profileDef.DefaultStage2FailureMode === 'FailClosed' ||
        profileDef.EntityTypes.some((e) => IsSemanticEntityType(e));
    if (profileRequires) {
        return `EnableStage2 cannot be 'Off' for profile '${profile}', which requires Stage-2 semantic/fail-closed detection.`;
    }
    const semanticTypes = (entityTypes ?? []).filter((e) => IsSemanticEntityType(e));
    return `EnableStage2 cannot be 'Off' when EntityTypes includes semantic Stage-2 categories (${semanticTypes.join(', ')}).`;
}
