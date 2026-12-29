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
  users: [
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
    'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
    'M22 21v-2a4 4 0 0 0-3-3.87',
    'M16 3.13a4 4 0 0 1 0 7.75',
  ],
  database: [
    'M12 3C7.03 3 3 4.34 3 6s4.03 3 9 3 9-1.34 9-3-4.03-3-9-3Z',
    'M3 6v12c0 1.66 4.03 3 9 3s9-1.34 9-3V6',
    'M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3',
  ],
  layers: ['M12 2L2 7l10 5 10-5-10-5Z', 'M2 17l10 5 10-5', 'M2 12l10 5 10-5'],
  star: ['M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2Z'],
  dollar: ['M12 2v20', 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'],
  clock: ['M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20Z', 'M12 6v6l4 2'],
  clipboard: [
    'M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1Z',
    'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2',
    'M9 12h6',
    'M9 16h4',
  ],
};

/**
 * Resolves SVG path `d` strings for a sanitized icon slug, falling back to `circle` for custom slugs.
 */
export function ResolveIconSvgPaths(safeName: string): readonly string[] {
  return BUILTIN_ICON_PATHS[safeName] ?? DEFAULT_ICON_PATHS;
}
