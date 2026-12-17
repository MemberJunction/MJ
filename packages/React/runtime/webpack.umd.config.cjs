const path = require('path');
const TerserPlugin = require('terser-webpack-plugin');

module.exports = {
  entry: './dist/index.js', // Use the compiled TypeScript output
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'runtime.umd.js',
    // WebViews inject one script and have no URL from which to load a provider chunk.
    asyncChunks: false,
    library: 'MJReactRuntime',
    libraryTarget: 'umd',
    globalObject: 'this'
  },
  mode: 'production',
  target: 'web',
  resolve: {
    extensions: ['.js', '.json'],
    fallback: {
      // Browser polyfills for Node.js modules
      "path": require.resolve("path-browserify"),
      "fs": false,
      "crypto": false,
      "stream": false,
      "util": false,
      "buffer": false,
      "process": false
    }
  },
  module: {
    rules: [
      {
        test: /\.js$/,
        // Disable ESM's strict extension requirement for local imports
        resolve: {
          fullySpecified: false
        }
      }
    ]
  },
  externals: {
    // These are expected to be available in the browser environment
    'react': {
      commonjs: 'react',
      commonjs2: 'react',
      amd: 'react',
      root: 'React'
    },
    'react-dom': {
      commonjs: 'react-dom',
      commonjs2: 'react-dom',
      amd: 'react-dom',
      root: 'ReactDOM'
    },
    '@babel/standalone': {
      commonjs: '@babel/standalone',
      commonjs2: '@babel/standalone',
      amd: '@babel/standalone',
      root: 'Babel'
    }
  },
  optimization: {
    // Minified with esbuild while preserving class and function names for MJGlobal.ClassFactory.
    minimize: true,
    minimizer: [
      new TerserPlugin({
        minify: TerserPlugin.esbuildMinify,
        terserOptions: {
          target: 'es2020',
          keepNames: true
        }
      })
    ]
  },
  performance: {
    hints: false,
    maxAssetSize: 500000, // 500kb
    maxEntrypointSize: 500000
  }
};