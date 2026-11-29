import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { mergeProps, useFocusRing, useHover } from 'react-aria';
import {
  ComputeRowProps,
  IsCompositeRowRole,
  ResolveNextRovingIndex,
  ResolveRowKeyAction,
  ResolveRowKeyUpAction,
  ResolveRovingContainerTabStopId,
  type PrimitiveAfterEvent,
  type PrimitiveBeforeEvent,
  type RowInputProps,
  type RovingItemDescriptor,
} from '../core/index.js';

interface RovingContextValue {
  RegisterItem: (item: RovingItemDescriptor) => void;
  UnregisterItem: (id: string) => void;
  ActiveTabStopId: string | null;
}

const RovingGroupContext = createContext<RovingContextValue | null>(null);

/** Props for {@link RovingGroup}, coordinating composite roving tabindex in React trees. */
export interface RovingGroupProps {
  role: 'listbox' | 'menu' | 'menubar';
  'aria-label'?: string;
  'aria-orientation'?: 'vertical' | 'horizontal';
  className?: string;
  children?: ReactNode;
}

/** Composite ARIA container managing roving `tabindex` across descendant React `Row` items. */
export function RovingGroup({
  role,
  'aria-label': ariaLabel,
  'aria-orientation': ariaOrientation,
  className,
  children,
}: RovingGroupProps) {
  const [items, setItems] = useState<RovingItemDescriptor[]>([]);

  const RegisterItem = useCallback((nextItem: RovingItemDescriptor) => {
    setItems((prev) => {
      const idx = prev.findIndex((entry) => entry.Id === nextItem.Id);
      if (idx === -1) {
        return [...prev, nextItem];
      }
      const existing = prev[idx];
      if (existing && existing.Disabled === nextItem.Disabled && existing.Selected === nextItem.Selected) {
        return prev;
      }
      const copy = [...prev];
      copy[idx] = nextItem;
      return copy;
    });
  }, []);

  const UnregisterItem = useCallback((id: string) => {
    setItems((prev) => prev.filter((entry) => entry.Id !== id));
  }, []);

  const activeTabStopId = ResolveRovingContainerTabStopId(items);
  const contextValue = useMemo(
    () => ({ RegisterItem, UnregisterItem, ActiveTabStopId: activeTabStopId }),
    [RegisterItem, UnregisterItem, activeTabStopId],
  );

  return (
    <RovingGroupContext.Provider value={contextValue}>
      <div role={role} aria-label={ariaLabel} aria-orientation={ariaOrientation} className={className}>
        {children}
      </div>
    </RovingGroupContext.Provider>
  );
}

/** Props for the plain Web React `Row` binding. */
export interface RowProps extends RowInputProps {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
  'aria-label'?: string;
  'data-testid'?: string;
  OnBeforeSelect?: (event: PrimitiveBeforeEvent<'user'>) => void;
  OnAfterSelect?: (event: PrimitiveAfterEvent<'user'>) => void;
}

function mergeCssVarStyle(
  cssVars: Readonly<Record<string, string>>,
  userStyle?: CSSProperties,
): CSSProperties {
  const merged: Record<string, string | number | undefined> = {};
  for (const [key, value] of Object.entries(cssVars)) {
    if (Object.prototype.hasOwnProperty.call(cssVars, key)) {
      merged[key] = value;
    }
  }
  if (userStyle) {
    Object.assign(merged, userStyle);
  }
  return merged as CSSProperties;
}

/**
 * Plain Web React binding for the shared MJ UI Primitives `row` primitive (P4).
 * Integrates React Aria hover/focus-ring hooks with `ComputeRowProps` and core roving navigation.
 */
export function Row(props: RowProps) {
  const {
    Density,
    Interactive,
    Selected,
    Hovered,
    Pressed,
    Disabled,
    Tone,
    VisualRole,
    ItemRole,
    RovingTabStop,
    children,
    className,
    style,
    id,
    'aria-label': ariaLabel,
    'data-testid': dataTestId,
    OnBeforeSelect,
    OnAfterSelect,
  } = props;

  const generatedId = useId();
  const itemId = id ?? generatedId;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const rovingCtx = useContext(RovingGroupContext);

  const isInteractive = Boolean(Interactive);
  const isDisabled = Boolean(Disabled);
  const isSelected = Boolean(Selected);

  const registerItem = rovingCtx?.RegisterItem;
  const unregisterItem = rovingCtx?.UnregisterItem;

  useEffect(() => {
    if (!registerItem || !unregisterItem || !isInteractive) {
      return;
    }
    const baseRole = ComputeRowProps({ Interactive, ItemRole }).SafeItemRole;
    if (!IsCompositeRowRole(baseRole)) {
      return;
    }
    registerItem({ Id: itemId, Disabled: isDisabled, Selected: isSelected });
    return () => unregisterItem(itemId);
  }, [registerItem, unregisterItem, itemId, isInteractive, isDisabled, isSelected, Interactive, ItemRole]);

  const { hoverProps, isHovered } = useHover({ isDisabled: !isInteractive || isDisabled });
  const { focusProps } = useFocusRing();

  const resolvedRovingTabStop =
    RovingTabStop !== undefined
      ? RovingTabStop
      : rovingCtx !== null
        ? rovingCtx.ActiveTabStopId === itemId
        : undefined;

  const computed = ComputeRowProps({
    Density,
    Interactive,
    Selected,
    Hovered: Boolean(Hovered) || isHovered,
    Pressed,
    Disabled,
    Tone,
    VisualRole,
    ItemRole,
    RovingTabStop: resolvedRovingTabStop,
  });

  const activate = useCallback(() => {
    if (!computed.IsInteractive || computed.IsDisabled) {
      return;
    }
    const before: PrimitiveBeforeEvent<'user'> = { Cancel: false, Reason: 'user' };
    OnBeforeSelect?.(before);
    if (before.Cancel) {
      return;
    }
    OnAfterSelect?.({ Reason: 'user' });
  }, [computed.IsInteractive, computed.IsDisabled, OnBeforeSelect, OnAfterSelect]);

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const container = rowRef.current?.closest<HTMLElement>(
        computed.SafeItemRole === 'option' ? '[role="listbox"]' : '[role="menu"], [role="menubar"]',
      );
      const orientation =
        container?.getAttribute('role') === 'menubar' ||
        container?.getAttribute('aria-orientation') === 'horizontal'
          ? 'horizontal'
          : 'vertical';

      const action = ResolveRowKeyAction({
        Key: event.key,
        Interactive: computed.IsInteractive,
        Disabled: computed.IsDisabled,
        ItemRole: computed.SafeItemRole,
        Orientation: orientation,
      });
      if (action === 'none') {
        return;
      }
      if (action === 'activate') {
        event.preventDefault();
        activate();
        return;
      }
      if (action === 'defer-space') {
        event.preventDefault();
        return;
      }
      if (!container || !rowRef.current) {
        return;
      }
      const selector =
        computed.SafeItemRole === 'option'
          ? '[role="option"]:not([aria-disabled="true"])'
          : '[role="menuitem"]:not([aria-disabled="true"]), [role="menuitemradio"]:not([aria-disabled="true"])';
      const items = Array.from(container.querySelectorAll<HTMLElement>(selector));
      const nextIndex = ResolveNextRovingIndex({
        Action: action,
        CurrentIndex: items.indexOf(rowRef.current),
        ItemCount: items.length,
      });
      if (nextIndex === null) {
        return;
      }
      event.preventDefault();
      const target = items[nextIndex] ?? null;
      target?.focus();
      if (computed.SafeItemRole === 'option' && target && target !== rowRef.current) {
        target.click();
      }
    },
    [computed.IsInteractive, computed.IsDisabled, computed.SafeItemRole, activate],
  );

  const onKeyUp = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const action = ResolveRowKeyUpAction({
        Key: event.key,
        Interactive: computed.IsInteractive,
        Disabled: computed.IsDisabled,
      });
      if (action === 'activate') {
        event.preventDefault();
        activate();
      }
    },
    [computed.IsInteractive, computed.IsDisabled, activate],
  );

  const combinedClassName = className ? `${computed.ClassName} ${className}` : computed.ClassName;
  const combinedStyle = mergeCssVarStyle(computed.CssVars, style);

  const mergedDomProps = mergeProps(hoverProps, focusProps, {
    id: itemId,
    role: computed.AriaRole ?? undefined,
    tabIndex: computed.TabIndex ?? undefined,
    'aria-label': ariaLabel,
    'aria-selected': computed.AriaSelected ?? undefined,
    'aria-checked': computed.AriaChecked ?? undefined,
    'aria-pressed': computed.AriaPressed ?? undefined,
    'aria-disabled': computed.AriaDisabled ?? undefined,
    'data-testid': dataTestId,
    onClick: activate,
    onKeyDown,
    onKeyUp,
  });

  return (
    <div ref={rowRef} {...mergedDomProps} className={combinedClassName} style={combinedStyle}>
      {children}
    </div>
  );
}
