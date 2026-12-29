/**
 * @fileoverview Trusted server ingress scope and attestation helpers for inbound
 * `MJ: Communication Logs` (`Direction = 'Receiving'`) records.
 *
 * Ensures that inbound `Receiving` communication log rows can only be created or updated
 * by the verified server inbound ingress pipeline (`InboundCommsProcessor`), never forged
 * through generic client or agent entity saves, and allows downstream consumers such as
 * `Reply To Inbound Message` to verify that a target log row carries valid server-stamped
 * ingress provenance.
 *
 * @module @memberjunction/communication-engine
 */

import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ServerOperationScopeManager } from '@memberjunction/core';
import type { MJCommunicationLogEntity } from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type { InboundCommsChannel } from './InboundCommsTypes';

/** Server operation key registered on `ServerOperationScopeManager` during inbound log persistence. */
export const INBOUND_COMMS_INGRESS_OPERATION = 'Communication.InboundComms.RecordReceivingLog';

/** Canonical pipeline identifier stamped onto server-verified inbound communication logs. */
export const INBOUND_COMMS_INGRESS_PIPELINE = 'InboundCommsProcessor';

/**
 * Async-local scope authorizing server-managed inbound `MJ: Communication Logs` writes
 * strictly for the exact entity instance currently being persisted by `InboundCommsProcessor`.
 */
const TRUSTED_INBOUND_COMMS_INGRESS_STORAGE =
    new AsyncLocalStorage<MJCommunicationLogEntity>();

/** Server-stamped ingress attestation persisted in `MJ: Communication Logs.ComplianceDecision`. */
export interface InboundLogIngressAttestation {
    readonly IngressPipeline: typeof INBOUND_COMMS_INGRESS_PIPELINE;
    readonly VerifiedAtIngress: true;
    readonly Channel: InboundCommsChannel;
    readonly ProviderKey: string;
    readonly CommunicationProviderID: string;
    readonly ProviderMessageID: string;
    readonly FromNormalized: string;
    readonly ToNormalized: string;
    readonly SenderAuthVerified: boolean;
    readonly RecordedAtISO: string;
    /** Optional HMAC-SHA256 hex digest when `MJ_COMMS_HMAC_SECRET` is configured. */
    readonly AttestationMac?: string;
}

/** Input fields used to construct a server-stamped {@link InboundLogIngressAttestation}. */
export interface BuildInboundLogAttestationInput {
    readonly Channel: InboundCommsChannel;
    readonly ProviderKey: string;
    readonly CommunicationProviderID: string;
    readonly ProviderMessageID: string;
    readonly FromNormalized: string;
    readonly ToNormalized: string;
    readonly SenderAuthVerified: boolean;
    readonly RecordedAtISO: string;
}

/** Result returned by {@link VerifyInboundLogIngressAttestation}. */
export interface InboundLogAttestationVerificationResult {
    readonly Valid: boolean;
    readonly Attestation: InboundLogIngressAttestation | null;
    readonly Reason: string;
}

/**
 * Runs `fn` inside a trusted server inbound ingress scope bound strictly to `log`.
 * Client CRUD boundaries (`ResolverBase.CreateRecord` / `UpdateRecord`) mask outer scopes
 * via `ServerOperationScopeManager`, preventing any client mutation from inheriting ingress authority.
 */
export function RunWithTrustedInboundCommsIngress<T>(
    log: MJCommunicationLogEntity,
    fn: () => Promise<T>
): Promise<T> {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: INBOUND_COMMS_INGRESS_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Communication Logs'],
        },
        () => TRUSTED_INBOUND_COMMS_INGRESS_STORAGE.run(log, fn)
    );
}

/**
 * Returns `true` strictly when the current async execution is inside
 * {@link RunWithTrustedInboundCommsIngress} for the exact `log` instance and is NOT
 * inside a direct client CRUD boundary.
 */
export function IsTrustedInboundCommsIngressActive(log: MJCommunicationLogEntity): boolean {
    if (ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
        return false;
    }
    return TRUSTED_INBOUND_COMMS_INGRESS_STORAGE.getStore() === log;
}

/**
 * Resolves the optional HMAC secret used to cryptographically sign and verify inbound log
 * attestations. Prefers dedicated `MJ_COMMS_ATTESTATION_SECRET`, falling back to
 * `MJ_COMMS_HMAC_SECRET` / `MJ_INGRESS_HMAC_SECRET`.
 *
 * When none of these environment variables is set, ingress attestation is stored unsigned
 * (verified on pipeline identity and normalized addressing fields only, without an HMAC digest).
 * Deployments that require cryptographic tamper detection on `ComplianceDecision` across
 * database writers should configure `MJ_COMMS_ATTESTATION_SECRET` consistently across ingress
 * and reply workers.
 */
function resolveIngressAttestationSecret(): string | null {
    const secret =
        process.env.MJ_COMMS_ATTESTATION_SECRET?.trim() ||
        process.env.MJ_COMMS_HMAC_SECRET?.trim() ||
        process.env.MJ_INGRESS_HMAC_SECRET?.trim() ||
        '';
    return secret.length > 0 ? secret : null;
}

/** Computes a deterministic HMAC-SHA256 digest over canonical ingress attestation fields. */
export function ComputeInboundLogAttestationMac(
    secret: string,
    fields: {
        CommunicationProviderID: string;
        ProviderMessageID: string;
        Channel: string;
        FromNormalized: string;
        ToNormalized: string;
        SenderAuthVerified: boolean;
    }
): string {
    const canonical = JSON.stringify({
        pipeline: INBOUND_COMMS_INGRESS_PIPELINE,
        communicationProviderId: fields.CommunicationProviderID.trim().toLowerCase(),
        providerMessageId: fields.ProviderMessageID.trim(),
        channel: fields.Channel,
        fromNormalized: fields.FromNormalized.trim().toLowerCase(),
        toNormalized: fields.ToNormalized.trim().toLowerCase(),
        senderAuthVerified: fields.SenderAuthVerified === true,
    });
    return crypto.createHmac('sha256', secret).update(canonical).digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

/** Builds the server-stamped ingress attestation JSON object stored in `ComplianceDecision`. */
export function BuildInboundLogIngressAttestation(
    input: BuildInboundLogAttestationInput
): InboundLogIngressAttestation {
    const secret = resolveIngressAttestationSecret();
    const mac = secret
        ? ComputeInboundLogAttestationMac(secret, {
              CommunicationProviderID: input.CommunicationProviderID,
              ProviderMessageID: input.ProviderMessageID,
              Channel: input.Channel,
              FromNormalized: input.FromNormalized,
              ToNormalized: input.ToNormalized,
              SenderAuthVerified: input.SenderAuthVerified,
          })
        : undefined;

    return {
        IngressPipeline: INBOUND_COMMS_INGRESS_PIPELINE,
        VerifiedAtIngress: true,
        Channel: input.Channel,
        ProviderKey: input.ProviderKey,
        CommunicationProviderID: input.CommunicationProviderID,
        ProviderMessageID: input.ProviderMessageID,
        FromNormalized: input.FromNormalized,
        ToNormalized: input.ToNormalized,
        SenderAuthVerified: input.SenderAuthVerified === true,
        RecordedAtISO: input.RecordedAtISO,
        ...(mac ? { AttestationMac: mac } : {}),
    };
}

/**
 * Returns `true` if a `ComplianceDecision` JSON string contains reserved ingress-attestation keys.
 * Used by `MJCommunicationLogEntityServer` to block non-ingress callers from smuggling attestation fields.
 */
export function ContainsReservedIngressAttestation(complianceDecisionJson: string | null | undefined): boolean {
    if (!complianceDecisionJson || !complianceDecisionJson.trim()) {
        return false;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(complianceDecisionJson);
    if (!parsed || typeof parsed !== 'object') {
        return false;
    }
    return (
        'VerifiedAtIngress' in parsed ||
        'IngressPipeline' in parsed ||
        'AttestationMac' in parsed
    );
}

/**
 * Verifies that a loaded `MJ: Communication Logs` row is a genuine server-ingressed
 * `Direction = 'Receiving'` row whose addressing and provider metadata match its
 * server-stamped ingress attestation.
 */
export function VerifyInboundLogIngressAttestation(
    log: Pick<
        MJCommunicationLogEntity,
        'Direction' | 'CommunicationProviderID' | 'ProviderMessageID' | 'ComplianceDecision'
    >,
    expectedFromNormalized: string,
    expectedToNormalized: string
): InboundLogAttestationVerificationResult {
    if (log.Direction !== 'Receiving') {
        return { Valid: false, Attestation: null, Reason: 'Log Direction is not Receiving.' };
    }
    const providerMessageId = log.ProviderMessageID?.trim() ?? '';
    if (!providerMessageId) {
        return {
            Valid: false,
            Attestation: null,
            Reason: 'Inbound communication log is missing ProviderMessageID.',
        };
    }
    const parsed = log.ComplianceDecision
        ? SafeJSONParse<Partial<InboundLogIngressAttestation>>(log.ComplianceDecision)
        : null;
    if (
        !parsed ||
        parsed.VerifiedAtIngress !== true ||
        parsed.IngressPipeline !== INBOUND_COMMS_INGRESS_PIPELINE
    ) {
        return {
            Valid: false,
            Attestation: null,
            Reason: 'Inbound communication log lacks verified server ingress attestation.',
        };
    }
    if (
        typeof parsed.CommunicationProviderID !== 'string' ||
        !UUIDsEqual(parsed.CommunicationProviderID, log.CommunicationProviderID)
    ) {
        return {
            Valid: false,
            Attestation: null,
            Reason: 'Inbound log CommunicationProviderID does not match ingress attestation.',
        };
    }
    if (typeof parsed.ProviderMessageID !== 'string' || parsed.ProviderMessageID.trim() !== providerMessageId) {
        return {
            Valid: false,
            Attestation: null,
            Reason: 'Inbound log ProviderMessageID does not match ingress attestation.',
        };
    }
    const attFrom = typeof parsed.FromNormalized === 'string' ? parsed.FromNormalized.trim().toLowerCase() : '';
    const attTo = typeof parsed.ToNormalized === 'string' ? parsed.ToNormalized.trim().toLowerCase() : '';
    if (
        !attFrom ||
        !attTo ||
        attFrom !== expectedFromNormalized.trim().toLowerCase() ||
        attTo !== expectedToNormalized.trim().toLowerCase()
    ) {
        return {
            Valid: false,
            Attestation: null,
            Reason: 'Inbound log From/To metadata does not match server ingress attestation.',
        };
    }

    const secret = resolveIngressAttestationSecret();
    if (secret || parsed.AttestationMac) {
        if (!secret || typeof parsed.AttestationMac !== 'string' || !parsed.AttestationMac.trim()) {
            return {
                Valid: false,
                Attestation: null,
                Reason: 'Inbound log ingress attestation MAC is missing or cannot be verified.',
            };
        }
        const expectedMac = ComputeInboundLogAttestationMac(secret, {
            CommunicationProviderID: parsed.CommunicationProviderID,
            ProviderMessageID: parsed.ProviderMessageID,
            Channel: String(parsed.Channel ?? ''),
            FromNormalized: parsed.FromNormalized,
            ToNormalized: parsed.ToNormalized,
            SenderAuthVerified: parsed.SenderAuthVerified === true,
        });
        if (!timingSafeHexEqual(parsed.AttestationMac.trim(), expectedMac)) {
            return {
                Valid: false,
                Attestation: null,
                Reason: 'Inbound log ingress attestation MAC mismatch.',
            };
        }
    }

    return {
        Valid: true,
        Attestation: parsed as InboundLogIngressAttestation,
        Reason: 'Inbound communication log ingress attestation verified.',
    };
}
