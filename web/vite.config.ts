import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// /api goes to HAProxy (port 8080) in front of the two API instances; TWOLEAF_API overrides it in dev.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: { '/api': process.env.TWOLEAF_API ?? 'http://127.0.0.1:8080' } },
})
