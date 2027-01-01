import { CompositeKey, type RemoteOpResult } from '@memberjunction/core';
import { SharedService } from '@memberjunction/ng-shared';
import { themeQuartz } from 'ag-grid-community';
import type {
  MJCommunicationBaseMessageTypeEntity,
  MJCommunicationComplianceRegimeEntity,
  MJCommunicationComplianceRegimeJurisdictionEntity,
  MJCommunicationComplianceRegimeRuleEntity,
  MJCommunicationComplianceRuleTypeEntity,
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationPreferenceEntity,
  MJCommunicationPrincipalEntity,
  MJCommunicationSenderEntity,
  MJCommunicationSenderPermissionEntity,
  MJCommunicationSendingDomainEntity,
  MJCommunicationSuppressionEntity,
  MJCommunicationSuppressionPolicyEntity,
  MJEntityCommunicationMessageTypeEntity,
  MJJurisdictionEntity,
  MJJurisdictionMemberEntity,
} from '@memberjunction/core-entities';

export type CommsAdminTabId =
  | 'simulator'
  | 'senders'
  | 'regimes'
  | 'endpoints'
  | 'principal-preferences'
  | 'policies'
  | 'domains'
  | 'notification-channels'
  | 'notification-preview';

export interface CommsAdminTabDef {
  Key: CommsAdminTabId;
  Label: string;
  Icon: string;
}

export const COMMS_ADMIN_TABS: readonly CommsAdminTabDef[] = [
  { Key: 'simulator', Label: 'Gate Simulator', Icon: 'fa-solid fa-vial-circle-check' },
  { Key: 'senders', Label: 'Senders & Permissions', Icon: 'fa-solid fa-sitemap' },
  { Key: 'regimes', Label: 'Regimes & Jurisdictions', Icon: 'fa-solid fa-scale-balanced' },
  { Key: 'endpoints', Label: 'Endpoints & Suppressions', Icon: 'fa-solid fa-ban' },
  { Key: 'principal-preferences', Label: 'Principal Preferences', Icon: 'fa-solid fa-user-check' },
  { Key: 'policies', Label: 'Policies & Principals', Icon: 'fa-solid fa-shield-halved' },
  { Key: 'domains', Label: 'Sending Domains & DNS', Icon: 'fa-solid fa-globe' },
  { Key: 'notification-channels', Label: 'Notification Channels', Icon: 'fa-solid fa-bell' },
  { Key: 'notification-preview', Label: 'Branded Email Preview', Icon: 'fa-solid fa-envelope-open-text' },
] as const;

export interface CommsCredentialSummary {
  ID: string;
  Name: string;
  IsActive: boolean;
  CredentialType: string | null;
}

export interface SenderTreeNode {
  Sender: MJCommunicationSenderEntity;
  Depth: number;
  Children: SenderTreeNode[];
}

export interface JurisdictionTreeNode {
  Jurisdiction: MJJurisdictionEntity;
  Depth: number;
  Children: JurisdictionTreeNode[];
}

export interface CommsAdminLoadedMetadata {
  Senders: MJCommunicationSenderEntity[];
  SenderPermissions: MJCommunicationSenderPermissionEntity[];
  Preferences: MJCommunicationPreferenceEntity[];
  Principals: MJCommunicationPrincipalEntity[];
  BaseMessageTypes: MJCommunicationBaseMessageTypeEntity[];
  Regimes: MJCommunicationComplianceRegimeEntity[];
  RegimeJurisdictions: MJCommunicationComplianceRegimeJurisdictionEntity[];
  RegimeRules: MJCommunicationComplianceRegimeRuleEntity[];
  RuleTypes: MJCommunicationComplianceRuleTypeEntity[];
  Jurisdictions: MJJurisdictionEntity[];
  JurisdictionMembers: MJJurisdictionMemberEntity[];
  SuppressionPolicies: MJCommunicationSuppressionPolicyEntity[];
  SendingDomains: MJCommunicationSendingDomainEntity[];
  EntityCommMessageTypes: MJEntityCommunicationMessageTypeEntity[];
  Credentials: CommsCredentialSummary[];
}

export type {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationSuppressionEntity,
};

export function CommsGridTheme() {
  return themeQuartz.withParams({
    fontFamily: 'inherit',
    fontSize: 13,
    headerFontSize: 12,
    rowHeight: 40,
    headerHeight: 38,
  });
}

export function OpenCommsEntityRecord(entityName: string, id: string): void {
  SharedService.Instance.OpenEntityRecord(entityName, CompositeKey.FromID(id)); // first-pk-ok: all MJ: Communication* entities use single-column ID primary keys
}

export function OpenNewCommsEntityRecord(entityName: string): void {
  SharedService.Instance.OpenEntityRecord(entityName, new CompositeKey());
}

/**
 * Returns the typed output of a generated Communications operation's `Execute()` result, throwing
 * when the call itself failed (no provider, not authorized, server error). `Execute` reports those
 * on the result instead of throwing, so each caller funnels them into its own catch block here.
 * An output whose own `Success` is false is returned as is: the caller decides how to show it.
 */
export function RequireCommsOpOutput<TOutput>(result: RemoteOpResult<TOutput>, fallbackMessage: string): TOutput {
  if (!result.Success || result.Output === undefined) {
    throw new Error(result.ErrorMessage || fallbackMessage);
  }
  return result.Output;
}
