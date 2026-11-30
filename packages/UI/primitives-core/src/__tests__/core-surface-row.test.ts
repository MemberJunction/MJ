import { describe, expect, it } from 'vitest';
import {
  ComputeRowProps,
  ComputeSurfaceProps,
  DispatchPrimitiveElementEvent,
  EnsurePrimitiveStylesheet,
  IsCompositeRowRole,
  ResolveDocument,
  ResolveNextRovingIndex,
  ResolveRowKeyAction,
  ResolveRowKeyUpAction,
  ResolveRovingContainerTabStopId,
  SanitizeAxisSlug,
  type StructuralDocument,
  type StructuralElement,
  type StructuralStyleElement,
} from '../core/index.js';

describe('SanitizeAxisSlug', () => {
  it('accepts valid trimmed kebab-case slugs and rejects malformed/null values', () => {
    expect(SanitizeAxisSlug('  elevated-card  ', 'base')).toBe('elevated-card');
    expect(SanitizeAxisSlug('plum-2', 'neutral')).toBe('plum-2');
    expect(SanitizeAxisSlug(null, 'base')).toBe('base');
    expect(SanitizeAxisSlug(undefined, 'base')).toBe('base');
    expect(SanitizeAxisSlug('', 'neutral')).toBe('neutral');
    expect(SanitizeAxisSlug('BAD_CAPS', 'neutral')).toBe('neutral');
    expect(SanitizeAxisSlug('foo;color:red', 'surface')).toBe('surface');
  });
});

describe('ComputeSurfaceProps', () => {
  it('returns default base surface classes and empty CssVars when defaults apply', () => {
    const out = ComputeSurfaceProps();
    expect(out.SafeLevel).toBe('base');
    expect(out.SafeElevation).toBe('none');
    expect(out.SafePadding).toBe('md');
    expect(out.SafeRadius).toBe('surface');
    expect(out.SafeTone).toBe('neutral');
    expect(out.SafeVisualRole).toBe('surface');
    expect(out.IsSunken).toBe(false);
    expect(out.IsInteractive).toBe(false);
    expect(out.IsSelected).toBe(false);
    expect(out.IsHovered).toBe(false);
    expect(out.Classes).toEqual(['mj-surface', 'mj-surface-base']);
    expect(out.ClassName).toBe('mj-surface mj-surface-base');
    expect(out.CssVars).toEqual({});
  });

  it('enforces sunken surfaces are never interactive, selected, or hovered', () => {
    const out = ComputeSurfaceProps({
      Level: 'sunken',
      Interactive: true,
      Selected: true,
      Hovered: true,
    });
    expect(out.IsSunken).toBe(true);
    expect(out.IsInteractive).toBe(false);
    expect(out.IsSelected).toBe(false);
    expect(out.IsHovered).toBe(false);
    expect(out.Classes).toEqual(['mj-surface', 'mj-surface-sunken']);
  });

  it('applies .mj-surface-interactive, .is-selected, and .is-hover on non-sunken levels', () => {
    const out = ComputeSurfaceProps({
      Level: 'elevated',
      Interactive: true,
      Selected: true,
      Hovered: true,
    });
    expect(out.IsInteractive).toBe(true);
    expect(out.IsSelected).toBe(true);
    expect(out.IsHovered).toBe(true);
    expect(out.Classes).toEqual([
      'mj-surface',
      'mj-surface-elevated',
      'mj-surface-interactive',
      'is-selected',
      'is-hover',
    ]);
  });

  it('generates --_mj-* fallback variables for custom level, elevation, padding, radius, tone, and visualRole', () => {
    const out = ComputeSurfaceProps({
      Level: 'glass',
      Elevation: 'lg',
      Padding: 'none',
      Radius: 'none',
      Tone: 'plum',
      VisualRole: 'callout',
    });
    expect(out.CssVars['--_mj-surface-level-bg']).toBe('var(--mj-surface-glass-bg, var(--mj-bg-surface))');
    expect(out.CssVars['--_mj-surface-level-border']).toBe('var(--mj-surface-glass-border, var(--mj-border-default))');
    expect(out.CssVars['--_mj-surface-level-shadow']).toBe('var(--mj-surface-glass-shadow, 0 0 transparent)');
    expect(out.CssVars['--_mj-surface-elevation-shadow']).toBe('var(--mj-shadow-lg)');
    expect(out.CssVars['--_mj-surface-explicit-padding']).toBe('var(--mj-space-0)');
    expect(out.CssVars['--_mj-surface-explicit-radius']).toBe('0px');
    expect(out.CssVars['--_mj-tone-text']).toBe('var(--mj-tone-plum-text, var(--mj-text-primary))');
    expect(out.CssVars['--_mj-visual-role-bg']).toContain('--mj-visual-role-callout-bg');
  });

  it('handles built-in padding steps xs/sm/lg, custom padding step, and non-none radius', () => {
    expect(ComputeSurfaceProps({ Padding: 'xs', Radius: 'pill' }).CssVars['--_mj-surface-explicit-padding']).toBe(
      'var(--mj-space-2)',
    );
    expect(ComputeSurfaceProps({ Padding: 'sm', Radius: 'pill' }).CssVars['--_mj-surface-explicit-radius']).toBe(
      'var(--mj-radius-pill)',
    );
    expect(ComputeSurfaceProps({ Padding: 'lg' }).CssVars['--_mj-surface-explicit-padding']).toBe('var(--mj-space-6)');
    expect(ComputeSurfaceProps({ Padding: '8' }).CssVars['--_mj-surface-explicit-padding']).toBe('var(--mj-space-8)');
  });

  it('supports bare level and Frameless mode', () => {
    const bare = ComputeSurfaceProps({ Level: 'bare', Frameless: true });
    expect(bare.SafeLevel).toBe('bare');
    expect(bare.Classes).toContain('mj-surface-bare');
    expect(bare.Classes).toContain('mj-surface-frameless');
  });
});

describe('ComputeRowProps', () => {
  it('returns passive layout defaults when Interactive is false', () => {
    const out = ComputeRowProps();
    expect(out.SafeDensity).toBe('md');
    expect(out.SafeItemRole).toBe('button');
    expect(out.IsInteractive).toBe(false);
    expect(out.Classes).toEqual(['mj-row']);
    expect(out.AriaRole).toBeNull();
    expect(out.TabIndex).toBeNull();
    expect(out.AriaSelected).toBeNull();
    expect(out.AriaChecked).toBeNull();
    expect(out.AriaPressed).toBeNull();
    expect(out.AriaDisabled).toBeNull();
    expect(out.CssVars).toEqual({});
  });

  it('emits button ARIA semantics including Pressed and Disabled suppression', () => {
    const pressed = ComputeRowProps({ Interactive: true, Pressed: true, Hovered: true });
    expect(pressed.AriaRole).toBe('button');
    expect(pressed.TabIndex).toBe(0);
    expect(pressed.AriaPressed).toBe('true');
    expect(pressed.IsHighlighted).toBe(true);
    expect(pressed.Classes).toEqual(['mj-row', 'mj-row-interactive', 'is-selected', 'is-hover']);

    const unpressedDisabled = ComputeRowProps({
      Interactive: true,
      Pressed: false,
      Disabled: true,
      Hovered: true,
    });
    expect(unpressedDisabled.AriaPressed).toBe('false');
    expect(unpressedDisabled.AriaDisabled).toBe('true');
    expect(unpressedDisabled.TabIndex).toBeNull();
    expect(unpressedDisabled.IsHovered).toBe(false);
  });

  it('handles option, menuitem, menuitemradio, and invalid ItemRole fallback', () => {
    const optSelected = ComputeRowProps({ Interactive: true, ItemRole: 'option', Selected: true });
    expect(optSelected.AriaRole).toBe('option');
    expect(optSelected.TabIndex).toBe(0);
    expect(optSelected.AriaSelected).toBe('true');

    const optUnselected = ComputeRowProps({
      Interactive: true,
      ItemRole: 'option',
      Selected: false,
      RovingTabStop: false,
    });
    expect(optUnselected.TabIndex).toBe(-1);
    expect(optUnselected.AriaSelected).toBe('false');

    const optFallbackTabStop = ComputeRowProps({
      Interactive: true,
      ItemRole: 'option',
      Selected: false,
      RovingTabStop: true,
    });
    expect(optFallbackTabStop.TabIndex).toBe(0);

    const radio = ComputeRowProps({ Interactive: true, ItemRole: 'menuitemradio', Selected: true });
    expect(radio.AriaChecked).toBe('true');

    const radioUnchecked = ComputeRowProps({ Interactive: true, ItemRole: 'menuitemradio', Selected: false });
    expect(radioUnchecked.AriaChecked).toBe('false');

    const invalid = ComputeRowProps({ Interactive: true, ItemRole: null });
    expect(invalid.SafeItemRole).toBe('button');

    const badRole = ComputeRowProps({ Interactive: true, ItemRole: 'listbox' });
    expect(badRole.SafeItemRole).toBe('button');

    const menuStop = ComputeRowProps({ Interactive: true, ItemRole: 'menuitem', Selected: false, RovingTabStop: true });
    expect(menuStop.TabIndex).toBe(0);

    const passiveDisabled = ComputeRowProps({ Interactive: false, Disabled: true, Selected: true });
    expect(passiveDisabled.AriaDisabled).toBeNull();
    expect(passiveDisabled.TabIndex).toBeNull();
  });

  it('computes xs/sm/lg/custom density and open Tone/VisualRole CSS vars', () => {
    const xs = ComputeRowProps({ Density: 'xs' });
    expect(xs.CssVars['--_mj-row-explicit-min-height']).toBe('var(--mj-control-height-xs)');
    expect(xs.CssVars['--_mj-row-explicit-padding-block']).toBe('var(--mj-space-1)');
    expect(xs.CssVars['--_mj-row-explicit-padding-inline']).toBe('var(--mj-space-2)');

    const sm = ComputeRowProps({ Density: 'sm' });
    expect(sm.CssVars['--_mj-row-explicit-padding-block']).toBe('var(--mj-space-1-5)');

    const lg = ComputeRowProps({ Density: 'lg' });
    expect(lg.CssVars['--_mj-row-explicit-padding-inline']).toBe('var(--mj-space-4)');

    const custom = ComputeRowProps({ Density: 'xl', Tone: 'plum', VisualRole: 'nav-item' });
    expect(custom.CssVars['--_mj-row-explicit-min-height']).toBe('var(--mj-control-height-xl)');
    expect(custom.CssVars['--_mj-row-explicit-padding-block']).toBe('var(--mj-space-xl)');
    expect(custom.CssVars['--_mj-tone-text']).toContain('--mj-tone-plum-text');
    expect(custom.CssVars['--_mj-visual-role-bg']).toContain('--mj-visual-role-nav-item-bg');

    const mdDefaults = ComputeRowProps({ Density: 'md', Tone: 'neutral', VisualRole: 'row' });
    expect(mdDefaults.CssVars).toEqual({});
    const surfaceDefaults = ComputeSurfaceProps({
      Level: 'base',
      Elevation: 'none',
      Padding: 'md',
      Radius: 'surface',
      Tone: 'neutral',
      VisualRole: 'surface',
    });
    expect(surfaceDefaults.CssVars).toEqual({});
  });
});

describe('Roving tabindex & keyboard model', () => {
  it('identifies composite roles and resolves initial tab stop', () => {
    expect(IsCompositeRowRole('option')).toBe(true);
    expect(IsCompositeRowRole('menuitem')).toBe(true);
    expect(IsCompositeRowRole('menuitemradio')).toBe(true);
    expect(IsCompositeRowRole('button')).toBe(false);

    expect(
      ResolveRovingContainerTabStopId([
        { Id: 'a', Disabled: false, Selected: false },
        { Id: 'b', Disabled: false, Selected: true },
      ]),
    ).toBe('b');
    expect(
      ResolveRovingContainerTabStopId([
        { Id: 'a', Disabled: true, Selected: true },
        { Id: 'b', Disabled: false, Selected: false },
      ]),
    ).toBe('b');
    expect(ResolveRovingContainerTabStopId([{ Id: 'a', Disabled: true, Selected: false }])).toBeNull();
  });

  it('classifies keydown and keyup actions for vertical and horizontal orientations', () => {
    expect(
      ResolveRowKeyAction({ Key: 'ArrowDown', Interactive: false, Disabled: false, ItemRole: 'option' }),
    ).toBe('none');
    expect(
      ResolveRowKeyAction({ Key: 'Enter', Interactive: true, Disabled: true, ItemRole: 'button' }),
    ).toBe('none');
    expect(
      ResolveRowKeyAction({ Key: 'Enter', Interactive: true, Disabled: false, ItemRole: 'button' }),
    ).toBe('activate');
    expect(
      ResolveRowKeyAction({ Key: ' ', Interactive: true, Disabled: false, ItemRole: 'button' }),
    ).toBe('defer-space');
    expect(
      ResolveRowKeyAction({ Key: 'ArrowDown', Interactive: true, Disabled: false, ItemRole: 'button' }),
    ).toBe('none');
    expect(
      ResolveRowKeyAction({ Key: 'ArrowDown', Interactive: true, Disabled: false, ItemRole: 'option' }),
    ).toBe('move-next');
    expect(
      ResolveRowKeyAction({ Key: 'ArrowUp', Interactive: true, Disabled: false, ItemRole: 'option' }),
    ).toBe('move-prev');
    expect(
      ResolveRowKeyAction({
        Key: 'ArrowRight',
        Interactive: true,
        Disabled: false,
        ItemRole: 'menuitem',
        Orientation: 'horizontal',
      }),
    ).toBe('move-next');
    expect(
      ResolveRowKeyAction({
        Key: 'ArrowLeft',
        Interactive: true,
        Disabled: false,
        ItemRole: 'menuitem',
        Orientation: 'horizontal',
      }),
    ).toBe('move-prev');
    expect(
      ResolveRowKeyAction({ Key: 'Home', Interactive: true, Disabled: false, ItemRole: 'menuitem' }),
    ).toBe('move-first');
    expect(
      ResolveRowKeyAction({ Key: 'End', Interactive: true, Disabled: false, ItemRole: 'menuitem' }),
    ).toBe('move-last');
    expect(
      ResolveRowKeyAction({ Key: 'Tab', Interactive: true, Disabled: false, ItemRole: 'menuitem' }),
    ).toBe('none');

    expect(ResolveRowKeyUpAction({ Key: ' ', Interactive: true, Disabled: false })).toBe('activate');
    expect(ResolveRowKeyUpAction({ Key: ' ', Interactive: true, Disabled: true })).toBe('none');
    expect(ResolveRowKeyUpAction({ Key: 'Enter', Interactive: true, Disabled: false })).toBe('none');
    expect(ResolveRowKeyUpAction({ Key: ' ', Interactive: false, Disabled: false })).toBe('none');
  });

  it('computes next roving index with wrap-around and disabled skipping', () => {
    const disabled = new Set([1]);
    expect(
      ResolveNextRovingIndex({ Action: 'move-next', CurrentIndex: 0, ItemCount: 3, DisabledIndices: disabled }),
    ).toBe(2);
    expect(
      ResolveNextRovingIndex({ Action: 'move-prev', CurrentIndex: 2, ItemCount: 3 }),
    ).toBe(1);
    expect(
      ResolveNextRovingIndex({ Action: 'move-prev', CurrentIndex: 0, ItemCount: 3, DisabledIndices: disabled }),
    ).toBe(2);
    expect(
      ResolveNextRovingIndex({ Action: 'move-next', CurrentIndex: -1, ItemCount: 3 }),
    ).toBe(0);
    expect(
      ResolveNextRovingIndex({ Action: 'move-first', CurrentIndex: 2, ItemCount: 3, DisabledIndices: new Set([0]) }),
    ).toBe(1);
    expect(
      ResolveNextRovingIndex({ Action: 'move-last', CurrentIndex: 0, ItemCount: 3, DisabledIndices: new Set([2]) }),
    ).toBe(1);
    expect(ResolveNextRovingIndex({ Action: 'move-next', CurrentIndex: 0, ItemCount: 0 })).toBeNull();
    expect(
      ResolveNextRovingIndex({ Action: 'move-next', CurrentIndex: 0, ItemCount: 2, DisabledIndices: new Set([0, 1]) }),
    ).toBeNull();
  });
});

describe('DOCUMENT injection seam', () => {
  it('resolves explicit document, falls back safely in non-DOM environments, and idempotently injects stylesheet with nonce', () => {
    const appended: StructuralStyleElement[] = [];
    const byId = new Map<string, StructuralStyleElement>();
    const fakeDoc: StructuralDocument = {
      head: {
        appendChild(node: StructuralStyleElement) {
          appended.push(node);
          byId.set(node.id, node);
        },
      },
      getElementById(id: string) {
        return byId.get(id) ?? null;
      },
      createElement(): StructuralStyleElement {
        return { id: '', textContent: null };
      },
    };

    expect(ResolveDocument(fakeDoc)).toBe(fakeDoc);
    expect(ResolveDocument(null)).toBeNull();
    expect(ResolveDocument()).toBeNull();

    expect(EnsurePrimitiveStylesheet(null, 'x', '.a{}')).toBe(false);
    expect(EnsurePrimitiveStylesheet({ getElementById: () => null, createElement: () => ({ id: '', textContent: null }) }, 'x', '.a{}')).toBe(false);

    expect(EnsurePrimitiveStylesheet(fakeDoc, 'mj-core', '.mj-surface{}', 'nonce-123')).toBe(true);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.nonce).toBe('nonce-123');
    expect(EnsurePrimitiveStylesheet(fakeDoc, 'mj-core', '.mj-surface{}', 'nonce-123')).toBe(true);
    expect(appended).toHaveLength(1);
    expect(EnsurePrimitiveStylesheet(fakeDoc, 'mj-core-2', '.mj-row{}')).toBe(true);
    expect(appended).toHaveLength(2);
    expect(appended[1]?.nonce).toBeUndefined();

    // Fallback to globalThis.document when present, without bare window.document
    const globalRef = globalThis as { document?: StructuralDocument; CustomEvent?: typeof CustomEvent };
    const origDoc = globalRef.document;
    globalRef.document = fakeDoc;
    try {
      expect(ResolveDocument()).toBe(fakeDoc);
    } finally {
      globalRef.document = origDoc;
    }
  });

  it('dispatches custom events when CustomEvent and host.dispatchEvent exist and no-ops cleanly otherwise', () => {
    const dispatched: object[] = [];
    const host: StructuralElement = {
      tagName: 'MJ-ROW',
      dispatchEvent(ev: object) {
        dispatched.push(ev);
        return true;
      },
    };
    DispatchPrimitiveElementEvent(null, 'mj-after-select', { Reason: 'user' });
    DispatchPrimitiveElementEvent({ tagName: 'VIEW' }, 'mj-after-select', { Reason: 'user' });
    DispatchPrimitiveElementEvent(host, 'mj-after-select', { Reason: 'user' });
    expect(dispatched).toHaveLength(1);

    const globalRef = globalThis as { CustomEvent?: typeof CustomEvent };
    const origCustomEvent = globalRef.CustomEvent;
    globalRef.CustomEvent = undefined;
    try {
      DispatchPrimitiveElementEvent(host, 'mj-after-select', { Reason: 'user' });
      expect(dispatched).toHaveLength(1);
    } finally {
      globalRef.CustomEvent = origCustomEvent;
    }
  });
});
