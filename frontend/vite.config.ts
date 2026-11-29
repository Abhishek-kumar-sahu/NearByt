import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  server: {
    host: true,
    allowedHosts: true,
    hmr: {
      clientPort: 443,
    },
    // Dev convenience: same-origin /api calls proxied to FastAPI.
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/rtc': {
        target: 'http://127.0.0.1:7880',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: true,
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/rtc': {
        target: 'http://127.0.0.1:7880',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  worker: { format: 'es' },
  build: {
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/livekit-client') || id.includes('node_modules/@livekit')) return 'livekit'
          if (id.includes('node_modules/framer-motion') || id.includes('node_modules/lucide-react')) return 'ui-vendor'
        },
      },
    },
  },
})
