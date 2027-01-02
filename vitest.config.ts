import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    setupFiles: ['tests/lang-setup.ts'],
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
  },
});
