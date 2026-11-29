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

/**
 * Merges Hermes-required Babel presets and transforms with `ComponentCompiler` defaults,
 * preserving the `react` and `typescript` (`isTSX: true, allExtensions: true`) presets
 * so both legacy JSX and typed TSX specs transpile without clobbering presets.
 */
export function CreateHermesCompilerConfig(
    basePresets: readonly BabelPresetConfig[] = DEFAULT_PRESETS,
): Pick<CompilerConfig, 'babel'> {
    return {
        babel: {
            presets: ResolveBabelPresetsForLanguage('tsx', basePresets),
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
 * The preset list preserves `ComponentCompiler` defaults (`react` + TypeScript TSX preset) so both
 * legacy JSX and typed TSX specs strip types and transform `async` functions into generators cleanly.
 */
export const HERMES_COMPILER_CONFIG: Pick<CompilerConfig, 'babel'> = CreateHermesCompilerConfig();
