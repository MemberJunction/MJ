import { createElement, type ReactNode } from 'react'; // mj-ui-layers-allow: test stub for ./react-native tracer binding

interface PressableStubProps {
  children?: ReactNode;
  disabled?: boolean | null;
  onPress?: () => void;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: Record<string, boolean | undefined>;
  accessibilityHint?: string;
  style?: object;
}

export const View = 'View';
export const Text = 'Text';
export const TextInput = 'TextInput';
export const Image = 'Image';
export const ScrollView = 'RCTScrollView';
export const Modal = 'Modal';

export function Pressable(props: PressableStubProps) {
  const { children, ...rest } = props;
  return createElement('View', rest, children);
}

export const StyleSheet = {
  create: <T extends Record<string, object>>(styles: T): T => styles,
  flatten: (style: object | Array<object | undefined | null | false> | undefined): object => {
    if (!style) return {};
    if (Array.isArray(style)) {
      return Object.assign({}, ...style.filter((s): s is object => Boolean(s)));
    }
    return style;
  },
};

export const Platform = {
  OS: 'ios' as const,
  select: <T,>(map: { ios?: T; android?: T; default?: T }): T | undefined => map.ios ?? map.default,
};
