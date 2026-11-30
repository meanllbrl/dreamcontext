/** Node-side tests of the edge folder: source and config rules (G8), the park setup script (G11), the alert check. */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test-node/**/*.test.ts'],
    environment: 'node',
  },
});
