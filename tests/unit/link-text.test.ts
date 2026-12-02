import { describe, it, expect } from 'vitest';
import { linkParts, linkableUrl } from '../../dashboard/src/lib/linkText.js';

describe('linkParts', () => {
  it('turns a markdown link into a link part', () => {
    expect(linkParts('Open [Cloudflare](https://dash.cloudflare.com/profile/api-tokens?name=dc) now')).toEqual([
      { kind: 'text', text: 'Open ' },
      { kind: 'link', text: 'Cloudflare', href: 'https://dash.cloudflare.com/profile/api-tokens?name=dc' },
      { kind: 'text', text: ' now' },
    ]);
  });

  it('links a bare https URL and leaves trailing punctuation as text', () => {
    expect(linkParts('Go to https://example.com/a?b=1&c=2.')).toEqual([
      { kind: 'text', text: 'Go to ' },
      { kind: 'link', text: 'https://example.com/a?b=1&c=2', href: 'https://example.com/a?b=1&c=2' },
      { kind: 'text', text: '.' },
    ]);
  });

  it('links localhost http, but never plain http, javascript: or file:', () => {
    expect(linkParts('http://localhost:5173/x')[0]).toMatchObject({ kind: 'link' });
    expect(linkParts('http://example.com')).toEqual([{ kind: 'text', text: 'http://example.com' }]);
    expect(linkParts('[x](javascript:alert(1))').every((p) => p.kind === 'text')).toBe(true);
    expect(linkParts('[x](file:///etc/passwd)').every((p) => p.kind === 'text')).toBe(true);
    expect(linkParts('[x](http://localhost@evil.com/)').every((p) => p.kind === 'text')).toBe(true);
  });

  it('keeps text with no link as one text part', () => {
    expect(linkParts('nothing here')).toEqual([{ kind: 'text', text: 'nothing here' }]);
    expect(linkParts('')).toEqual([]);
  });

  it('linkableUrl rejects credentials and garbage', () => {
    expect(linkableUrl('https://u:p@a.com')).toBeNull();
    expect(linkableUrl('not a url')).toBeNull();
  });
});
