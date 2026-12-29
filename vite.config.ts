import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// base: './' — относительные пути, чтобы сборка работала на GitHub Pages и в WebView.
// Многостраничная сборка: три отдельные программы + стартовая страница.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    rollupOptions: {
      input: {
        main: new URL('./index.html', import.meta.url).pathname,
        shop: new URL('./shop.html', import.meta.url).pathname,
        seller: new URL('./seller.html', import.meta.url).pathname,
        parviz: new URL('./parviz.html', import.meta.url).pathname,
        privacy: new URL('./privacy.html', import.meta.url).pathname,
        terms: new URL('./terms.html', import.meta.url).pathname,
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true,
  },
})
