import { describe, expect, it } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import {
  BaseCommunicationConsentBridge,
  type ConsentBridgeEvaluationContext,
  type ConsentChangedNotification,
  type ExternalConsentEvaluationResult,
} from '../BaseCommunicationConsentBridge';

const TEST_ENTITY_ID = '91111111-1111-4111-8111-111111111111';

@RegisterClass(BaseCommunicationConsentBridge, 'TestMockConsentBridge')
class TestMockConsentBridge extends BaseCommunicationConsentBridge {
  public readonly BridgeKey = 'TestMockConsentBridge';

  public AppliesToEntity(entityID: string): boolean {
    return entityID.toLowerCase() === TEST_ENTITY_ID.toLowerCase();
  }

  public async EvaluateExternalConsent(
    context: ConsentBridgeEvaluationContext,
  ): Promise<ExternalConsentEvaluationResult> {
    if (!this.AppliesToEntity(context.Principal.EntityID)) {
      return { HasExternalRecord: false };
    }
    return {
      HasExternalRecord: true,
      State: 'Opted Out',
      ConsentAt: new Date('2026-10-01T12:00:00Z'),
      Reason: 'ExternalOptOut',
      Detail: 'Opted out externally',
    };
  }

  public async OnConsentChanged(_notification: ConsentChangedNotification): Promise<void> {
    // no-op in base-types unit test
  }
}

describe('BaseCommunicationConsentBridge', () => {
  it('discovers registered bridges via MJGlobal ClassFactory without coupling to concrete implementations', async () => {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCommunicationConsentBridge);
    const created = registrations
      .map((reg) => MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationConsentBridge>(BaseCommunicationConsentBridge, reg.Key))
      .filter((inst): inst is BaseCommunicationConsentBridge => inst != null);

    const mockBridge = created.find((b) => b.BridgeKey === 'TestMockConsentBridge');
    expect(mockBridge).toBeDefined();
    expect(mockBridge).toBeInstanceOf(TestMockConsentBridge);
    expect(mockBridge!.AppliesToEntity(TEST_ENTITY_ID)).toBe(true);
    expect(mockBridge!.AppliesToEntity('00000000-0000-0000-0000-000000000000')).toBe(false);

    const evaluation = await mockBridge!.EvaluateExternalConsent({
      Principal: { EntityID: TEST_ENTITY_ID, RecordID: 'rec-1' },
      MessageClass: 'Marketing',
      ContextUser: {} as UserInfo,
    });
    expect(evaluation).toMatchObject({
      HasExternalRecord: true,
      State: 'Opted Out',
      Reason: 'ExternalOptOut',
    });
  });
});
