/** The apex page of the zone: what the domain is, and where to report abuse. Static, no script. */
export function apexPage(zone: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${zone}</title>
<style>body{font:16px/1.55 -apple-system,system-ui,sans-serif;max-width:36rem;margin:12vh auto;padding:0 1.25rem;color:#1d1b26}h1{font-size:1.4rem}a{color:#6d4fd8}</style>
</head><body>
<h1>${zone}</h1>
<p>Each address under ${zone} belongs to one person's own computer running dreamcontext. It is open only while that person turns hands-free on, and only their paired phone can sign in.</p>
<p>No content is hosted here: every address is served by the owner's computer.</p>
<p>To report abuse on an address, write to <a href="mailto:abuse@${zone}">abuse@${zone}</a> with the full address.</p>
</body></html>`;
}
