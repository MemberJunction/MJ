import type { PIIEntityType } from '@memberjunction/pii-protection';

/** Labels shared by Presidio's built-ins, the MJ recognizer profiles, and the core detector. */
const sharedLabels: readonly PIIEntityType[] = [
    'PERSON', 'LOCATION', 'ORGANIZATION', 'DATE_TIME', 'US_SSN', 'US_ITIN', 'CREDIT_CARD',
    'IBAN_CODE', 'EMAIL_ADDRESS', 'PHONE_NUMBER', 'IP_ADDRESS', 'US_PASSPORT', 'US_DRIVER_LICENSE',
    'MEDICAL_CONDITION', 'MEDICAL_MEDICATION', 'US_MBI', 'US_NPI', 'HEALTH_PLAN_ID', 'MRN',
];

const wireToCore = new Map<string, PIIEntityType>(sharedLabels.map(label => [label, label]));
wireToCore.set('US_BANK_NUMBER', 'FINANCIAL_ACCOUNT');
wireToCore.set('ABA_ROUTING_NUMBER', 'US_ABA_ROUTING');
wireToCore.set('MEDICAL_LICENSE', 'CUSTOM:MEDICAL_LICENSE');
wireToCore.set('NRP', 'CUSTOM:NRP');

const coreToWire = new Map<PIIEntityType, string>([...wireToCore].map(([wire, core]) => [core, wire]));
// Presidio's MedicalNERRecognizer names this differently from the MJ profile.
wireToCore.set('MEDICAL_DISEASE_DISORDER', 'MEDICAL_CONDITION');
wireToCore.set('US_HEALTH_INSURANCE_MEMBER_ID', 'HEALTH_PLAN_ID');

/** Presidio custom recognizers use the bare label on the wire. */
export function ToPresidioEntityType(type: PIIEntityType): string | undefined {
    if (type.startsWith('CUSTOM:')) {
        return type.slice('CUSTOM:'.length).trim() || undefined;
    }
    return coreToWire.get(type);
}

/** Unrecognized wire labels remain custom types and must also pass the request's allowlist. */
export function FromPresidioEntityType(label: string): PIIEntityType {
    if (label.startsWith('CUSTOM:')) return `CUSTOM:${label.slice('CUSTOM:'.length)}`;
    return wireToCore.get(label) ?? `CUSTOM:${label}`;
}

/** Build the entity filter. An empty list means there is nothing for Presidio to analyze. */
export function ToPresidioEntityTypes(types: readonly PIIEntityType[]): string[] {
    const labels = new Set<string>();
    for (const type of types) {
        const label = ToPresidioEntityType(type);
        if (label) labels.add(label);
        if (type === 'MEDICAL_CONDITION') labels.add('MEDICAL_DISEASE_DISORDER');
        if (type === 'HEALTH_PLAN_ID') labels.add('US_HEALTH_INSURANCE_MEMBER_ID');
    }
    return [...labels];
}
