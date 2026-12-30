import {
  BaseEntity,
  CompositeKey,
  type EntityDeleteOptions,
  type EntitySaveOptions,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJInboxAccountEntity } from '@memberjunction/core-entities';
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';
import { EnforceInboxZeroBypassDirectLoad } from '@memberjunction/core-entities-server';

/**
 * Server-side `MJ: Inbox Accounts` entity subclass enforcing the unbypassable Entity-Layer
 * Agent Inbox Binding Guard across direct `Load`, `InnerLoad`, `Save`, and `Delete` calls
 * whenever an AI agent is executing inside `AgentExecutionContext`.
 */
@RegisterClass(BaseEntity, 'MJ: Inbox Accounts')
export class MJInboxAccountEntityServer extends MJInboxAccountEntity {
  public override async Load(
    ID: string,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Inbox Accounts' has single primary key ID
    return this.InnerLoad(key, EntityRelationshipsToLoad);
  }

  public override async InnerLoad(
    compositeKey: CompositeKey,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    return EnforceAgentInboxDirectLoad(this, 'MJ: Inbox Accounts', () =>
      EnforceInboxZeroBypassDirectLoad(this, 'MJ: Inbox Accounts', () =>
        super.InnerLoad(compositeKey, EntityRelationshipsToLoad),
      ),
    );
  }

  public override async Save(options?: EntitySaveOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Accounts');
    return super.Save(options);
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Accounts');
    return super.Delete(options);
  }
}
