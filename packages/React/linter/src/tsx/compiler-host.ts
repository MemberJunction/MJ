import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as ts from 'typescript';

const _require = createRequire(import.meta.url);

/** Directory holding TypeScript's own `lib.*.d.ts` files. */
const TS_LIB_DIR = path.join(path.dirname(_require.resolve('typescript/package.json')), 'lib');

/**
 * Real path of the `@types/react` package this linter depends on. The checker uses React's own
 * JSX, event and hook types rather than a hand-kept shim, so ordinary React code
 * (`useRef<HTMLDivElement>`, `e.stopPropagation()`, `e.target.value`) type-checks.
 */
const REACT_TYPES_DIR = path.dirname(realpathSync(_require.resolve('@types/react/package.json')));

/** `@types/react` imports `csstype`; resolve it the way `@types/react` itself would. */
const CSSTYPE_DIR = path.dirname(
  realpathSync(createRequire(path.join(REACT_TYPES_DIR, 'package.json')).resolve('csstype/package.json')),
);

/** The only folders the in-memory host may read declaration files from. */
const READABLE_DIRS: readonly string[] = [TS_LIB_DIR, REACT_TYPES_DIR, CSSTYPE_DIR].map((dir) => dir + path.sep);

/** Root file that puts React's UMD global (`React`, `React.JSX`) into the program. */
export const REACT_TYPES_ENTRY = path.join(REACT_TYPES_DIR, 'index.d.ts');

/** Parsed `.d.ts` files from disk, shared across every check in the process. */
const diskSourceFileCache = new Map<string, ts.SourceFile>();

/** Module resolutions from disk declaration files and the virtual files, shared across checks. */
const moduleResolutionCache = new Map<string, ts.ResolvedModuleFull | undefined>();

function isReadableDiskPath(fileName: string): boolean {
  if (!fileName.endsWith('.d.ts')) {
    return false;
  }
  return READABLE_DIRS.some((dir) => fileName.startsWith(dir));
}

function toDiskPath(fileName: string): string {
  return path.isAbsolute(fileName) ? fileName : path.join(TS_LIB_DIR, fileName);
}

function languageVersionKey(languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions): number {
  return typeof languageVersion === 'number' ? languageVersion : languageVersion.languageVersion;
}

function getCachedDiskSourceFile(
  filePath: string,
  languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
): ts.SourceFile | undefined {
  const cacheKey = `${filePath}:${languageVersionKey(languageVersion)}`;
  const cached = diskSourceFileCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  if (!isReadableDiskPath(filePath) || !existsSync(filePath)) {
    return undefined;
  }
  const sourceFile = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), languageVersion, true);
  diskSourceFileCache.set(cacheKey, sourceFile);
  return sourceFile;
}

/**
 * Resolves a module import against the real file system, but only ever to a declaration file in
 * the allowed folders. Imports from a virtual file resolve as if written next to React's own
 * typings, which is how `react/jsx-runtime` (the `react-jsx` transform) and `react` are found.
 */
function resolveModule(
  moduleName: string,
  containingFile: string,
  options: ts.CompilerOptions,
): ts.ResolvedModuleFull | undefined {
  const fromFile = isReadableDiskPath(containingFile) ? containingFile : REACT_TYPES_ENTRY;
  const cacheKey = `${path.dirname(fromFile)}\u0000${moduleName}`;
  if (moduleResolutionCache.has(cacheKey)) {
    return moduleResolutionCache.get(cacheKey);
  }
  const resolved = ts.resolveModuleName(moduleName, fromFile, options, ts.sys).resolvedModule;
  const accepted = resolved && isReadableDiskPath(realpathSync(resolved.resolvedFileName))
    ? { ...resolved, resolvedFileName: realpathSync(resolved.resolvedFileName) }
    : undefined;
  moduleResolutionCache.set(cacheKey, accepted);
  return accepted;
}

/** A file that exists only in memory for one check (contract, component, injected source). */
export interface TsxVirtualFile {
  Text: string;
  ScriptKind: ts.ScriptKind;
}

/**
 * Builds the in-memory compiler host for one check: virtual files (the generated contract, the
 * component, injected sources) plus read-only, cached access to TypeScript's lib files and
 * `@types/react`. Nothing else on disk is visible to the program.
 */
export function CreateTsxCompilerHost(
  virtualFiles: ReadonlyMap<string, TsxVirtualFile>,
  options: ts.CompilerOptions,
): ts.CompilerHost {
  const defaultHost = ts.createCompilerHost(options, true);
  const target = options.target ?? ts.ScriptTarget.ES2022;
  const readText = (fileName: string): string | undefined => {
    const virtual = virtualFiles.get(fileName);
    if (virtual) return virtual.Text;
    const diskPath = toDiskPath(fileName);
    return isReadableDiskPath(diskPath) && existsSync(diskPath) ? readFileSync(diskPath, 'utf8') : undefined;
  };

  return {
    ...defaultHost,
    getSourceFile: (fileName, languageVersion) => {
      const virtual = virtualFiles.get(fileName);
      // The program passes its own CreateSourceFileOptions, so module detection (e.g. a JSX file
      // being a module under the `react-jsx` transform) matches what tsc would decide.
      return virtual
        ? ts.createSourceFile(fileName, virtual.Text, languageVersion ?? target, true, virtual.ScriptKind)
        : getCachedDiskSourceFile(toDiskPath(fileName), languageVersion ?? target);
    },
    getDefaultLibFileName: () => path.join(TS_LIB_DIR, 'lib.es2022.full.d.ts'),
    getDefaultLibLocation: () => TS_LIB_DIR,
    fileExists: (fileName) => virtualFiles.has(fileName) || (isReadableDiskPath(toDiskPath(fileName)) && existsSync(toDiskPath(fileName))),
    readFile: readText,
    resolveModuleNames: (moduleNames, containingFile) =>
      moduleNames.map((name) => resolveModule(name, containingFile, options)),
    writeFile: () => undefined,
    getCurrentDirectory: () => '/virtual',
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };
}
