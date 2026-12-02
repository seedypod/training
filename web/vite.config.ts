import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// `pnpm dev` serves the UI on 5173 against Research's API on 8765 (`uv run --locked python -m research`).
const api = process.env.RESEARCH_API ?? 'http://127.0.0.1:8765'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: { '/api': api, '/img': api } },
  build: { outDir: 'dist', emptyOutDir: true },
})
