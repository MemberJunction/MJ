---
"@memberjunction/react-runtime": patch
---

Switch `webpack.umd.config.cjs` from IE 11 `babel-loader` and default Terser minification to `TerserPlugin.esbuildMinify` (`target: 'es2020'`, `keepNames: true`), cutting UMD bundle compile time from minutes to seconds while preserving `MJGlobal.ClassFactory` class names.
