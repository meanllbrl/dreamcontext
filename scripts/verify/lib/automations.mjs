/**
 * `dreamcontext automations create <slug>` without `--agent` now refuses unless it says it makes a NEW
 * AI Team member. Several checks need exactly that legacy shape (a routine that carries its own face),
 * so the one place that knows it lives here: pass the CLI args through this and a bare create gets
 * `--new-member`; anything else (post, propose, approve, a create with --agent) is returned unchanged.
 */
export function withNewMember(args) {
  if (args[0] !== 'automations' || args[1] !== 'create') return args;
  if (args.includes('--agent') || args.includes('--new-member')) return args;
  return [...args, '--new-member'];
}
