import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: [
      'tests/setup/asyncStorageMock.ts',
      'tests/setup/secureStoreMock.ts',
      'tests/setup/i18nTestSetup.ts',
    ],
  },
});
