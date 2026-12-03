import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The browser import command (plan chrome-cookie-aktar, C1) is wired end to end and granted ONLY
 * at runtime: a command `generate_handler!` does not list, a permission no toml declares or a
 * grant that does not carry it is a button the page can never use; a static capability carrying
 * it would let a web card's frame on another loopback port call it.
 */
const SHELL = join(__dirname, '..', '..', 'desktop', 'src-tauri');
const read = (p: string) => readFileSync(join(SHELL, p), 'utf8');

describe('browser_import: handler, permission, runtime grant only', () => {
  it('is in generate_handler!', () => {
    const handlers = read('src/lib.rs').match(/generate_handler!\[([\s\S]*?)\]/)?.[1] ?? '';
    expect(handlers).toMatch(/browser_import::browser_import,/);
  });

  it('its permission is declared for exactly this command', () => {
    const text = read('permissions/browser-import.toml');
    const block = text.split('[[permission]]').find((b) => b.includes('identifier = "allow-browser-import"'));
    expect(block).toBeTruthy();
    expect(block).toContain('commands.allow = ["browser_import"]');
  });

  it('the owner capability built at runtime grants it, port-scoped', () => {
    const grant = read('src/owner_key.rs').match(/pub\(crate\) fn grant[\s\S]*?\n}\n/)?.[0] ?? '';
    expect(grant).toContain('.permission("allow-browser-import")');
    expect(grant).toContain('.remote(url)');
  });

  it('no static capability carries it', () => {
    for (const file of readdirSync(join(SHELL, 'capabilities'))) {
      expect(read(`capabilities/${file}`), file).not.toContain('allow-browser-import');
    }
  });

  it('the command admits only project windows on the literal loopback page', () => {
    const src = read('src/browser_import.rs');
    const cmd = src.slice(src.indexOf('pub(crate) async fn browser_import'));
    expect(cmd).toContain('telegram_confirm::caller_label_ok(webview.label())');
    expect(cmd).toContain('owner_key::is_own_server_page(&url, port)');
    expect(cmd).not.toContain('is_owner_window');
  });

  it('the page never receives the key: the command returns only the server answer or a reason', () => {
    const src = read('src/browser_import.rs');
    expect(src).toMatch(/async fn browser_import\([\s\S]*?\) -> Result<Value, String>/);
    expect(src).not.toMatch(/emit\(|eval\(/);
  });
});
