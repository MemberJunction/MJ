import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  envPrefix: 'VITE_',
  server: {
    port: 4385,
    strictPort: true,
    host: '127.0.0.1',
  },
  preview: {
    port: 4385,
    strictPort: true,
    host: '127.0.0.1',
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2022',
    commonjsOptions: {
      include: [/geo-maps/, /node_modules/],
    },
  },
  optimizeDeps: {
    include: ['react', 'react-dom', '@memberjunction/geo-maps'],
  },
});
