import {
  BaseEntity,
  CompositeKey,
  type EntityDeleteOptions,
  type EntitySaveOptions,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJInboxRuleEntity } from '@memberjunction/core-entities';
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';

/**
 * Server-side `MJ: Inbox Rules` entity subclass enforcing the unbypassable Entity-Layer
 * Agent Inbox Binding Guard across direct `Load`, `InnerLoad`, `Save`, and `Delete` calls
 * whenever an AI agent is executing inside `AgentExecutionContext`.
 */
@RegisterClass(BaseEntity, 'MJ: Inbox Rules')
export class MJInboxRuleEntityServer extends MJInboxRuleEntity {
  public override async Load(
    ID: string,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Inbox Rules' has single primary key ID
    return this.InnerLoad(key, EntityRelationshipsToLoad);
  }

  public override async InnerLoad(
    compositeKey: CompositeKey,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    return EnforceAgentInboxDirectLoad(this, 'MJ: Inbox Rules', () =>
      super.InnerLoad(compositeKey, EntityRelationshipsToLoad),
    );
  }

  public override async Save(options?: EntitySaveOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Rules');
    return super.Save(options);
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Rules');
    return super.Delete(options);
  }
}
