/**
 * Pure framework-agnostic SVG path data for built-in semantic icon names (Wave 1).
 * Enables zero-CDN, crisp vector rendering in Angular and React while keeping core DOM-free.
 */

const DEFAULT_ICON_PATHS: readonly string[] = ['M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16Z'];

const BUILTIN_ICON_PATHS: Readonly<Record<string, readonly string[]>> = {
  circle: DEFAULT_ICON_PATHS,
  check: ['M5 13l4 4L19 7'],
  info: ['M12 16v-4', 'M12 8h.01', 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18Z'],
  'alert-triangle': ['M12 9v4', 'M12 17h.01', 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z'],
  'arrow-up': ['M12 19V5', 'M5 12l7-7 7 7'],
  'arrow-down': ['M12 5v14', 'M19 12l-7 7-7-7'],
  minus: ['M5 12h14'],
  'chart-line': ['M3 3v18h18', 'M7 15l4-4 3 3 5-6'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  user: ['M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
};

/**
 * Resolves SVG path `d` strings for a sanitized icon slug, falling back to `circle` for custom slugs.
 */
export function ResolveIconSvgPaths(safeName: string): readonly string[] {
  return BUILTIN_ICON_PATHS[safeName] ?? DEFAULT_ICON_PATHS;
}
