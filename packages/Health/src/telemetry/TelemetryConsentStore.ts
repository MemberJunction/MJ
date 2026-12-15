import { randomBytes, randomUUID } from 'node:crypto';
import { BaseSingleton } from '@memberjunction/global';
import { LogStatus, Metadata, RunInEntityTransaction, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CredentialEngine } from '@memberjunction/credentials';
import type { MJScheduledJobEntity, MJTelemetryConfigEntity, MJTelemetryOutboundQueueEntity } from '@memberjunction/core-entities';
import { CONSENT_TIER_RANK, ConsentTierSatisfies, type ConsentTier } from './BaseTelemetrySink';
import { EffectiveTelemetryEndpointURL } from './TelemetryEndpoint';
import { SaveOrThrow, TransactionProviderOf } from './TelemetryDbSupport';
import { ShareLayerPackager } from './ShareLayerPackager';
import { ConsentStartWatermarks, MoveWatermarksForward } from './TelemetryWatermarks';
import { TIER_LOWERED_ERROR } from './TelemetrySendRunner';

export const TELEMETRY_SHARE_JOB_ID = 'AD2B8341-0F32-422D-BF48-F137FAE85FC1';
export const TELEMETRY_SIGNING_KEY_CREDENTIAL_TYPE = 'Telemetry Signing Key';
export const TELEMETRY_ENV = { Tier: 'MJ_TELEMETRY_SHARE_TIER', InstallID: 'MJ_TELEMETRY_INSTALL_ID', SigningKey: 'MJ_TELEMETRY_SIGNING_KEY' } as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_PATTERN = /^(?:[0-9a-fA-F]{2}){32,}$/;
const CONFIG_ENTITY = 'MJ: Telemetry Configs';
const SCHEDULED_JOB_ENTITY = 'MJ: Scheduled Jobs';
const QUEUE_ENTITY = 'MJ: Telemetry Outbound Queues';
const CREDENTIAL_SUBSYSTEM = 'Telemetry Share Layer';
const MANAGED_ERROR = 'The consent tier of this install is managed by MJ Central.';

export interface EnvironmentConsent { ConsentTier: ConsentTier; InstallID: string; SigningKeyHex: string; }

export interface TelemetryConsentState {
    ConsentTier: ConsentTier;
    InstallID: string;
    /** The receiver address: `MJ_TELEMETRY_ENDPOINT_URL` when it is set, else the address on the config row. */
    EndpointURL: string;
    BatchCadenceMinutes: number;
    /** True when MJ Central set the consent through environment variables. */
    ManagedByEnvironment: boolean;
    /** True when the receiver knows the signing key. */
    KeyRegistered: boolean;
    ConsentChangedAt: Date | null;
}

function isConsentTier(value: string): value is ConsentTier {
    return Object.prototype.hasOwnProperty.call(CONSENT_TIER_RANK, value);
}

/** The consent that MJ Central set through environment variables, or null when it set none. */
export function ReadEnvironmentConsent(env: Readonly<Record<string, string | undefined>>): EnvironmentConsent | null {
    const tier = env[TELEMETRY_ENV.Tier]?.trim();
    if (!tier) return null;
    if (!isConsentTier(tier)) throw new Error(`${TELEMETRY_ENV.Tier} has an unknown consent tier '${tier}'.`);
    const installID = env[TELEMETRY_ENV.InstallID]?.trim() ?? '';
    if (!UUID_PATTERN.test(installID)) throw new Error(`${TELEMETRY_ENV.InstallID} must be a UUID when ${TELEMETRY_ENV.Tier} is set.`);
    const key = env[TELEMETRY_ENV.SigningKey]?.trim() ?? '';
    if (!KEY_PATTERN.test(key)) throw new Error(`${TELEMETRY_ENV.SigningKey} must be a hex key of at least 32 bytes when ${TELEMETRY_ENV.Tier} is set.`);
    return { ConsentTier: tier, InstallID: installID, SigningKeyHex: key };
}

/** A new HMAC signing key: 32 random bytes as lower-case hex. */
export function GenerateSigningKeyHex(): string {
    return randomBytes(32).toString('hex');
}

/** The send job runs for every tier other than `Off`. */
export function JobStatusForTier(tier: ConsentTier): 'Active' | 'Disabled' {
    return tier === 'Off' ? 'Disabled' : 'Active';
}

/**
 * Reads and writes the telemetry consent of this install: the tier, the install ID and the signing key.
 * When MJ Central sets the consent through environment variables, those values win and the tier cannot be changed here.
 * Every method takes the system user: the telemetry rows are read and written only as that user.
 */
export class TelemetryConsentStore extends BaseSingleton<TelemetryConsentStore> {
    protected constructor() {
        super();
    }

    public static get Instance(): TelemetryConsentStore {
        return super.getInstance<TelemetryConsentStore>();
    }

    /** The current consent. Creates the config row with tier `Off` the first time. */
    public async GetState(systemUser: UserInfo, provider?: IMetadataProvider): Promise<TelemetryConsentState> {
        const envConsent = ReadEnvironmentConsent(process.env);
        const row = await this.loadOrCreateRow(systemUser, provider);
        return this.toState(row, envConsent);
    }

    /**
     * Saves a new tier and turns the send job on or off to match, in one transaction, as the system user.
     * When the tier rises, each newly included section starts at the consent time (see `ConsentStartWatermarks`).
     * `changedBy` is the user who chose the tier. Throws when MJ Central manages the tier.
     */
    public async SetConsentTier(tier: ConsentTier, changedBy: UserInfo, systemUser: UserInfo, provider?: IMetadataProvider): Promise<TelemetryConsentState> {
        if (ReadEnvironmentConsent(process.env)) throw new Error(MANAGED_ERROR);
        const md = provider ?? Metadata.Provider;
        const row = await RunInEntityTransaction(TransactionProviderOf(md), async () => {
            const config = await this.loadOrCreateRow(systemUser, md);
            await this.saveTier(config, tier, changedBy, systemUser, md);
            await this.setJobStatus(tier, systemUser, md);
            return config;
        });
        return this.toState(row, null);
    }

    /**
     * Applies the consent that MJ Central sets through environment variables, in one transaction, as
     * the system user: saves the tier on the config row when it differs (newly included sections then
     * start now) and sets the send job status to match. Gives null and does nothing when the variables
     * are not set.
     */
    public async ApplyEnvironmentConsent(systemUser: UserInfo, provider?: IMetadataProvider): Promise<TelemetryConsentState | null> {
        const envConsent = ReadEnvironmentConsent(process.env);
        if (!envConsent) return null;
        const md = provider ?? Metadata.Provider;
        const row = await RunInEntityTransaction(TransactionProviderOf(md), async () => {
            const config = await this.loadOrCreateRow(systemUser, md);
            if (config.ConsentTier !== envConsent.ConsentTier) await this.saveTier(config, envConsent.ConsentTier, systemUser, systemUser, md);
            await this.setJobStatus(envConsent.ConsentTier, systemUser, md);
            return config;
        });
        return this.toState(row, envConsent);
    }

    /** The hex key this install signs packages with. Creates and stores one the first time. */
    public async GetSigningKeyHex(systemUser: UserInfo, provider?: IMetadataProvider): Promise<string> {
        const envConsent = ReadEnvironmentConsent(process.env);
        if (envConsent) return envConsent.SigningKeyHex;
        const row = await this.loadOrCreateRow(systemUser, provider);
        return this.readOrCreateKey(row, systemUser, provider);
    }

    /** Records that the receiver accepted the signing key. Does nothing when MJ Central manages the consent. */
    public async MarkKeyRegistered(systemUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
        if (ReadEnvironmentConsent(process.env)) return;
        const row = await this.loadOrCreateRow(systemUser, provider);
        if (row.KeyRegisteredAt) return;
        row.KeyRegisteredAt = new Date();
        await SaveOrThrow(row, 'telemetry key registration');
    }

    /** Loads the oldest config row from the database, or creates the single row when there is none. */
    private async loadOrCreateRow(user: UserInfo, provider?: IMetadataProvider): Promise<MJTelemetryConfigEntity> {
        const md = provider ?? Metadata.Provider;
        const rv = RunView.FromMetadataProvider(md);
        const result = await rv.RunView<MJTelemetryConfigEntity>({
            EntityName: CONFIG_ENTITY,
            OrderBy: '__mj_CreatedAt ASC',
            MaxRows: 1,
            ResultType: 'entity_object',
            BypassCache: true,
        }, user);
        if (!result.Success) throw new Error(`Could not load the telemetry config: ${result.ErrorMessage}`);
        if (result.Results.length > 0) return result.Results[0];
        const row = await md.GetEntityObject<MJTelemetryConfigEntity>(CONFIG_ENTITY, user);
        row.NewRecord();
        row.InstallID = randomUUID().toUpperCase();
        row.ConsentTier = 'Off';
        await SaveOrThrow(row, 'telemetry config');
        return row;
    }

    /**
     * Saves the tier on the config row and starts each section the tier newly includes at the consent time.
     * When the tier changes, sets each Pending queued package that the new tier does not cover to DeadLetter.
     */
    private async saveTier(config: MJTelemetryConfigEntity, tier: ConsentTier, changedBy: UserInfo, systemUser: UserInfo, md: IMetadataProvider): Promise<void> {
        const consentAt = new Date();
        const oldTier = config.ConsentTier;
        config.ConsentTier = tier;
        config.ConsentChangedAt = consentAt;
        config.ConsentChangedByUserID = changedBy.ID;
        await SaveOrThrow(config, 'telemetry consent');
        const starts = ConsentStartWatermarks(oldTier, tier, consentAt, ShareLayerPackager.Instance.GetPayloadProviders());
        await MoveWatermarksForward(starts, systemUser, md);
        if (oldTier !== tier) await this.deadLetterPendingAboveTier(tier, systemUser, md);
    }

    /** Sets each Pending queued package whose tier the given tier does not cover to DeadLetter. */
    private async deadLetterPendingAboveTier(tier: ConsentTier, systemUser: UserInfo, md: IMetadataProvider): Promise<void> {
        const rv = RunView.FromMetadataProvider(md);
        const result = await rv.RunView<MJTelemetryOutboundQueueEntity>({
            EntityName: QUEUE_ENTITY,
            ExtraFilter: `Status = 'Pending'`,
            ResultType: 'entity_object',
            BypassCache: true,
        }, systemUser);
        if (!result.Success) throw new Error(`Could not load the telemetry queue: ${result.ErrorMessage}`);
        for (const row of result.Results) {
            if (ConsentTierSatisfies(tier, row.ConsentTier)) continue;
            row.Status = 'DeadLetter';
            row.LastError = TIER_LOWERED_ERROR;
            await SaveOrThrow(row, 'telemetry queue item');
        }
    }

    /** Builds the public state. Environment values win for the tier and install ID. */
    private toState(row: MJTelemetryConfigEntity, envConsent: EnvironmentConsent | null): TelemetryConsentState {
        return {
            ConsentTier: envConsent?.ConsentTier ?? row.ConsentTier,
            InstallID: envConsent?.InstallID ?? row.InstallID,
            EndpointURL: EffectiveTelemetryEndpointURL(row.EndpointURL, process.env),
            BatchCadenceMinutes: row.BatchCadenceMinutes,
            ManagedByEnvironment: envConsent !== null,
            KeyRegistered: envConsent !== null || row.KeyRegisteredAt !== null,
            ConsentChangedAt: envConsent ? null : row.ConsentChangedAt
        };
    }

    /** Sets the send job status to match the tier. Skips when the job row does not exist. */
    private async setJobStatus(tier: ConsentTier, user: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const md = provider ?? Metadata.Provider;
        const job = await md.GetEntityObject<MJScheduledJobEntity>(SCHEDULED_JOB_ENTITY, user);
        const loaded = await job.Load(TELEMETRY_SHARE_JOB_ID);
        if (!loaded) {
            LogStatus(`Telemetry send job ${TELEMETRY_SHARE_JOB_ID} not found; its status was not changed.`);
            return;
        }
        const status: MJScheduledJobEntity['Status'] = JobStatusForTier(tier);
        if (job.Status === status) return;
        job.Status = status;
        await SaveOrThrow(job, 'telemetry send job status');
    }

    /** Reads the signing key credential, or stores a new one and saves its ID on the row. */
    private async readOrCreateKey(row: MJTelemetryConfigEntity, user: UserInfo, provider?: IMetadataProvider): Promise<string> {
        const engine = CredentialEngine.Instance;
        await engine.Config(false, user, provider);
        if (row.SigningKeyCredentialID) return this.readKey(row.SigningKeyCredentialID, user, provider);
        const keyHex = GenerateSigningKeyHex();
        const credential = await engine.StoreCredential(
            TELEMETRY_SIGNING_KEY_CREDENTIAL_TYPE,
            `Telemetry Signing Key ${row.InstallID}`,
            { keyHex },
            { description: 'HMAC key this install signs shared telemetry packages with.' },
            user
        );
        row.SigningKeyCredentialID = credential.ID;
        await SaveOrThrow(row, 'telemetry signing key reference');
        return keyHex;
    }

    /**
     * Reads the signing key from its credential. When the credential cache of this server does not
     * hold it (another server instance stored it), reloads the cache once first.
     */
    private async readKey(credentialID: string, user: UserInfo, provider?: IMetadataProvider): Promise<string> {
        const engine = CredentialEngine.Instance;
        if (!engine.GetCredentialById(credentialID)) await engine.Config(true, user, provider);
        const resolved = await engine.GetCredential<{ keyHex: string }>(TELEMETRY_SIGNING_KEY_CREDENTIAL_TYPE, {
            credentialId: credentialID,
            contextUser: user,
            subsystem: CREDENTIAL_SUBSYSTEM
        });
        return resolved.values.keyHex;
    }
}
