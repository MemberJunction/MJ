import { createRequire } from 'node:module';
import * as rnStub from './rn-stub.js';

const require = createRequire(import.meta.url);
type LoadedModule = object | string | number | boolean | null | undefined;
const Module = require('node:module') as {
  _load: (request: string, parent: object | null, isMain: boolean) => LoadedModule;
};

const originalLoad = Module._load;
Module._load = function patchedModuleLoad(
  request: string,
  parent: object | null,
  isMain: boolean,
): LoadedModule {
  if (request === 'react-native') {
    return rnStub;
  }
  return originalLoad.call(this, request, parent, isMain);
};
