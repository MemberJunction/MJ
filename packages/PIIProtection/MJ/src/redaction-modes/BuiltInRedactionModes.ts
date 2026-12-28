/**
 * Five built-in `BasePIIRedactionMode` subclasses matching `metadata/redaction-modes/.redaction-modes.json` 1:1:
 * - `RedactPIIRedactionMode` (`'RedactPIIRedactionMode'`)
 * - `MaskPIIRedactionMode` (`'MaskPIIRedactionMode'`)
 * - `HashPIIRedactionMode` (`'HashPIIRedactionMode'`)
 * - `ReplacePIIRedactionMode` (`'ReplacePIIRedactionMode'`)
 * - `PseudonymizePIIRedactionMode` (`'PseudonymizePIIRedactionMode'`)
 */

import { RegisterClass } from '@memberjunction/global';
import {
    type IPIIRedactionOperator,
    MaskOperator,
    PseudonymizeOperator,
    RedactOperator,
    ReplaceOperator,
} from '@memberjunction/pii-protection';
import { KeyedHmacHashOperator } from '../PIIHashSecret.js';
import { BasePIIRedactionMode } from './BasePIIRedactionMode.js';

/** 1. Irreversible bracketed redaction mode (`[REDACTED_{TYPE}]`). */
@RegisterClass(BasePIIRedactionMode, 'RedactPIIRedactionMode')
export class RedactPIIRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'redact';
    public readonly IsReversible = false;
    public override readonly Description =
        'Irreversibly replaces detected PII with a typed bracketed marker such as [REDACTED_US_SSN].';

    public ToOperator(defaultConfigJson?: string | null): IPIIRedactionOperator {
        return this.WrapOperatorWithDefaults(new RedactOperator(), defaultConfigJson);
    }
}

/** 2. Format-preserving partial masking mode (`***-**-6789`, `j***@example.org`). */
@RegisterClass(BasePIIRedactionMode, 'MaskPIIRedactionMode')
export class MaskPIIRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'mask';
    public readonly IsReversible = false;
    public override readonly Description =
        'Irreversibly masks sensitive characters while optionally preserving trailing verification digits or email domains.';

    public ToOperator(defaultConfigJson?: string | null): IPIIRedactionOperator {
        return this.WrapOperatorWithDefaults(new MaskOperator(), defaultConfigJson);
    }
}

/** 3. Deterministic server-keyed HMAC-SHA256 hash mode (`[HASH:{TYPE}:{hex}]`). */
@RegisterClass(BasePIIRedactionMode, 'HashPIIRedactionMode')
export class HashPIIRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'hash';
    public readonly IsReversible = false;
    public override readonly Description =
        'Irreversibly replaces PII values with a deterministic server-keyed HMAC-SHA256 digest preserving cross-record correlation.';

    public ToOperator(defaultConfigJson?: string | null): IPIIRedactionOperator {
        return this.WrapOperatorWithDefaults(new KeyedHmacHashOperator(), defaultConfigJson);
    }
}

/** 4. Compact static replacement mode (`<{TYPE}>` or custom template). */
@RegisterClass(BasePIIRedactionMode, 'ReplacePIIRedactionMode')
export class ReplacePIIRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'replace';
    public readonly IsReversible = false;
    public override readonly Description =
        'Irreversibly substitutes detected PII with a compact typed label (<PERSON>, <EMAIL_ADDRESS>) or custom template.';

    public ToOperator(defaultConfigJson?: string | null): IPIIRedactionOperator {
        return this.WrapOperatorWithDefaults(new ReplaceOperator(), defaultConfigJson);
    }
}

/** 5. Reversible coreference-preserving pseudonymization mode (`[[PII:TYPE_N]]`). */
@RegisterClass(BasePIIRedactionMode, 'PseudonymizePIIRedactionMode')
export class PseudonymizePIIRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'pseudonymize';
    public readonly IsReversible = true;
    public override readonly Description =
        'Reversibly replaces PII with coreference-preserving [[PII:TYPE_N]] placeholders backed by a permission-gated PIIVault.';

    public ToOperator(defaultConfigJson?: string | null): IPIIRedactionOperator {
        return this.WrapOperatorWithDefaults(new PseudonymizeOperator(), defaultConfigJson);
    }
}

/**
 * Static tree-shaking guard ensuring all 5 built-in `BasePIIRedactionMode` `@RegisterClass`
 * decorators execute and remain in server/bundler outputs.
 */
export function LoadBuiltInPIIRedactionModes(): void {
    void RedactPIIRedactionMode;
    void MaskPIIRedactionMode;
    void HashPIIRedactionMode;
    void ReplacePIIRedactionMode;
    void PseudonymizePIIRedactionMode;
}
