/**
 * @fileoverview Pluggable per-channel inbound sender identity resolvers (`IInboundSenderResolver`)
 * for `AgentWakeTriggerService.RouteInboundCommsMessageWake` (§6.3).
 *
 * Security invariant:
 * - SMS senders are trusted ONLY when their normalized E.164 phone number matches an
 *   `MJ: Communication Endpoints` row linked to an `MJ: Communication Endpoint Principals` row
 *   with `IsVerified = true` pointing to an active `MJ: Users` record.
 * - Unverified SMS numbers (or unknown external emails) NEVER resolve as trusted owners; they
 *   return `{ Verified: false, User: null }` so the router never treats them as owner instructions.
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import { COMMUNICATION_BASE_MESSAGE_TYPE_IDS } from '@memberjunction/ai-core-plus';
import { BaseSingleton, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';

export type InboundSenderChannel = 'Email' | 'SMS' | 'Messaging' | 'Phone' | 'Calendar';

export interface InboundSenderResolutionInput {
    readonly Channel: InboundSenderChannel;
    readonly BaseMessageTypeID: string;
    readonly FromAddress: string;
    readonly SystemContextUser: UserInfo;
    readonly MetadataProvider: IMetadataProvider;
    /** Optional pre-loaded users (used in unit tests). */
    readonly Users?: readonly UserInfo[];
    /**
     * When true (required for all public webhook ingress routes such as `/comms/inbound`),
     * Email senders are granted `Verified: true` ONLY when `SenderAuthVerified === true`
     * (provider-supplied passing SPF/DKIM/DMARC aligned with the From domain).
     */
    readonly RequireSenderAuth?: boolean;
    /** Provider-supplied SPF/DKIM/DMARC authentication verification result for Email. */
    readonly SenderAuthVerified?: boolean;
}

export interface ResolvedInboundSender {
    readonly Verified: boolean;
    readonly User: UserInfo | null;
    readonly EndpointID?: string | null;
    readonly VerificationMethod?: string | null;
    readonly Reason: string;
}

/**
 * Pluggable per-channel contract for resolving an inbound message sender to a verified MJ user.
 */
export interface IInboundSenderResolver {
    readonly Channel: InboundSenderChannel;
    ResolveSender(input: InboundSenderResolutionInput): Promise<ResolvedInboundSender>;
}

function normalizeEmailAddress(raw: string): string {
    const trimmed = raw.trim();
    const angleMatch = trimmed.match(/<([^<>]+)>/);
    return (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
}

function normalizePhoneE164(raw: string): string {
    const trimmed = raw.trim();
    const digits = trimmed.replace(/\D/g, '');
    if (!digits) {
        return '';
    }
    if (trimmed.startsWith('+')) {
        return `+${digits}`;
    }
    if (digits.length === 10) {
        return `+1${digits}`;
    }
    return `+${digits}`;
}

function sha256Hex(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function findActiveUserById(
    userId: string,
    injectedUsers: readonly UserInfo[] | undefined
): UserInfo | null {
    const pool = injectedUsers ?? UserCache.Instance?.Users ?? [];
    const found = pool.find((u) => UUIDsEqual(u.ID, userId) && u.IsActive !== false);
    return found ?? null;
}

async function resolveVerifiedPrincipalUserForEndpoint(
    md: IMetadataProvider,
    baseMessageTypeId: string,
    normalizedAddress: string,
    systemContextUser: UserInfo,
    injectedUsers?: readonly UserInfo[]
): Promise<ResolvedInboundSender> {
    const valueHash = sha256Hex(normalizedAddress);
    const rv = RunView.FromMetadataProvider(md);

    const epRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Communication Endpoints',
            ExtraFilter:
                `BaseMessageTypeID='${EscapeSQLString(baseMessageTypeId)}'` +
                ` AND ValueHash='${EscapeSQLString(valueHash)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        systemContextUser
    );
    if (!epRes.Success || !Array.isArray(epRes.Results) || epRes.Results.length === 0) {
        return {
            Verified: false,
            User: null,
            EndpointID: null,
            Reason: `No communication endpoint found for address "${normalizedAddress}".`,
        };
    }

    const endpointId = epRes.Results[0].ID;
    const usersEntity =
        (typeof md.EntityByName === 'function' ? md.EntityByName('MJ: Users') : undefined) ??
        md.Entities?.find((e) => e.Name.toLowerCase() === 'mj: users') ??
        null;

    // Fail closed if MJ: Users entity metadata cannot be resolved (never query cross-entity principals).
    if (!usersEntity?.ID) {
        return {
            Verified: false,
            User: null,
            EndpointID: endpointId,
            Reason: 'Unable to resolve MJ: Users entity metadata; failing closed on principal verification.',
        };
    }

    // Fetch up to 2 verified principals so ambiguous multi-user claims on one endpoint fail closed.
    const AMBIGUOUS_PRINCIPAL_LIMIT = 2;
    const princRes = await rv.RunView<{
        ID: string;
        EntityID: string;
        RecordID: string;
        IsVerified: boolean;
        VerificationMethod: string | null;
    }>(
        {
            EntityName: 'MJ: Communication Endpoint Principals',
            ExtraFilter:
                `CommunicationEndpointID='${EscapeSQLString(endpointId)}'` +
                ` AND EntityID='${EscapeSQLString(usersEntity.ID)}' AND IsVerified=1`,
            Fields: ['ID', 'EntityID', 'RecordID', 'IsVerified', 'VerificationMethod'],
            OrderBy: 'VerifiedAt DESC, ID ASC',
            MaxRows: AMBIGUOUS_PRINCIPAL_LIMIT,
            ResultType: 'simple',
        },
        systemContextUser
    );

    if (!princRes.Success || !Array.isArray(princRes.Results) || princRes.Results.length === 0) {
        return {
            Verified: false,
            User: null,
            EndpointID: endpointId,
            Reason: `Communication endpoint "${normalizedAddress}" has no verified MJ: Users principal (IsVerified = true required).`,
        };
    }

    const distinctUserIds = new Set(
        princRes.Results.filter((r) => r.IsVerified === true).map((r) => {
            const raw = r.RecordID?.trim() ?? '';
            return (raw.startsWith('ID|') ? raw.slice(3) : raw).toLowerCase();
        })
    );
    if (distinctUserIds.size !== 1) {
        return {
            Verified: false,
            User: null,
            EndpointID: endpointId,
            Reason: `Communication endpoint "${normalizedAddress}" has ambiguous or unverified principal mappings (${distinctUserIds.size} distinct users).`,
        };
    }

    const principal = princRes.Results[0];
    if (principal.IsVerified !== true) {
        return {
            Verified: false,
            User: null,
            EndpointID: endpointId,
            Reason: `Communication endpoint "${normalizedAddress}" principal is not verified.`,
        };
    }

    const rawRecordId = principal.RecordID?.trim() ?? '';
    const userId = rawRecordId.startsWith('ID|') ? rawRecordId.slice(3) : rawRecordId;
    const activeUser = findActiveUserById(userId, injectedUsers);
    if (!activeUser) {
        return {
            Verified: false,
            User: null,
            EndpointID: endpointId,
            Reason: `Verified principal user '${userId}' was not found or is inactive.`,
        };
    }

    return {
        Verified: true,
        User: activeUser,
        EndpointID: endpointId,
        VerificationMethod: principal.VerificationMethod ?? 'SMS Code',
        Reason: `Verified sender endpoint matched active MJ user ${activeUser.Email}.`,
    };
}

/**
 * Built-in Email sender resolver: matches active internal MJ user by `User.Email`, or falls back
 * to a verified `MJ: Communication Endpoint Principals` (`IsVerified = true`) row for secondary addresses.
 */
export class EmailInboundSenderResolver implements IInboundSenderResolver {
    public readonly Channel: InboundSenderChannel = 'Email';

    public async ResolveSender(input: InboundSenderResolutionInput): Promise<ResolvedInboundSender> {
        const normalizedEmail = normalizeEmailAddress(input.FromAddress);
        if (!normalizedEmail) {
            return { Verified: false, User: null, Reason: 'Missing sender email address.' };
        }

        // Fail-closed by default: require provider SPF/DKIM/DMARC sender authentication
        // unless the caller explicitly opts out via RequireSenderAuth: false.
        if (input.RequireSenderAuth !== false && input.SenderAuthVerified !== true) {
            return {
                Verified: false,
                User: null,
                Reason: `Inbound email from "${input.FromAddress}" failed or lacked provider SPF/DKIM/DMARC sender authentication.`,
            };
        }

        if (input.Users) {
            const matched = input.Users.find(
                (u) => u.IsActive !== false && (u.Email ?? '').trim().toLowerCase() === normalizedEmail
            );
            if (matched) {
                return {
                    Verified: true,
                    User: matched,
                    VerificationMethod: 'SSO',
                    Reason: `Matched active internal MJ user ${matched.Email}.`,
                };
            }
        } else {
            const cachedUser =
                typeof UserCache.Instance?.FindUser === 'function'
                    ? await UserCache.Instance.FindUser({ Email: normalizedEmail })
                    : (UserCache.Instance?.Users ?? []).find(
                          (u) => (u.Email ?? '').trim().toLowerCase() === normalizedEmail
                      );
            if (cachedUser && cachedUser.IsActive !== false) {
                return {
                    Verified: true,
                    User: cachedUser,
                    VerificationMethod: 'SSO',
                    Reason: `Matched active internal MJ user ${cachedUser.Email}.`,
                };
            }
        }

        // Fall back to verified secondary Email endpoint principal if DB RunView is available.
        if (input.MetadataProvider && input.MetadataProvider.ProviderType === 'Database') {
            return resolveVerifiedPrincipalUserForEndpoint(
                input.MetadataProvider,
                input.BaseMessageTypeID || COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                normalizedEmail,
                input.SystemContextUser,
                input.Users
            );
        }

        return {
            Verified: false,
            User: null,
            Reason: `Sender "${input.FromAddress}" does not match an active internal MJ user.`,
        };
    }
}

/**
 * Built-in SMS sender resolver: resolves E.164 phone numbers strictly via verified
 * `MJ: Communication Endpoints` + `MJ: Communication Endpoint Principals` (`IsVerified = true`).
 * Unverified numbers NEVER resolve as trusted owners.
 */
export class SmsInboundSenderResolver implements IInboundSenderResolver {
    public readonly Channel: InboundSenderChannel = 'SMS';

    public async ResolveSender(input: InboundSenderResolutionInput): Promise<ResolvedInboundSender> {
        const normalizedPhone = normalizePhoneE164(input.FromAddress);
        if (!normalizedPhone) {
            return { Verified: false, User: null, Reason: 'Missing or invalid sender phone number.' };
        }
        return resolveVerifiedPrincipalUserForEndpoint(
            input.MetadataProvider,
            input.BaseMessageTypeID || COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS,
            normalizedPhone,
            input.SystemContextUser,
            input.Users
        );
    }
}

/**
 * Singleton registry of per-channel {@link IInboundSenderResolver} implementations.
 * New MJ Comms channels can register their own resolver via {@link RegisterResolver}.
 */
export class InboundSenderResolverRegistry extends BaseSingleton<InboundSenderResolverRegistry> {
    private readonly _resolvers = new Map<InboundSenderChannel, IInboundSenderResolver>();

    public constructor() {
        super();
        this._resolvers.set('Email', new EmailInboundSenderResolver());
        this._resolvers.set('SMS', new SmsInboundSenderResolver());
    }

    public static get Instance(): InboundSenderResolverRegistry {
        return InboundSenderResolverRegistry.getInstance<InboundSenderResolverRegistry>();
    }

    public RegisterResolver(resolver: IInboundSenderResolver): void {
        this._resolvers.set(resolver.Channel, resolver);
    }

    public GetResolver(channel: InboundSenderChannel): IInboundSenderResolver | null {
        return this._resolvers.get(channel) ?? null;
    }
}
