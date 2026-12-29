/**
 * `electron-builder` `beforeBuild` hook returning `false` to indicate that
 * `scripts/prepare-package.mjs` has already staged the exact minimal runtime `node_modules`
 * (`electron-updater` + `@memberjunction/ui-primitives-core` tokens) inside `.package-stage/`.
 *
 * Returning `false` disables `electron-builder`'s workspace-wide pnpm dependency collector so
 * unused Angular build-time packages are never pulled into `app.asar`.
 */
export default async function beforeBuild() {
    return false;
}
