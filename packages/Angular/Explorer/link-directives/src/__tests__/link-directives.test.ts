/**
 * Tests for link-directives package:
 * - BaseLink (pure logic)
 * - Module exports verification
 */
import { describe, it, expect, vi } from 'vitest';
import type { ElementRef, Renderer2 } from '@angular/core';
import type { BaseEntity, IMetadataProvider } from '@memberjunction/core';
import type { NavigationService } from '@memberjunction/ng-shared';

vi.mock('@angular/core', () => ({
  Directive: () => (target: Function) => target,
  NgModule: () => (target: Function) => target,
  Input: () => () => {},
  ElementRef: class {},
  Renderer2: class {},
  OnInit: class {},
  OnDestroy: class {},
  HostListener: () => () => {},
  // Ivy compiler internals referenced by compiled @memberjunction/ng-base-types dist
  ɵɵdefineDirective: () => ({}),
  ɵsetClassMetadata: () => {},
}));

vi.mock('@memberjunction/core', () => ({
  EntityField: class {},
  EntityInfo: class {},
  BaseEntity: class {},
  CompositeKey: class {},
  Metadata: class { Entities = []; },
  LogError: vi.fn(),
  LogStatus: vi.fn(),
}));

vi.mock('@memberjunction/ng-shared', () => ({
  NavigationService: class {
    OpenEntityRecord = vi.fn();
  },
}));

describe('link-directives package', () => {
  it('should export BaseLink class', async () => {
    const mod = await import('../lib/ng-base-link');
    expect(mod.BaseLink).toBeDefined();
  });

  it('should export EmailLink directive', async () => {
    const mod = await import('../lib/ng-email-link');
    expect(mod.EmailLink).toBeDefined();
  });

  it('should export WebLink directive', async () => {
    const mod = await import('../lib/ng-web-link');
    expect(mod.WebLink).toBeDefined();
  });

  it('should export FieldLink directive', async () => {
    const mod = await import('../lib/ng-field-link');
    expect(mod.FieldLink).toBeDefined();
  });
});

/** A DOM node as the directive's renderer sees it. */
interface FakeNode {
  Tag: string;
  Text: string;
  Attributes: Record<string, string>;
  Children: FakeNode[];
  parentNode: FakeNode | null;
  Listeners: Record<string, (event: Event) => void>;
}

function fakeNode(tag: string): FakeNode {
  return { Tag: tag, Text: '', Attributes: {}, Children: [], parentNode: null, Listeners: {} };
}

function detach(node: FakeNode): void {
  if (node.parentNode) node.parentNode.Children = node.parentNode.Children.filter((c) => c !== node);
  node.parentNode = null;
}

/** The subset of Renderer2 the link directives use, over {@link FakeNode}s. */
const fakeRenderer = {
  createElement: (tag: string) => fakeNode(tag),
  setAttribute: (node: FakeNode, name: string, value: string) => { node.Attributes[name] = value; },
  setProperty: (node: FakeNode, _name: 'textContent', value: string) => { node.Text = value; },
  addClass: () => undefined,
  setStyle: () => undefined,
  appendChild: (parent: FakeNode, child: FakeNode) => { detach(child); parent.Children.push(child); child.parentNode = parent; },
  insertBefore: (parent: FakeNode, child: FakeNode, before: FakeNode | null) => {
    detach(child);
    const at = before ? parent.Children.indexOf(before) : parent.Children.length;
    parent.Children.splice(at, 0, child);
    child.parentNode = parent;
  },
  removeChild: (_parent: FakeNode, child: FakeNode) => detach(child),
  nextSibling: (node: FakeNode) => {
    const siblings = node.parentNode?.Children ?? [];
    return siblings[siblings.indexOf(node) + 1] ?? null;
  },
  listen: (node: FakeNode, name: string, handler: (event: Event) => void) => { node.Listeners[name] = handler; return () => { delete node.Listeners[name]; }; },
};

describe('FieldLink name lookup', () => {
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('offers no retry when the lookup answers with no name, as it does for a refusal', async () => {
    const { FieldLink } = await import('../lib/ng-field-link');
    const lookup = vi.fn<() => Promise<string>>().mockResolvedValue('');
    const host = fakeNode('div');
    const element = fakeNode('span');
    element.Text = 'acc-1';
    fakeRenderer.appendChild(host, element);
    const link = new FieldLink(
      { nativeElement: element } as ElementRef,
      fakeRenderer as unknown as Renderer2,
      { OpenEntityRecord: vi.fn() } as unknown as NavigationService,
    );
    link.Provider = { Entities: [{ Name: 'Accounts', FirstPrimaryKey: { Name: 'ID' } }], GetEntityRecordName: lookup } as unknown as IMetadataProvider;
    link.record = {
      EntityInfo: { Name: 'Orders' },
      Fields: [{ Name: 'AccountID', Value: 'acc-1', EntityFieldInfo: { RelatedEntity: 'Accounts' } }],
    } as unknown as BaseEntity;
    link.fieldName = 'AccountID';

    link.ngOnInit();
    await settle();

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(element.Text).toBe('acc-1');
    expect(host.Children.find((c) => c.Tag === 'button')).toBeUndefined();
  });

  it('keeps the key and offers a retry when the lookup fails, then shows the name', async () => {
    const { FieldLink } = await import('../lib/ng-field-link');
    const lookup = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('Acme Corp');
    const host = fakeNode('div');
    const element = fakeNode('span');
    element.Text = 'acc-1';
    fakeRenderer.appendChild(host, element);
    const link = new FieldLink(
      { nativeElement: element } as ElementRef,
      fakeRenderer as unknown as Renderer2,
      { OpenEntityRecord: vi.fn() } as unknown as NavigationService,
    );
    link.Provider = { Entities: [{ Name: 'Accounts', FirstPrimaryKey: { Name: 'ID' } }], GetEntityRecordName: lookup } as unknown as IMetadataProvider;
    link.record = {
      EntityInfo: { Name: 'Orders' },
      Fields: [{ Name: 'AccountID', Value: 'acc-1', EntityFieldInfo: { RelatedEntity: 'Accounts' } }],
    } as unknown as BaseEntity;
    link.fieldName = 'AccountID';

    link.ngOnInit();
    await settle();

    expect(element.Text).toBe('acc-1');
    const retry = host.Children.find((c) => c.Tag === 'button');
    expect(retry?.Attributes['type']).toBe('button');
    expect(retry?.Attributes['aria-label']).toBe('The name could not be loaded. Retry');

    retry?.Listeners['click']({ preventDefault: () => undefined, stopPropagation: () => undefined } as Event);
    await settle();

    expect(lookup).toHaveBeenCalledTimes(2);
    expect(element.Text).toBe('Acme Corp');
    expect(host.Children.some((c) => c.Tag === 'button')).toBe(false);
  });

  it.each(['shown before', 'still pending when'])('leaves no retry behind when the lookup failure is %s the link is destroyed', async (timing) => {
    const { FieldLink } = await import('../lib/ng-field-link');
    let fail: (reason: Error) => void = () => undefined;
    const lookup = vi.fn(() => new Promise<string>((_resolve, reject) => { fail = reject; }));
    const host = fakeNode('div');
    const element = fakeNode('span');
    fakeRenderer.appendChild(host, element);
    const link = new FieldLink(
      { nativeElement: element } as ElementRef,
      fakeRenderer as unknown as Renderer2,
      { OpenEntityRecord: vi.fn() } as unknown as NavigationService,
    );
    link.Provider = { Entities: [{ Name: 'Accounts', FirstPrimaryKey: { Name: 'ID' } }], GetEntityRecordName: lookup } as unknown as IMetadataProvider;
    link.record = {
      EntityInfo: { Name: 'Orders' },
      Fields: [{ Name: 'AccountID', Value: 'acc-1', EntityFieldInfo: { RelatedEntity: 'Accounts' } }],
    } as unknown as BaseEntity;
    link.fieldName = 'AccountID';
    link.ngOnInit();

    let button: FakeNode | undefined;
    if (timing === 'shown before') {
      fail(new Error('offline'));
      await settle();
      button = host.Children.find((c) => c.Tag === 'button');
      expect(button).toBeDefined();
      link.ngOnDestroy();
    } else {
      link.ngOnDestroy();
      fail(new Error('offline'));
      await settle();
    }

    expect(host.Children.some((c) => c.Tag === 'button')).toBe(false);
    expect(button?.Listeners ?? {}).toEqual({});
  });
});

