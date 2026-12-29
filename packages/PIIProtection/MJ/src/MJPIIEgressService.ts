import {
    BasePIIEgressService, type PIIEgressResolveContext, type PIIEgressVaultContext, type ResolvedPIIEgressMode
} from '@memberjunction/ai-prompts';
import { NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { type PIIProtectionEngine, PIIVault } from '@memberjunction/pii-protection';
import {
    DeriveUserSettingVaultRowID, EncryptedPIIVaultStorage, PIIVaultAccessDeniedError, PIIVaultConflictError
} from './EncryptedPIIVaultStorage.js';
import { DEFAULT_VAULT_TTL_MS, MAX_VAULT_SAVE_CONFLICT_RETRIES, MJPIIProtectionEngine } from './MJPIIProtectionEngine.js';
import { IsInsidePIIDecisionCall, RunWithPIIDecisionContext } from './MJPromptPIIDecisionModel.js';

/** Only authenticated scopes can reopen an encrypted vault. A bare prompt gets an ephemeral vault. */
function scopedVaultID(context: PIIEgressVaultContext): string | undefined {
    const owner = context.ContextUser?.ID;
    if (!owner) return undefined;
    if (context.VaultID) return NormalizeUUID(context.VaultID);
    return context.ConversationID ? DeriveUserSettingVaultRowID(owner, 'egress:' + context.ConversationID) : undefined;
}

@RegisterClass(BasePIIEgressService, 'MJPIIEgressService')
export class MJPIIEgressService extends BasePIIEgressService {
    private readonly versions = new WeakMap<PIIVault, number>();

    public override async ResolveRedactionMode(id: string, context: PIIEgressResolveContext): Promise<ResolvedPIIEgressMode | null> {
        const mode = await MJPIIProtectionEngine.Instance.ModeResolver.ResolveByID(id, context.ContextUser, context.Provider);
        if (!mode || mode.Row.Status !== 'Active') return null;
        return {
            OperatorName: mode.OperatorName, Operator: mode.Operator,
            IsReversible: mode.IsReversible, Config: mode.DefaultConfig
        };
    }

    public override async ResolveEngine(): Promise<PIIProtectionEngine> {
        return MJPIIProtectionEngine.Instance.CoreEngine;
    }

    public override IsInsidePIIDecisionCall(): boolean {
        return IsInsidePIIDecisionCall();
    }

    public override RunInContext<T>(context: PIIEgressResolveContext, work: () => Promise<T>): Promise<T> {
        return RunWithPIIDecisionContext(context, work);
    }

    public override async GetOrCreateVault(context: PIIEgressVaultContext): Promise<PIIVault> {
        const id = scopedVaultID(context);
        const existing = id ? await this.storage.LoadForUserWithVersion(id, context.ContextUser, context.Provider) : undefined;
        const vault = existing ? PIIVault.FromSnapshot(existing.Snapshot) : new PIIVault({
            VaultID: id, OwnerUserID: context.ContextUser?.ID,
            ConversationID: context.ConversationID, TTLMs: DEFAULT_VAULT_TTL_MS
        });
        this.assertScope(vault, context);
        this.versions.set(vault, existing?.Version ?? 0);
        return vault;
    }

    public override async PersistVault(vault: PIIVault, context: PIIEgressVaultContext): Promise<void> {
        this.assertScope(vault, context);
        if (!scopedVaultID(context)) return;
        const version = this.versions.get(vault);
        if (version == null) throw new PIIVaultAccessDeniedError(vault.VaultID, 'PII vault scope mismatch.');
        // A stale parallel attempt must never overwrite mappings issued by another turn.
        await this.storage.SaveForUser(vault.ExportSnapshot(), context.ContextUser, context.Provider, { ExpectedVersion: version });
        this.versions.set(vault, version + 1);
    }

    public override async ApplyWithVault<T>(vault: PIIVault, context: PIIEgressVaultContext, apply: (current: PIIVault) => T): Promise<T> {
        this.assertScope(vault, context);
        const id = scopedVaultID(context);
        if (!id) return apply(vault);
        return MJPIIProtectionEngine.Instance.WithVaultLock(id, async () => {
            for (let attempt = 0; ; attempt++) {
                const current = attempt === 0 ? vault : await this.GetOrCreateVault(context);
                const result = apply(current);
                try {
                    await this.PersistVault(current, context);
                    return result;
                } catch (error) {
                    if (!(error instanceof PIIVaultConflictError) || attempt >= MAX_VAULT_SAVE_CONFLICT_RETRIES) throw error;
                }
            }
        });
    }

    private get storage(): EncryptedPIIVaultStorage {
        const storage = MJPIIProtectionEngine.Instance.VaultStorage;
        if (!(storage instanceof EncryptedPIIVaultStorage)) throw new Error('PII egress requires encrypted vault storage.');
        return storage;
    }

    private assertScope(vault: PIIVault, context: PIIEgressVaultContext): void {
        const id = scopedVaultID(context);
        // Even a vault administrator cannot impersonate another owner through automatic egress.
        if (vault.IsExpired() || (id && !UUIDsEqual(vault.VaultID, id)) ||
            !UUIDsEqual(vault.OwnerUserID, context.ContextUser?.ID) ||
            !UUIDsEqual(vault.ConversationID, context.ConversationID)) {
            throw new PIIVaultAccessDeniedError(vault.VaultID, 'PII vault scope mismatch.');
        }
    }
}

/** Retain the registration in tree-shaken server builds. */
export function LoadMJPIIEgressService(): void {
    void MJPIIEgressService;
}
