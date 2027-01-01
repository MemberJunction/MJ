/**
 * Deterministic Gates G1, G2, G4, G5, and G7 for `@memberjunction/ui-primitives-core`.
 */

import { Ajv } from 'ajv';
import { generate as generateCss, parse as parseCss, walk as walkCss, type CssNode } from 'css-tree';
import {
  ComputeBadgeProps,
  ComputeCardProps,
  ComputeIconProps,
  ComputeMetricProps,
  ComputeRowProps,
  ComputeStatTileProps,
  ComputeSurfaceProps,
  type BadgeInputProps,
  type CardInputProps,
  type IconInputProps,
  type MetricInputProps,
  type RowInputProps,
  type StatTileInputProps,
  type SurfaceInputProps,
} from '../core/index.js';
import {
  BuildComponentCatalog,
  FormatCatalogJson,
  GenerateAiDeclarations,
  type ComponentCatalogDocument,
} from './generator.js';
import {
  BuildCrossPlatformTokensDocument,
  CompileTokensCssFromScss,
  FormatTokensJson,
  GenerateCoreTokensTs,
} from './token-generator.js';

/** Result shape returned by each deterministic gate. */
export interface GateCheckResult {
  GateId: 'G1' | 'G2' | 'G4' | 'G5' | 'G7';
  Passed: boolean;
  Summary: string;
  Violations: readonly string[];
}

/**
 * Gate G1: Validates a catalog object against `schemas/components.schema.json`.
 */
export function RunGateG1SchemaValidation(
  catalog: object,
  schemaJson: object,
): GateCheckResult {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schemaJson);
  const valid = validate(catalog);
  if (valid) {
    return {
      GateId: 'G1',
      Passed: true,
      Summary: 'Catalog conforms strictly to components.schema.json with zero extra or timestamp keys.',
      Violations: [],
    };
  }
  const violations = (validate.errors ?? []).map(
    (err) => `${err.instancePath || '/'} ${err.message ?? 'schema error'}`,
  );
  return {
    GateId: 'G1',
    Passed: false,
    Summary: `Schema validation failed with ${violations.length} error(s).`,
    Violations: violations,
  };
}

/**
 * Gate G2: Ensures committed `components.json`, `ai-declarations.d.ts`, `tokens.json`, and `src/core/tokens.ts`
 * match deterministic generator output byte-for-byte.
 */
export function RunGateG2RegenerateDiff(params: {
  CommittedCatalogJson: string;
  CommittedAiDeclarations?: string;
  SourceTokensScss?: string;
  TokensCss?: string;
  CommittedTokensJson?: string;
  CommittedCoreTokensTs?: string;
}): GateCheckResult {
  const expectedCatalog = FormatCatalogJson(BuildComponentCatalog());
  const expectedAi = GenerateAiDeclarations(BuildComponentCatalog());
  const violations: string[] = [];

  if (params.CommittedCatalogJson !== expectedCatalog) {
    violations.push('catalog/components.json differs from deterministic generator output');
  }
  if (
    params.CommittedAiDeclarations !== undefined &&
    params.CommittedAiDeclarations !== expectedAi
  ) {
    violations.push('catalog/ai-declarations.d.ts differs from deterministic generator output');
  }
  if (params.SourceTokensScss !== undefined && params.TokensCss !== undefined) {
    const expectedTokensCss = CompileTokensCssFromScss(params.SourceTokensScss);
    if (params.TokensCss !== expectedTokensCss) {
      violations.push('styles/tokens.css differs from compiled packages/Angular/Generic/shared/src/lib/_tokens.scss');
    }
  }
  if (params.TokensCss !== undefined) {
    const tokenDoc = BuildCrossPlatformTokensDocument(params.TokensCss);
    if (params.CommittedTokensJson !== undefined && params.CommittedTokensJson !== FormatTokensJson(tokenDoc)) {
      violations.push('catalog/tokens.json differs from deterministic token generator output');
    }
    if (params.CommittedCoreTokensTs !== undefined && params.CommittedCoreTokensTs !== GenerateCoreTokensTs(tokenDoc)) {
      violations.push('src/core/tokens.ts differs from deterministic token generator output');
    }
  }

  return {
    GateId: 'G2',
    Passed: violations.length === 0,
    Summary:
      violations.length === 0
        ? 'Regenerated catalog, AI declarations, and cross-platform tokens match committed artifacts byte-for-byte.'
        : 'Committed catalog or token artifacts are out of sync with core descriptors.',
    Violations: violations,
  };
}

function serializeSurfaceOutput(input: SurfaceInputProps): string {
  const out = ComputeSurfaceProps(input);
  return JSON.stringify({
    ClassName: out.ClassName,
    CssVars: out.CssVars,
    IsInteractive: out.IsInteractive,
    IsSelected: out.IsSelected,
    IsHovered: out.IsHovered,
    IsSunken: out.IsSunken,
  });
}

function serializeRowOutput(input: RowInputProps): string {
  const out = ComputeRowProps(input);
  return JSON.stringify({
    ClassName: out.ClassName,
    CssVars: out.CssVars,
    AriaRole: out.AriaRole,
    TabIndex: out.TabIndex,
    AriaSelected: out.AriaSelected,
    AriaChecked: out.AriaChecked,
    AriaPressed: out.AriaPressed,
    AriaDisabled: out.AriaDisabled,
  });
}

function serializeBadgeOutput(input: BadgeInputProps): string {
  return JSON.stringify(ComputeBadgeProps(input));
}

function serializeMetricOutput(input: MetricInputProps): string {
  return JSON.stringify(ComputeMetricProps(input));
}

function serializeCardOutput(input: CardInputProps): string {
  return JSON.stringify(ComputeCardProps(input));
}

function serializeStatTileOutput(input: StatTileInputProps): string {
  return JSON.stringify(ComputeStatTileProps(input));
}

function serializeIconOutput(input: IconInputProps): string {
  return JSON.stringify(ComputeIconProps(input));
}

/**
 * Verifies every prop key in a test matrix produces a measurable output delta relative to its baseline.
 */
export function CheckInputSensitivityMatrix<TInput extends object>(params: {
  Baseline: TInput;
  Probes: ReadonlyArray<{ Label: string; Input: TInput }>;
  Evaluate: (input: TInput) => string;
}): string[] {
  const baselineOut = params.Evaluate(params.Baseline);
  const inert: string[] = [];
  for (const probe of params.Probes) {
    const out = params.Evaluate(probe.Input);
    if (out === baselineOut) {
      inert.push(probe.Label);
    }
  }
  return inert;
}

/**
 * Gate G4: Single-input sensitivity check proving zero inert props on `ComputeSurfaceProps` and `ComputeRowProps`.
 */
export function RunGateG4InputSensitivity(): GateCheckResult {
  const surfaceInert = CheckInputSensitivityMatrix<SurfaceInputProps>({
    Baseline: {},
    Evaluate: serializeSurfaceOutput,
    Probes: [
      { Label: 'Surface.Level=elevated', Input: { Level: 'elevated' } },
      { Label: 'Surface.Level=sunken', Input: { Level: 'sunken' } },
      { Label: 'Surface.Level=custom-glass', Input: { Level: 'custom-glass' } },
      { Label: 'Surface.Elevation=md', Input: { Elevation: 'md' } },
      { Label: 'Surface.Interactive=true', Input: { Interactive: true } },
      { Label: 'Surface.Selected=true', Input: { Selected: true } },
      { Label: 'Surface.Hovered=true', Input: { Hovered: true } },
      { Label: 'Surface.Padding=lg', Input: { Padding: 'lg' } },
      { Label: 'Surface.Radius=pill', Input: { Radius: 'pill' } },
      { Label: 'Surface.Tone=plum', Input: { Tone: 'plum' } },
      { Label: 'Surface.VisualRole=callout', Input: { VisualRole: 'callout' } },
    ],
  });

  const rowInert = CheckInputSensitivityMatrix<RowInputProps>({
    Baseline: { Interactive: true },
    Evaluate: serializeRowOutput,
    Probes: [
      { Label: 'Row.Density=xs', Input: { Interactive: true, Density: 'xs' } },
      { Label: 'Row.Density=sm', Input: { Interactive: true, Density: 'sm' } },
      { Label: 'Row.Density=lg', Input: { Interactive: true, Density: 'lg' } },
      { Label: 'Row.Interactive=false', Input: { Interactive: false } },
      { Label: 'Row.Selected=true', Input: { Interactive: true, Selected: true } },
      { Label: 'Row.Hovered=true', Input: { Interactive: true, Hovered: true } },
      { Label: 'Row.Pressed=true', Input: { Interactive: true, Pressed: true } },
      { Label: 'Row.Disabled=true', Input: { Interactive: true, Disabled: true } },
      { Label: 'Row.Tone=plum', Input: { Interactive: true, Tone: 'plum' } },
      { Label: 'Row.VisualRole=nav-item', Input: { Interactive: true, VisualRole: 'nav-item' } },
      { Label: 'Row.ItemRole=option', Input: { Interactive: true, ItemRole: 'option' } },
      { Label: 'Row.ItemRole=menuitemradio', Input: { Interactive: true, ItemRole: 'menuitemradio' } },
      { Label: 'Row.RovingTabStop=true', Input: { Interactive: true, ItemRole: 'option', RovingTabStop: true } },
    ],
  });

  const badgeInert = CheckInputSensitivityMatrix<BadgeInputProps>({
    Baseline: {},
    Evaluate: serializeBadgeOutput,
    Probes: [
      { Label: 'Badge.Tone=success', Input: { Tone: 'success' } },
      { Label: 'Badge.Variant=solid', Input: { Variant: 'solid' } },
      { Label: 'Badge.Size=md', Input: { Size: 'md' } },
      { Label: 'Badge.Dot=true', Input: { Dot: true } },
      { Label: 'Badge.Icon=check', Input: { Icon: 'check' } },
      { Label: 'Badge.Pill=true', Input: { Pill: true } },
      { Label: 'Badge.Interactive=true', Input: { Interactive: true } },
      { Label: 'Badge.VisualRole=status-pill', Input: { VisualRole: 'status-pill' } },
      { Label: 'Badge.AriaLabel=Live', Input: { AriaLabel: 'Live' } },
    ],
  });

  const metricInert = CheckInputSensitivityMatrix<MetricInputProps>({
    Baseline: {},
    Evaluate: serializeMetricOutput,
    Probes: [
      { Label: 'Metric.Label=Revenue', Input: { Label: 'Revenue' } },
      { Label: 'Metric.Value=42', Input: { Value: 42 } },
      { Label: 'Metric.FormattedDelta=+12%', Input: { FormattedDelta: '+12%' } },
      { Label: 'Metric.Trend=up', Input: { Trend: 'up' } },
      { Label: 'Metric.Unit=USD', Input: { Unit: 'USD' } },
      { Label: 'Metric.Size=lg', Input: { Size: 'lg' } },
      { Label: 'Metric.Density=xs', Input: { Density: 'xs' } },
      { Label: 'Metric.Tone=success', Input: { Tone: 'success' } },
      { Label: 'Metric.VisualRole=kpi', Input: { VisualRole: 'kpi' } },
      { Label: 'Metric.AriaLabel=Custom', Input: { AriaLabel: 'Custom' } },
    ],
  });

  const cardInert = CheckInputSensitivityMatrix<CardInputProps>({
    Baseline: {},
    Evaluate: serializeCardOutput,
    Probes: [
      { Label: 'Card.Level=sunken', Input: { Level: 'sunken' } },
      { Label: 'Card.Elevation=lg', Input: { Elevation: 'lg' } },
      { Label: 'Card.Interactive=true', Input: { Interactive: true } },
      { Label: 'Card.Selected=true', Input: { Selected: true } },
      { Label: 'Card.Hovered=true', Input: { Hovered: true } },
      { Label: 'Card.Pressed=true', Input: { Pressed: true } },
      { Label: 'Card.Disabled=true', Input: { Disabled: true } },
      { Label: 'Card.Padding=lg', Input: { Padding: 'lg' } },
      { Label: 'Card.Gap=xs', Input: { Gap: 'xs' } },
      { Label: 'Card.Radius=pill', Input: { Radius: 'pill' } },
      { Label: 'Card.Tone=info', Input: { Tone: 'info' } },
      { Label: 'Card.VisualRole=summary', Input: { VisualRole: 'summary' } },
      { Label: 'Card.AriaLabel=Details', Input: { AriaLabel: 'Details' } },
    ],
  });

  const statTileInert = CheckInputSensitivityMatrix<StatTileInputProps>({
    Baseline: {},
    Evaluate: serializeStatTileOutput,
    Probes: [
      { Label: 'StatTile.Level=sunken', Input: { Level: 'sunken' } },
      { Label: 'StatTile.Elevation=lg', Input: { Elevation: 'lg' } },
      { Label: 'StatTile.Interactive=true', Input: { Interactive: true } },
      { Label: 'StatTile.Selected=true', Input: { Selected: true } },
      { Label: 'StatTile.Hovered=true', Input: { Hovered: true } },
      { Label: 'StatTile.Pressed=true', Input: { Pressed: true } },
      { Label: 'StatTile.Disabled=true', Input: { Disabled: true } },
      { Label: 'StatTile.Size=xs', Input: { Size: 'xs' } },
      { Label: 'StatTile.Tone=success', Input: { Tone: 'success' } },
      { Label: 'StatTile.VisualRole=kpi-tile', Input: { VisualRole: 'kpi-tile' } },
      { Label: 'StatTile.AriaLabel=Custom', Input: { AriaLabel: 'Custom' } },
      { Label: 'StatTile.Label=Active', Input: { Label: 'Active' } },
      { Label: 'StatTile.Value=99', Input: { Value: 99 } },
      { Label: 'StatTile.FormattedDelta=+5%', Input: { FormattedDelta: '+5%' } },
      { Label: 'StatTile.Trend=down', Input: { Trend: 'down' } },
      { Label: 'StatTile.Unit=ms', Input: { Unit: 'ms' } },
      { Label: 'StatTile.BadgeText=Live', Input: { BadgeText: 'Live' } },
      { Label: 'StatTile.BadgeTone=warning', Input: { BadgeText: 'Live', BadgeTone: 'warning' } },
      { Label: 'StatTile.BadgeVariant=solid', Input: { BadgeText: 'Live', BadgeVariant: 'solid' } },
      { Label: 'StatTile.IconName=activity', Input: { IconName: 'activity' } },
      { Label: 'StatTile.IconTone=info', Input: { IconName: 'activity', IconTone: 'info' } },
      { Label: 'StatTile.HasSparkline=true', Input: { HasSparkline: true } },
      { Label: 'StatTile.SparklineValues=[1,2,3]', Input: { SparklineValues: [1, 2, 3] } },
    ],
  });

  const iconInert = CheckInputSensitivityMatrix<IconInputProps>({
    Baseline: {},
    Evaluate: serializeIconOutput,
    Probes: [
      { Label: 'Icon.Name=check', Input: { Name: 'check' } },
      { Label: 'Icon.Size=xl', Input: { Size: 'xl' } },
      { Label: 'Icon.Tone=error', Input: { Tone: 'error' } },
      { Label: 'Icon.Decorative=false', Input: { Decorative: false } },
      { Label: 'Icon.AriaLabel=Success', Input: { AriaLabel: 'Success' } },
      { Label: 'Icon.VisualRole=status-icon', Input: { VisualRole: 'status-icon' } },
    ],
  });

  const violations = [
    ...surfaceInert,
    ...rowInert,
    ...badgeInert,
    ...metricInert,
    ...cardInert,
    ...statTileInert,
    ...iconInert,
  ].map((label) => `Inert prop detected: ${label}`);
  const totalProbes = 24 + 9 + 10 + 12 + 22 + 6;
  return {
    GateId: 'G4',
    Passed: violations.length === 0,
    Summary:
      violations.length === 0
        ? `All ${totalProbes} single-input axis probes across 7 primitives produced distinct observable output.`
        : `${violations.length} inert prop(s) detected.`,
    Violations: violations,
  };
}

const RAW_HEX_RE = /#[0-9a-fA-F]{3,8}\b/;
const RAW_RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i;

function buildGrammarTokenRegex(catalog: ComponentCatalogDocument): RegExp {
  const comps = catalog.grammar.components.join('|');
  const vars = catalog.grammar.variants.join('|');
  const parts = catalog.grammar.parts.join('|');
  const props = catalog.grammar.properties.join('|');
  const states = catalog.grammar.states.join('|');
  return new RegExp(
    `^--mj-(?:${comps})(?:-(?:${vars}))?(?:-(?:${parts}))?-(?:${props})(?:-(?:${states}))*(?:-(?:hover|active|focus|disabled))?$`,
  );
}

/**
 * Tier-1 palette, shadow, overlay, viz, logo, and dark status-tint token definitions in `_tokens.scss`
 * are the authorized single source of raw hex/rgba literals in `styles/tokens.css`.
 * Semantic surface/text/border/brand/tone tokens must still reference Tier-1 tokens via `var()`.
 */
const ALLOWED_RAW_LITERAL_TOKEN_RE =
  /^--mj-(?:color-[a-z0-9-]+|viz-[0-9]+|logo-color|shadow-[a-z0-9-]+|bg-overlay|status-(?:success|warning|error|info)-bg)$/;

function collectAstFindings(params: {
  cssText: string;
  fileLabel: string;
  allowedClasses: ReadonlySet<string>;
  allowedTokens: ReadonlySet<string>;
  grammarRegex: RegExp;
  enforceNoOrphanClasses: boolean;
  isTokenFoundationSheet: boolean;
}): {
  violations: string[];
  sawAppRegionNoDrag: boolean;
  sawCoarsePointer: boolean;
  declaredControlHeights: Set<string>;
  layersSeen: Set<string>;
  seenBaseClasses: Set<string>;
} {
  const violations: string[] = [];
  let sawAppRegionNoDrag = false;
  let sawCoarsePointer = false;
  const declaredControlHeights = new Set<string>();
  const layersSeen = new Set<string>();
  const seenBaseClasses = new Set<string>();

  const ast = parseCss(params.cssText, {
    onParseError(err) {
      violations.push(`${params.fileLabel}: CSS parse error: ${err.message}`);
    },
  });

  walkCss(ast, (node: CssNode) => {
    if (node.type === 'Atrule' && node.name === 'layer') {
      const preludeText = node.prelude ? generateCss(node.prelude) : '';
      for (const part of preludeText.split(',')) {
        const trimmed = part.trim();
        if (trimmed) layersSeen.add(trimmed);
      }
    }

    if (node.type === 'Atrule' && node.name === 'media' && node.prelude) {
      const preludeText = generateCss(node.prelude);
      if (preludeText.includes('pointer') && preludeText.includes('coarse')) {
        sawCoarsePointer = true;
      }
    }

    if (node.type === 'ClassSelector') {
      seenBaseClasses.add(node.name);
      if (params.enforceNoOrphanClasses) {
        if ((node.name.startsWith('mj-') || node.name.startsWith('is-')) && !params.allowedClasses.has(node.name)) {
          violations.push(`${params.fileLabel}: orphan CSS class '.${node.name}' not declared in catalog`);
        }
      }
    }

    if (node.type === 'Declaration') {
      const prop = node.property;
      const valText = generateCss(node.value);

      if (prop === '-webkit-app-region' && valText.includes('no-drag')) {
        sawAppRegionNoDrag = true;
      }
      if (prop.startsWith('--mj-control-height-')) {
        declaredControlHeights.add(prop);
      }

      const allowRawHere = params.isTokenFoundationSheet && ALLOWED_RAW_LITERAL_TOKEN_RE.test(prop);
      if (!allowRawHere && (RAW_HEX_RE.test(valText) || RAW_RGB_HSL_RE.test(valText))) {
        violations.push(`${params.fileLabel}: forbidden raw hex/rgb/hsl literal in '${prop}: ${valText}'`);
      }

      if (!params.isTokenFoundationSheet) {
        if (prop.startsWith('--mj-')) {
          validatePublicTokenName(prop, params.fileLabel, params.allowedTokens, params.grammarRegex, violations);
        }

        const varRefs = valText.match(/--mj-[a-z0-9-]+/g) ?? [];
        for (const ref of varRefs) {
          validatePublicTokenName(ref, params.fileLabel, params.allowedTokens, params.grammarRegex, violations);
        }
      }
    }
  });

  return { violations, sawAppRegionNoDrag, sawCoarsePointer, declaredControlHeights, layersSeen, seenBaseClasses };
}

function validatePublicTokenName(
  token: string,
  fileLabel: string,
  allowedTokens: ReadonlySet<string>,
  grammarRegex: RegExp,
  violations: string[],
): void {
  if (allowedTokens.has(token) || grammarRegex.test(token)) {
    return;
  }
  if (/^--mj-(?:tone|visual-role|surface|control-height)-[a-z0-9-]+$/.test(token)) {
    return;
  }
  violations.push(`${fileLabel}: public custom property '${token}' is not registered in catalog or NAMING.md grammar`);
}

/**
 * Gate G5: CSS AST parser & token lint matching classes/tokens to catalog with zero raw hex/rgb/hsl literals.
 */
export function RunGateG5CssParser(params: {
  TokensCss: string;
  PrimitivesCss: string;
  Catalog?: ComponentCatalogDocument;
}): GateCheckResult {
  const catalog = params.Catalog ?? BuildComponentCatalog();
  const allowedClasses = new Set<string>(catalog.components.flatMap((c) => c.cssClasses));
  const allowedTokens = new Set<string>(catalog.tokens.map((t) => t.name));
  const grammarRegex = buildGrammarTokenRegex(catalog);

  const tokensResult = collectAstFindings({
    cssText: params.TokensCss,
    fileLabel: 'styles/tokens.css',
    allowedClasses,
    allowedTokens,
    grammarRegex,
    enforceNoOrphanClasses: true,
    isTokenFoundationSheet: true,
  });

  const primitivesResult = collectAstFindings({
    cssText: params.PrimitivesCss,
    fileLabel: 'styles/primitives.css',
    allowedClasses,
    allowedTokens,
    grammarRegex,
    enforceNoOrphanClasses: true,
    isTokenFoundationSheet: false,
  });

  const violations = [...tokensResult.violations, ...primitivesResult.violations];

  if (!tokensResult.layersSeen.has('foundation')) {
    violations.push('styles/tokens.css: missing @layer foundation declaration');
  }
  if (!primitivesResult.layersSeen.has('primitives')) {
    violations.push('styles/primitives.css: missing @layer primitives declaration');
  }
  if (!primitivesResult.sawAppRegionNoDrag) {
    violations.push('styles/primitives.css: missing -webkit-app-region: no-drag on interactive primitives');
  }
  if (!tokensResult.sawCoarsePointer) {
    violations.push('styles/tokens.css: missing @media (pointer: coarse) 44px touch-target overrides');
  }
  for (const step of ['xs', 'sm', 'md', 'lg']) {
    if (!tokensResult.declaredControlHeights.has(`--mj-control-height-${step}`)) {
      violations.push(`styles/tokens.css: missing --mj-control-height-${step}`);
    }
  }
  for (const comp of catalog.components) {
    if (!primitivesResult.seenBaseClasses.has(comp.baseCssClass)) {
      violations.push(`styles/primitives.css: missing base class '.${comp.baseCssClass}' for component '${comp.name}'`);
    }
  }

  return {
    GateId: 'G5',
    Passed: violations.length === 0,
    Summary:
      violations.length === 0
        ? 'CSS AST parse passed: zero hex/rgb/hsl literals, zero orphan .mj-* classes, valid layers, desktop no-drag, and xs/sm/md/lg + coarse pointer tokens verified.'
        : `CSS AST gate failed with ${violations.length} violation(s).`,
    Violations: violations,
  };
}

function checkComponentCompat(
  baseComp: ComponentCatalogDocument['components'][number],
  candComp: ComponentCatalogDocument['components'][number],
  violations: string[],
): void {
  const candProps = new Map(candComp.props.map((p) => [p.name, p]));
  for (const baseProp of baseComp.props) {
    const match = candProps.get(baseProp.name);
    if (!match) {
      violations.push(`Removed prop '${baseComp.name}.${baseProp.name}'`);
      continue;
    }
    if (match.kind !== baseProp.kind) {
      violations.push(`Changed kind for '${baseComp.name}.${baseProp.name}': ${baseProp.kind} -> ${match.kind}`);
    }
    if (match.defaultValue !== baseProp.defaultValue) {
      violations.push(
        `Changed default for '${baseComp.name}.${baseProp.name}': ${String(baseProp.defaultValue)} -> ${String(match.defaultValue)}`,
      );
    }
    const candVals = new Set(match.builtInValues);
    for (const val of baseProp.builtInValues) {
      if (!candVals.has(val)) {
        violations.push(`Removed built-in value '${val}' from '${baseComp.name}.${baseProp.name}'`);
      }
    }
  }

  const candParts = new Set(candComp.parts.map((p) => p.name));
  for (const part of baseComp.parts) {
    if (!candParts.has(part.name)) {
      violations.push(`Removed named part '${baseComp.name}.${part.name}'`);
    }
  }

  const candClasses = new Set(candComp.cssClasses);
  for (const cls of baseComp.cssClasses) {
    if (!candClasses.has(cls)) {
      violations.push(`Removed CSS class '${cls}' from '${baseComp.name}'`);
    }
  }

  const candRoles = new Set(candComp.ariaRoles);
  for (const role of baseComp.ariaRoles) {
    if (!candRoles.has(role)) {
      violations.push(`Removed ARIA role '${role}' from '${baseComp.name}'`);
    }
  }
}

/**
 * Gate G7: Additive catalog compatibility diff check rejecting removals or breaking default mutations.
 */
export function RunGateG7AdditiveCompatibility(
  baseline: ComponentCatalogDocument,
  candidate: ComponentCatalogDocument,
): GateCheckResult {
  const violations: string[] = [];
  const candCompMap = new Map(candidate.components.map((c) => [c.name, c]));

  for (const baseComp of baseline.components) {
    const match = candCompMap.get(baseComp.name);
    if (!match) {
      violations.push(`Removed component '${baseComp.name}'`);
      continue;
    }
    checkComponentCompat(baseComp, match, violations);
  }

  const candTokens = new Set(candidate.tokens.map((t) => t.name));
  for (const tok of baseline.tokens) {
    if (!candTokens.has(tok.name)) {
      violations.push(`Removed public token '${tok.name}'`);
    }
  }

  for (const axis of ['components', 'variants', 'parts', 'properties', 'states'] as const) {
    const candWords = new Set(candidate.grammar[axis]);
    for (const word of baseline.grammar[axis]) {
      if (!candWords.has(word)) {
        violations.push(`Removed grammar ${axis} entry '${word}'`);
      }
    }
  }

  return {
    GateId: 'G7',
    Passed: violations.length === 0,
    Summary:
      violations.length === 0
        ? 'Catalog change is strictly additive with zero breaking removals or default mutations.'
        : `Breaking catalog change detected (${violations.length} violation(s)).`,
    Violations: violations,
  };
}
