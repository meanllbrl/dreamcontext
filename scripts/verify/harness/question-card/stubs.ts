/**
 * Runs before any dashboard module (question card harness): the theme from `?theme=`, and every
 * `/api/` call answered with an empty JSON (the card reads nothing it needs from the server).
 */
const params = new URLSearchParams(location.search);
localStorage.setItem('dreamcontext-theme', params.get('theme') === 'dark' ? 'dark' : 'light');

const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (!path.startsWith('/api/')) return realFetch(input, init);
  return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
}) as typeof window.fetch;
