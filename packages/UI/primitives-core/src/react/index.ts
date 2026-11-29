/**
 * Plain Web React tracer bindings for `@memberjunction/ui-primitives-core/react`.
 */

import { EnsurePrimitiveStylesheet, ResolveDocument, type StructuralDocument } from '../core/index.js';

export { Surface, type SurfaceProps } from './surface.js';
export { Row, RovingGroup, type RowProps, type RovingGroupProps } from './row.js';
export { Icon, type IconProps } from './icon.js';
export { Badge, type BadgeProps } from './badge.js';
export { Metric, type MetricProps } from './metric.js';
export { Card, type CardProps } from './card.js';
export { StatTile, type StatTileProps } from './stat-tile.js';
export {
  SurfaceHeader,
  SurfaceBody,
  SurfaceFooter,
  RowLeading,
  RowContent,
  RowTrailing,
  CardHeader,
  CardBody,
  CardFooter,
  type PrimitivePartProps,
} from './parts.js';

/** Injects primitive CSS into a host document via the DOCUMENT injection seam (no bare `window.document`). */
export function InjectPrimitiveStyles(
  cssText: string,
  options?: { Document?: StructuralDocument | null; StyleId?: string; Nonce?: string | null },
): boolean {
  const doc = ResolveDocument(options?.Document);
  return EnsurePrimitiveStylesheet(doc, options?.StyleId ?? 'mj-primitives-core-styles', cssText, options?.Nonce);
}
