import { describe, expect, it } from 'vitest';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import {
  InboxClientOpenDriverRegistry,
  ResolveInboxClientOpenTarget,
  type InboxClientOpenContext,
  type InboxClientOpenTarget,
} from '@memberjunction/inbox-core';
import {
  EnsureMJInboxClientOpenClassFactoryBridge,
  LoadInboxClientOpenDrivers,
  MJBaseInboxClientOpenDriver,
} from '../lib/inbox-client-open-registry';

@RegisterClass(MJBaseInboxClientOpenDriver, 'TestCustomAcmeClientOpenDriver')
class TestCustomAcmeClientOpenDriver extends MJBaseInboxClientOpenDriver {
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget {
    return {
      NativeUrl: `slack://channel?team=T_ACME&id=${encodeURIComponent(context.ChannelID ?? 'C0')}`,
      WebUrl: `https://app.slack.com/client/T_ACME/${encodeURIComponent(context.ChannelID ?? 'C0')}`,
      Label: 'Acme Slack',
      PreferNative: true,
    };
  }
}

void TestCustomAcmeClientOpenDriver;

describe('L3A ClassFactory bridge for MJBaseInboxClientOpenDriver', () => {
  it('registers all 5 built-in drivers with MJGlobal.Instance.ClassFactory', () => {
    LoadInboxClientOpenDrivers();
    for (const key of [
      'TeamsInboxClientOpenDriver',
      'SlackInboxClientOpenDriver',
      'OutlookInboxClientOpenDriver',
      'GmailInboxClientOpenDriver',
      'GoogleChatInboxClientOpenDriver',
    ]) {
      const reg = MJGlobal.Instance.ClassFactory.GetRegistration(MJBaseInboxClientOpenDriver, key);
      expect(reg?.SubClass, `Expected ClassFactory registration for ${key}`).toBeTruthy();
    }
  });

  it('resolves custom @RegisterClass(BaseInboxClientOpenDriver, key) plugins via EnsureMJInboxClientOpenClassFactoryBridge', () => {
    const registry = new InboxClientOpenDriverRegistry();
    EnsureMJInboxClientOpenClassFactoryBridge(registry);

    const target = ResolveInboxClientOpenTarget(
      {
        Configuration: {
          ClientOpenDriverClassKey: 'TestCustomAcmeClientOpenDriver',
        },
        ChannelID: 'C_ENG_99',
      },
      registry,
    );

    expect(target).toEqual({
      NativeUrl: 'slack://channel?team=T_ACME&id=C_ENG_99',
      WebUrl: 'https://app.slack.com/client/T_ACME/C_ENG_99',
      Label: 'Acme Slack',
      PreferNative: true,
    });
  });
});
