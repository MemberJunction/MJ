/**
 * Source language and `erasableSyntaxOnly` metadata contracts for
 * {@link ComponentSpec} (Wave S0, P6).
 *
 * Legacy component specs omit `language` and continue resolving to `'jsx'`
 * without modification (G9 backward compatibility).
 */

import { IsPlainObject, RuntimeValue } from './json-types';

/**
 * Supported source languages for interactive component `code`.
 */
export const COMPONENT_LANGUAGES = ['jsx', 'tsx', 'ts'] as const;

/**
 * Source code language identifier for {@link ComponentSpec.language}.
 */
export type ComponentLanguage = (typeof COMPONENT_LANGUAGES)[number];

/**
 * Default component source language when `ComponentSpec.language` is omitted.
 */
export const DEFAULT_COMPONENT_LANGUAGE: ComponentLanguage = 'jsx';

/**
 * Runtime-emitting TypeScript syntax constructs disallowed when
 * `erasableSyntaxOnly` is enabled.
 */
export const TSX_DISALLOWED_SYNTAX_KINDS = [
    'enum',
    'namespace',
    'parameter-property',
    'decorator',
] as const;

/**
 * Single disallowed TypeScript construct identifier for `erasableSyntaxOnly`.
 */
export type ComponentTsxDisallowedSyntax = (typeof TSX_DISALLOWED_SYNTAX_KINDS)[number];

/**
 * Supported JSX transform targets for TSX compilation.
 */
export type ComponentJsxTransform = 'react' | 'react-jsx';

/**
 * Detailed compilation & syntax-constraint metadata for TSX components (P6).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentTsxMetadata {
    /**
     * Requires `code` to use only erasable TypeScript syntax (disallows `enum`,
     * value `namespace`, and constructor parameter properties), enabling fast
     * type-stripping without full TypeScript semantic emit.
     */
    erasableSyntaxOnly: boolean;

    /**
     * Optional JSX transform mode expected by the component code.
     */
    jsxTransform?: ComponentJsxTransform;

    /**
     * Optional minimum TypeScript language version targeted by the component.
     */
    targetTypeScriptVersion?: string;

    /**
     * Explicit list of runtime-emitting TypeScript constructs disallowed in `code`.
     */
    disallowedSyntax?: readonly ComponentTsxDisallowedSyntax[];
}

/**
 * Normalized language resolution output for a {@link ComponentSpec}.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ResolvedComponentLanguageInfo {
    language: ComponentLanguage;
    isTsx: boolean;
    isTs: boolean;
    erasableSyntaxOnly: boolean;
    jsxTransform: ComponentJsxTransform;
    disallowedSyntax: readonly ComponentTsxDisallowedSyntax[];
}

/**
 * Minimal structural projection of `ComponentSpec` language fields used by
 * pure resolvers and runtime validators.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentLanguageSpecProjection {
    language?: ComponentLanguage;
    erasableSyntaxOnly?: boolean;
    tsxMetadata?: ComponentTsxMetadata;
}

/**
 * Runtime type guard for {@link ComponentLanguage}.
 */
export function IsComponentLanguage(value: RuntimeValue): value is ComponentLanguage {
    return value === 'jsx' || value === 'tsx' || value === 'ts';
}

/**
 * Runtime type guard for {@link ComponentTsxMetadata}.
 */
export function IsComponentTsxMetadata(value: RuntimeValue): value is ComponentTsxMetadata {
    if (!IsPlainObject(value)) {
        return false;
    }
    const erasable = Reflect.get(value, 'erasableSyntaxOnly');
    if (typeof erasable !== 'boolean') {
        return false;
    }
    const jsxTransform = Reflect.get(value, 'jsxTransform');
    if (jsxTransform !== undefined && jsxTransform !== 'react' && jsxTransform !== 'react-jsx') {
        return false;
    }
    const targetVersion = Reflect.get(value, 'targetTypeScriptVersion');
    if (targetVersion !== undefined && (typeof targetVersion !== 'string' || targetVersion.trim().length === 0)) {
        return false;
    }
    const disallowedSyntax = Reflect.get(value, 'disallowedSyntax');
    if (disallowedSyntax !== undefined && !isValidDisallowedSyntaxList(disallowedSyntax)) {
        return false;
    }
    return true;
}

function isValidDisallowedSyntaxList(value: RuntimeValue): value is readonly ComponentTsxDisallowedSyntax[] {
    if (!Array.isArray(value)) {
        return false;
    }
    for (const item of value) {
        if (typeof item !== 'string' || !(TSX_DISALLOWED_SYNTAX_KINDS as readonly string[]).includes(item)) {
            return false;
        }
    }
    return true;
}

/**
 * Resolves the effective source language of a component spec.
 * Omitted or nullish `language` defaults safely to `'jsx'` (G9).
 */
export function ResolveComponentLanguage(
    spec: Pick<ComponentLanguageSpecProjection, 'language'> | null | undefined
): ComponentLanguage {
    if (!spec || spec.language === undefined || spec.language === null) {
        return DEFAULT_COMPONENT_LANGUAGE;
    }
    if (spec.language === 'tsx' || spec.language === 'ts') {
        return spec.language;
    }
    return DEFAULT_COMPONENT_LANGUAGE;
}

/**
 * Resolves whether `erasableSyntaxOnly` enforcement applies to a component spec.
 * TSX and pure-TS specs default to `true` unless explicitly set to `false`; JSX components
 * default to `false` unless explicitly configured.
 */
export function ResolveErasableSyntaxOnly(
    spec: ComponentLanguageSpecProjection | null | undefined
): boolean {
    if (!spec) {
        return false;
    }
    if (spec.tsxMetadata !== undefined) {
        return spec.tsxMetadata.erasableSyntaxOnly;
    }
    if (spec.erasableSyntaxOnly !== undefined) {
        return spec.erasableSyntaxOnly;
    }
    const resolved = ResolveComponentLanguage(spec);
    return resolved === 'tsx' || resolved === 'ts';
}

/**
 * Resolves full normalized language & TypeScript compilation metadata for a spec.
 */
export function ResolveComponentLanguageInfo(
    spec: ComponentLanguageSpecProjection | null | undefined
): ResolvedComponentLanguageInfo {
    const language = ResolveComponentLanguage(spec);
    const erasableSyntaxOnly = ResolveErasableSyntaxOnly(spec);
    const jsxTransform: ComponentJsxTransform = spec?.tsxMetadata?.jsxTransform ?? 'react';
    const disallowedSyntax: readonly ComponentTsxDisallowedSyntax[] =
        spec?.tsxMetadata?.disallowedSyntax ?? (erasableSyntaxOnly ? TSX_DISALLOWED_SYNTAX_KINDS : []);

    return {
        language,
        isTsx: language === 'tsx',
        isTs: language === 'ts',
        erasableSyntaxOnly,
        jsxTransform,
        disallowedSyntax,
    };
}

/**
 * Validates language and `erasableSyntaxOnly` metadata fields on a runtime spec payload.
 * Returns structured errors when unsupported language strings or malformed `tsxMetadata`
 * are supplied. Omitted fields are valid and default to legacy `'jsx'` behavior.
 */
export function ValidateComponentLanguageSpec(
    value: RuntimeValue
): { valid: boolean; errors: string[]; resolved?: ResolvedComponentLanguageInfo } {
    if (!IsPlainObject(value)) {
        return { valid: false, errors: ['Component spec must be a non-null object.'] };
    }

    const errors: string[] = [];
    const languageVal = Reflect.get(value, 'language');
    const erasableVal = Reflect.get(value, 'erasableSyntaxOnly');
    const tsxMetaVal = Reflect.get(value, 'tsxMetadata');

    if (languageVal !== undefined && !IsComponentLanguage(languageVal)) {
        errors.push(`Unsupported component language "${String(languageVal)}". Expected "jsx", "tsx", or "ts".`);
    }
    if (erasableVal !== undefined && typeof erasableVal !== 'boolean') {
        errors.push('erasableSyntaxOnly must be a boolean when provided.');
    }
    if (tsxMetaVal !== undefined && !IsComponentTsxMetadata(tsxMetaVal)) {
        errors.push('tsxMetadata is malformed; expected { erasableSyntaxOnly: boolean, ... }.');
    }
    if (
        typeof erasableVal === 'boolean' &&
        IsComponentTsxMetadata(tsxMetaVal) &&
        erasableVal !== tsxMetaVal.erasableSyntaxOnly
    ) {
        errors.push('Conflicting erasableSyntaxOnly values between spec.erasableSyntaxOnly and spec.tsxMetadata.erasableSyntaxOnly.');
    }

    if (errors.length > 0) {
        return { valid: false, errors };
    }

    const projection: ComponentLanguageSpecProjection = {
        language: IsComponentLanguage(languageVal) ? languageVal : undefined,
        erasableSyntaxOnly: typeof erasableVal === 'boolean' ? erasableVal : undefined,
        tsxMetadata: IsComponentTsxMetadata(tsxMetaVal) ? tsxMetaVal : undefined,
    };
    return {
        valid: true,
        errors: [],
        resolved: ResolveComponentLanguageInfo(projection),
    };
}
