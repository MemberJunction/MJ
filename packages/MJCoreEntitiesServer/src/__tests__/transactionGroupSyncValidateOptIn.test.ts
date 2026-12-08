/**
 * Transaction groups: server entities whose synchronous Validate() carries security rules opt in to
 * being re-validated after transaction variables are applied.
 */
import { describe, it, expect } from 'vitest';
import { MJUserRoleEntityServer } from '../custom/MJUserRoleEntityServer.server';
import { MJDataContextItemEntityServer } from '../custom/MJDataContextItemEntityServer.server';
import { MJUserViewEntityServer } from '../custom/MJUserViewEntityServer.server';
import { MJUserRoutineEntityServer } from '../custom/MJUserRoutineEntityServer.server';
import { MJEntityFieldPermissionEntityServer } from '../custom/MJEntityFieldPermissionEntityServer.server';
import { MJAIAgentUserPolicyEntityServer } from '../custom/MJAIAgentUserPolicyEntityServer.server';
import { MJFileEntityServer } from '../custom/MJFileEntityServer.server';
import { MJAIAgentSessionEntityServer } from '../custom/MJAIAgentSessionEntityServer.server';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';
import { MJEntityFormContributionEntityServer } from '../custom/MJEntityFormContributionEntityServer.server';
import { MJEntityFormOverrideEntityServer } from '../custom/MJEntityFormOverrideEntityServer.server';
import { MJProjectEntityServer } from '../custom/MJProjectEntityServer.server';
import { MJTaskEntityServer } from '../custom/MJTaskEntityServer.server';
import { MJMetadataOverrideEntityServer } from '../custom/MJMetadataOverrideEntityServer.server';

const OPTED_IN: Array<[string, { prototype: object }]> = [
    ['MJUserRoleEntityServer', MJUserRoleEntityServer],
    ['MJDataContextItemEntityServer', MJDataContextItemEntityServer],
    ['MJUserViewEntityServer', MJUserViewEntityServer],
    ['MJUserRoutineEntityServer', MJUserRoutineEntityServer],
    ['MJEntityFieldPermissionEntityServer', MJEntityFieldPermissionEntityServer],
    ['MJAIAgentUserPolicyEntityServer', MJAIAgentUserPolicyEntityServer],
    ['MJFileEntityServer', MJFileEntityServer],
    ['MJAIAgentSessionEntityServer', MJAIAgentSessionEntityServer],
    ['MJConversationEntityServer', MJConversationEntityServer],
    ['MJEntityFormContributionEntityServer', MJEntityFormContributionEntityServer],
    ['MJEntityFormOverrideEntityServer', MJEntityFormOverrideEntityServer],
    ['MJProjectEntityServer', MJProjectEntityServer],
    ['MJTaskEntityServer', MJTaskEntityServer],
    ['MJMetadataOverrideEntityServer', MJMetadataOverrideEntityServer],
];

describe('EnforceSyncValidateOnTransactionVariable opt-ins', () => {
    it.each(OPTED_IN)('%s opts in', (_name, cls) => {
        const getter = Object.getOwnPropertyDescriptor(cls.prototype, 'EnforceSyncValidateOnTransactionVariable')?.get;
        expect(getter?.call({})).toBe(true);
    });
});
