import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/functions/v1/imiisa-api': {
        target: 'https://oygrthqnxgfjcennlrgl.supabase.co',
        changeOrigin: true,
      },
    },
  },
})
