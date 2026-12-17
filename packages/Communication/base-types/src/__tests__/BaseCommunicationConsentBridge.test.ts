import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import type { UserInfo } from '@memberjunction/core';
import {
  BaseCommunicationConsentBridge,
  type ConsentChangeEvent,
  type ExternalConsentDecision,
  type ExternalConsentEvalContext,
} from '../BaseCommunicationConsentBridge';

@RegisterClass(BaseCommunicationConsentBridge, 'test-generic-consent-bridge')
class TestGenericConsentBridge extends BaseCommunicationConsentBridge {
  public readonly ReceivedEvents: ConsentChangeEvent[] = [];

  public get BridgeKey(): string {
    return 'test-generic-consent-bridge';
  }

  public AppliesToEntity(entityID: string, entityName?: string): boolean {
    return entityID.toLowerCase() === '11111111-1111-4111-8111-111111111111' || entityName === 'Test Contacts';
  }

  public async EvaluateExternalConsent(
    ctx: ExternalConsentEvalContext,
    _contextUser: UserInfo,
  ): Promise<ExternalConsentDecision> {
    if (ctx.Principal.RecordID === 'opted-out-1') {
      return {
        State: 'Opted Out',
        ConsentAt: ctx.Now,
        Reason: 'External do-not-contact flag',
        Source: 'ExternalSystem',
      };
    }
    return { State: 'Unknown' };
  }

  public async OnConsentChanged(event: ConsentChangeEvent, _contextUser: UserInfo): Promise<void> {
    this.ReceivedEvents.push(event);
  }
}

describe('BaseCommunicationConsentBridge', () => {
  it('registers via ClassFactory and evaluates/receives consent events generically', async () => {
    const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCommunicationConsentBridge);
    expect(regs.some((r) => r.Key === 'test-generic-consent-bridge')).toBe(true);

    const bridge = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationConsentBridge>(
      BaseCommunicationConsentBridge,
      'test-generic-consent-bridge',
    );
    expect(bridge).toBeInstanceOf(TestGenericConsentBridge);
    expect(bridge!.BridgeKey).toBe('test-generic-consent-bridge');
    expect(bridge!.AppliesToEntity('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(bridge!.AppliesToEntity('99999999-9999-4999-8999-999999999999', 'Other')).toBe(false);

    const now = new Date('2026-12-01T00:00:00Z');
    const mockUser = { ID: 'u-1', Name: 'Tester', Email: 't@example.test', UserRoles: [] } as UserInfo;

    const decision = await bridge!.EvaluateExternalConsent(
      {
        Principal: { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'opted-out-1' },
        EntityName: 'Test Contacts',
        MessageClass: 'Marketing',
        Now: now,
      },
      mockUser,
    );
    expect(decision.State).toBe('Opted Out');
    expect(decision.Reason).toBe('External do-not-contact flag');

    await bridge!.OnConsentChanged(
      {
        Principal: { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'rec-2' },
        State: 'Opted In',
        ConsentAt: now,
        Source: 'Signup Form',
        OriginBridgeKey: 'other-bridge',
      },
      mockUser,
    );
    expect((bridge as TestGenericConsentBridge).ReceivedEvents).toHaveLength(1);
    expect((bridge as TestGenericConsentBridge).ReceivedEvents[0].OriginBridgeKey).toBe('other-bridge');
  });

  it('contains zero forbidden any or unknown type keywords in BaseCommunicationConsentBridge.ts', () => {
    const filePath = resolve(__dirname, '../BaseCommunicationConsentBridge.ts');
    const sourceText = readFileSync(filePath, 'utf8');
    const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
    const violations: string[] = [];

    const visit = (node: ts.Node): void => {
      if (node.kind === ts.SyntaxKind.AnyKeyword || node.kind === ts.SyntaxKind.UnknownKeyword) {
        const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        const kind = node.kind === ts.SyntaxKind.AnyKeyword ? 'any' : 'unknown';
        violations.push(`BaseCommunicationConsentBridge.ts:${pos.line + 1}: forbidden '${kind}' type`);
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
    expect(violations).toEqual([]);
  });
});
