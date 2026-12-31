/**
 * @fileoverview Startup validator for encryption key configuration.
 *
 * This class is registered with @RegisterForStartup to run during server bootstrap.
 * It performs two critical validations:
 *
 * 1. **Field metadata check**: Ensures no entity fields have `Encrypt=true` with a null
 *    `EncryptionKeyID`, which would cause saves to be rejected at runtime.
 *
 * 2. **Key material accessibility**: Probes each active encryption key's source provider
 *    (env vars, config files, cloud vaults) to verify key material is actually accessible.
 *    This catches misconfigurations (missing env vars, unreachable vaults) at startup
 *    rather than at the first save/load attempt.
 *
 * Priority is set to 200 (runs after EncryptionEngineBase at default 100) to ensure
 * encryption metadata is loaded before validation begins.
 *
 * @module @memberjunction/encryption
 */

import { IMetadataProvider, IStartupSink, LogStatusEx, Metadata, RegisterForStartup, UserInfo } from '@memberjunction/core';
import { BaseSingleton, UUIDSet } from '@memberjunction/global';
import { EncryptionEngine } from './EncryptionEngine';
import { EncryptionKeyUnavailableError, ReportEncryptionKeyUnavailable, ResetEncryptionKeyUnavailableDiagnostic } from './EncryptionKeyUnavailableError';

/**
 * Validates encryption key configuration at server startup.
 *
 * Registered with `@RegisterForStartup` at priority 200 (after metadata engines load).
 * Severity is 'error' — validation failures are logged prominently but don't prevent
 * startup, allowing the server to come up for non-encryption operations while making
 * the misconfiguration impossible to miss.
 */
@RegisterForStartup({ priority: 200, severity: 'error', description: 'Encryption key material validation' })
export class EncryptionStartupValidator extends BaseSingleton<EncryptionStartupValidator> implements IStartupSink {
    protected constructor() {
        super();
    }

    public static get Instance(): EncryptionStartupValidator {
        return super.getInstance<EncryptionStartupValidator>();
    }

    /**
     * Called by StartupManager during server bootstrap.
     *
     * Performs two critical validations:
     * 1. Checks that no entity fields have `Encrypt=true` with a null `EncryptionKeyID`
     * 2. Validates that all active encryption keys have accessible key material
     */
    public async HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const engine = EncryptionEngine.Instance;
        await engine.Config(false, contextUser);

        let hasErrors = false;

        // Phase 1: Check for fields marked Encrypt=true but missing EncryptionKeyID
        const misconfiguredFields = this.findMisconfiguredEncryptedFields(provider);
        if (misconfiguredFields.length > 0) {
            this.logMisconfiguredFieldsWarning(misconfiguredFields);
            hasErrors = true;
        }

        // Phase 2: Validate all active keys have accessible key material. A key an entity field
        // encrypts with is required: saves through that field fail without it. Any other key only
        // decrypts values encrypted elsewhere (an app ships credentials under its own key, given only
        // to some installs), so a problem with one is reported as a warning, not a failure.
        const activeKeys = engine.ActiveEncryptionKeys;
        if (activeKeys.length > 0) {
            const results = await engine.ValidateAllKeys(contextUser);
            const fieldKeyIds = this.findFieldEncryptionKeyIds(provider);
            const failures = results.filter(r => !r.IsAccessible);
            for (const result of results) {
                const diagnostic = new EncryptionKeyUnavailableError(
                    result.KeyId, result.KeyName, result.SourceType, result.LookupValue, result.KeyVersion, 'Startup'
                );
                if (result.IsAccessible) ResetEncryptionKeyUnavailableDiagnostic(diagnostic);
                else ReportEncryptionKeyUnavailable(diagnostic);
            }
            if (failures.some(r => fieldKeyIds.Has(r.KeyId))) {
                hasErrors = true;
            } else if (failures.length === 0) {
                LogStatusEx({ message: `  ✓ All ${results.length} encryption key(s) validated successfully`, verboseOnly: true });
            }
        }

        if (hasErrors) {
            throw new Error(
                'Encryption configuration validation failed. ' +
                'See console output above for details and remediation steps. ' +
                'The server will continue to start, but encrypted field operations may fail.'
            );
        }
    }

    /** IDs of the keys entity fields encrypt with. */
    private findFieldEncryptionKeyIds(provider?: IMetadataProvider): UUIDSet {
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const ids = new UUIDSet();
        for (const entity of md.Entities) {
            for (const field of entity.Fields) {
                if (field.Encrypt && field.EncryptionKeyID) ids.Add(field.EncryptionKeyID);
            }
        }
        return ids;
    }

    /**
     * Finds entity fields that have Encrypt=true but no EncryptionKeyID set.
     */
    private findMisconfiguredEncryptedFields(provider?: IMetadataProvider): Array<{ entityName: string; fieldName: string }> {
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const misconfigured: Array<{ entityName: string; fieldName: string }> = [];

        for (const entity of md.Entities) {
            for (const field of entity.Fields) {
                if (field.Encrypt && !field.EncryptionKeyID) {
                    misconfigured.push({
                        entityName: entity.Name,
                        fieldName: field.Name
                    });
                }
            }
        }

        return misconfigured;
    }

    /**
     * Logs a prominent warning about fields configured for encryption but missing key references.
     */
    private logMisconfiguredFieldsWarning(fields: Array<{ entityName: string; fieldName: string }>): void {
        const border = '═'.repeat(70);
        const lines = [
            '',
            `╔${border}╗`,
            `║  ENCRYPTION CONFIGURATION WARNING`.padEnd(71) + `║`,
            `║`.padEnd(71) + `║`,
            `║  The following fields are marked Encrypt=true but have no`.padEnd(71) + `║`,
            `║  EncryptionKeyID configured. Data in these fields will be REJECTED`.padEnd(71) + `║`,
            `║  on save to prevent storing cleartext sensitive data.`.padEnd(71) + `║`,
            `║`.padEnd(71) + `║`,
        ];

        for (const f of fields) {
            lines.push(`║    • ${f.entityName}.${f.fieldName}`.padEnd(71) + `║`);
        }

        lines.push(`║`.padEnd(71) + `║`);
        lines.push(`║  Fix: Set EncryptionKeyID on these EntityField records.`.padEnd(71) + `║`);
        lines.push(`╚${border}╝`);
        lines.push('');

        console.error(lines.join('\n'));
    }
}
