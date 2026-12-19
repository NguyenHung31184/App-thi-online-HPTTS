import { defineConfig } from 'vitest/config'

// Database tests use an isolated PGlite instance; no production credentials are needed.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'server/**/*.test.ts', 'tests/**/*.test.ts'],
    hookTimeout: 30000,
    // Some application tests import modules that create the Supabase client at load time. Give it a placeholder
    // address so the import works without .env; tests never send a request to it.
    env: { VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: 'test-anon-key' },
  },
})
