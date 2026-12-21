import { describe, it, expect } from 'vitest';
import { MessageItemComponent } from './message-item.component';

/**
 * Edit shows only on a message the server lets its viewer edit: the server lets only the author of a person's
 * message change it. Constructed off the prototype, since the getter is pure derived state.
 */
function isOwn(ownerID: string, viewerID: string, messageUserID: string | null): boolean {
  const item = Object.create(MessageItemComponent.prototype) as MessageItemComponent;
  Object.assign(item as unknown as Record<string, unknown>, {
    conversation: { UserID: ownerID },
    currentUser: { ID: viewerID },
    message: { Role: 'User', Status: 'Complete', UserID: messageUserID },
  });
  return item.isOwnMessage;
}

describe('MessageItemComponent.isOwnMessage', () => {
  it("is true on the viewer's own message, in any case of their ID", () => {
    expect(isOwn('OWNER', 'owner', 'Owner')).toBe(true);
  });

  it("is true for the owner on a message with no author, which is the owner's", () => {
    expect(isOwn('OWNER', 'OWNER', null)).toBe(true);
  });

  it('is false for the owner on a message a grantee wrote', () => {
    expect(isOwn('OWNER', 'OWNER', 'GRANTEE')).toBe(false);
  });

  it("is false for a grantee on the owner's message", () => {
    expect(isOwn('OWNER', 'GRANTEE', 'OWNER')).toBe(false);
    expect(isOwn('OWNER', 'GRANTEE', null)).toBe(false);
  });
});
