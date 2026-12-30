import { ResolveInboxMentionDecoration } from '../engines/semantic-mention-decoration.engine.js';
import { InboxIdsEqual } from '../engines/inbox-ids.js';
import type { InboxEntityLinkModel } from '../types/inbox-models.js';
import { CreateBtn, CreateEl } from './dom-helpers.js';

export function CreateSemanticMentionTrigger(
  doc: Document, snippet: string, link: InboxEntityLinkModel,
): HTMLButtonElement {
  const style = ResolveInboxMentionDecoration(link);
  const button = CreateBtn(doc, 'mj-inbox-inline-entity-btn', snippet, `inbox-inline-link-${link.ID}`);
  button.dataset['category'] = style.Category;
  button.dataset['verification'] = style.Verification;
  button.dataset['origin'] = link.SourceOrigin ?? (link.IsAIMatched ? 'SemanticSpan' : 'DeterministicT0');
  button.dataset['mjMention'] = link.ID;
  button.setAttribute('aria-label', style.AccessibleLabel);
  const icon = CreateEl(doc, 'i', style.IconClass);
  icon.setAttribute('aria-hidden', 'true');
  button.prepend(icon);
  return button;
}

/** Preserve listeners and the exact insertion point for a failed Dismiss. */
export function PatchInboxMentionTriggers(root: HTMLElement, next: InboxEntityLinkModel): () => void {
  const undo: Array<() => void> = [];
  for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>('button[data-mj-mention]'))) {
    if (!InboxIdsEqual(button.dataset['mjMention'], next.ID)) continue;
    if (next.State === 'Dismissed') {
      const text = root.ownerDocument.createTextNode(button.textContent ?? '');
      button.replaceWith(text);
      undo.push(() => text.replaceWith(button));
    } else {
      const previous = button.dataset['verification'];
      const label = button.getAttribute('aria-label');
      button.dataset['verification'] = 'verified';
      button.setAttribute('aria-label', ResolveInboxMentionDecoration(next).AccessibleLabel);
      undo.push(() => {
        button.dataset['verification'] = previous;
        if (label) button.setAttribute('aria-label', label);
      });
    }
  }
  return () => undo.forEach(restore => restore());
}
