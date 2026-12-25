import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const chrome = readFileSync('dashboard/src/components/layout/WindowChrome.tsx', 'utf-8');

describe('the sidebar button over Threads and the Global team', () => {
  it('is taken by the window there: no project instance is active to hear it', () => {
    expect(chrome).toMatch(/isActive=\{p\.vault === activeVault && !globalShown && !threadsShown\}/);
    expect(chrome).toMatch(/if \(globalShownRef\.current \|\| threadsShownRef\.current\) onDrawerToggleRef\.current\(\);\s*else setDrawerToggleNonce/);
  });

  it('the button and the key go through the one press', () => {
    expect(chrome).toMatch(/onToggleDrawer=\{pressSidebar\}/);
    expect(chrome).toMatch(/stampInput\(\);\s*pressSidebar\(\);/);
  });
});
