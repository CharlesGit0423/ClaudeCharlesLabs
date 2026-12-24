import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 5173, proxy: { '/api': 'http://localhost:3000' } },
  test: {
    root: '.', include: ['server/test/**/*.test.ts'], fileParallelism: false, testTimeout: 20000, hookTimeout: 30000,
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://fwc:fwc@localhost:5432/fwc_test', APP_URL: 'http://localhost:3000', APP_SECRET: 'test', MARKET_DATA: 'none', ANTHROPIC_API_KEY: '', SMTP_URL: '' },
  },
});
