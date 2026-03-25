import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './', // Use relative paths for GitHub Pages sub-directories
  // Avoid Vite pre-bundling server-side Pyodide packages
  optimizeDeps: {
    exclude: ['pyodide']
  },
  build: {
    outDir: 'docs', // Change the output directory to 'docs'
  },
})
