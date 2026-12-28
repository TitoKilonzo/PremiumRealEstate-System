import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    // esbuild 0.28 cannot lower destructuring for Safari 14.0.
    // Safari 14.1 supports the required syntax and avoids the transpilation failure.
    target: ['chrome87', 'edge88', 'es2020', 'firefox78', 'safari14.1'],
  },
});
