/**
 * The plain line a dreamcontext command adds when Codex's sandbox refused it (a write or a
 * loopback connect ended in EPERM / EACCES / EROFS): what to do, in words any model acts on, so a
 * refused command never ends in silence or as a misleading "busy". Empty outside Codex's sandbox.
 */
const REFUSED = new Set(['EPERM', 'EACCES', 'EROFS']);

export function sandboxRefusalHint(err: unknown, env: NodeJS.ProcessEnv = process.env): string {
  if (!env.CODEX_SANDBOX) return '';
  const code = (err as { code?: unknown } | null)?.code;
  const text = err instanceof Error ? err.message : String(err ?? '');
  if (!(typeof code === 'string' && REFUSED.has(code)) && !/\b(?:EPERM|EACCES|EROFS)\b/.test(text)) return '';
  return '\nCodex\'s sandbox refused this command. Run it again with escalated permissions (outside the sandbox).';
}
