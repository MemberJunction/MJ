const path = require('node:path');

// Resolve babel-preset-expo via `expo` so strict pnpm isolation never breaks
// Xcode or Gradle native build phases (e.g. `expo-updates` manifest bundling).
const expoDir = path.dirname(require.resolve('expo/package.json', { paths: [__dirname] }));
const babelPresetExpo = require.resolve('babel-preset-expo', { paths: [__dirname, expoDir] });

module.exports = function (api) {
  api.cache(true);
  return {
    presets: [babelPresetExpo],
  };
};
