/**
 * @fileoverview Babel settings the interactive-component compiler needs under Hermes.
 *
 * Its own module so the transform can be tested directly, without dragging the runtime loader —
 * and therefore React Native — into a unit test.
 */

import {
    DEFAULT_PRESETS,
    ResolveBabelPresetsForLanguage,
    type BabelPresetConfig,
    type CompilerConfig,
} from '@memberjunction/react-runtime';
import type { ComponentLanguage } from '@memberjunction/interactive-component-types';

/**
 * Builds Hermes-compatible Babel compiler settings from `basePresets`, resolving
 * language-specific presets when an explicit `language` is supplied and otherwise
 * keeping `DEFAULT_PRESETS` (`['react']`) so `ComponentCompiler` resolves `'tsx'`
 * vs `'jsx'` presets per-call without baking `'typescript'` into legacy JSX compiles.
 */
export function CreateHermesCompilerConfig(
    basePresets: readonly BabelPresetConfig[] = DEFAULT_PRESETS,
    language?: ComponentLanguage,
): Pick<CompilerConfig, 'babel'> {
    return {
        babel: {
            presets: ResolveBabelPresetsForLanguage(language, basePresets),
            plugins: ['transform-async-to-generator'],
        },
    };
}

/**
 * Babel settings this host needs on top of the runtime's defaults.
 *
 * ## Why `async` has to be transpiled away here and nowhere else
 *
 * Components are compiled at runtime and executed through `new Function`. Hermes compiles bytecode
 * ahead of time for the app's own modules — where `async`/`await` is fully supported — but code
 * handed to `Function` goes through its *runtime* compiler, which rejects async functions outright:
 * `async functions are unsupported`. A component doing `const rows = await utilities.rv.RunView(…)`
 * — which is how essentially every data-backed component loads — therefore failed to compile with
 * an error that named neither the cause nor a remedy.
 *
 * The base preset list keeps `DEFAULT_PRESETS` (`['react']`) — matching `ComponentCompiler`'s
 * web defaults — so legacy JSX components run through `['react']` alone while `ComponentCompiler`
 * resolves `TSX_BABEL_PRESET` per-call when `codeLanguage === 'tsx'`.
 */
export const HERMES_COMPILER_CONFIG: Pick<CompilerConfig, 'babel'> = CreateHermesCompilerConfig();
