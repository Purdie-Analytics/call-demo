import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The "Ask your data" API (server/index.js) runs on 8787; `npm run dev:all` starts both.
const api = { '/api': 'http://localhost:8787' }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: { proxy: api },
  preview: { proxy: api },
})
