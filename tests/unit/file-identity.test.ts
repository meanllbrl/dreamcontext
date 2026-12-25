import { describe, it, expect } from 'vitest';
import { openToOthers, sameFile, stampDev } from '../../src/lib/file-identity.js';

describe('file identity', () => {
  it('POSIX: the same file is the same dev and ino', () => {
    expect(sameFile({ dev: 1, ino: 7 }, { dev: 1, ino: 7 }, 'darwin')).toBe(true);
    expect(sameFile({ dev: 2, ino: 7 }, { dev: 1, ino: 7 }, 'linux')).toBe(false);
    expect(sameFile({ dev: 1, ino: 8 }, { dev: 1, ino: 7 }, 'darwin')).toBe(false);
  });

  it('Windows: a path stat and a handle stat name the volume differently, so ino decides', () => {
    expect(sameFile({ dev: 0, ino: 7n }, { dev: 3221225472, ino: 7n }, 'win32')).toBe(true);
    expect(sameFile({ dev: 1, ino: 8n }, { dev: 1, ino: 7n }, 'win32')).toBe(false);
  });

  it('a stamp carries the volume only where both stats agree on it', () => {
    expect(stampDev({ dev: 5n, ino: 1n }, 'darwin')).toBe('5');
    expect(stampDev({ dev: 5n, ino: 1n }, 'win32')).toBe('');
  });

  it('openToOthers reads the mode bits on POSIX and never refuses on Windows', () => {
    expect(openToOthers(0o40700, 'darwin')).toBe(false);
    expect(openToOthers(0o40755, 'darwin')).toBe(true);
    expect(openToOthers(0o40666, 'win32')).toBe(false);
  });
});
