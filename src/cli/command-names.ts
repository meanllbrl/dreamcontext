/**
 * Every top-level command name and alias, as plain words. The same names are the keys of
 * `lazy-program.ts`'s loaders; that module names every command module, so the prompt hook reads the words
 * here instead of pulling the whole CLI into its import closure. Drift test: tests/unit/lazy-program.test.ts.
 */
export const TOP_LEVEL_COMMANDS: readonly string[] = [
  'setup', 'init', 'core', 'features', 'knowledge', 'patterns', 'learn', 'models', 'openrouter', 'tasks',
  'whiteboard', 'design', 'studio', 'roadmap', 'lab', 'theses', 'install-skill', 'install-instructions', 'install-claude-md', 'update',
  'upgrade', 'app', 'assistant', 'window', 'present', 'report', 'voice', 'super', 'threads', 'snapshot',
  'sleep', 'recall', 'hook', 'doctor', 'dashboard', 'bookmark', 'automations', 'agents', 'trigger', 'transcript',
  'history', 'goal-live', 'plan', 'builder', 'ci', 'ops', 'shots', 'browser', 'reflect', 'council',
  'marketing', 'mk', 'memory', 'guide', 'media', 'changelog', 'embed', 'taxonomy', 'vaults', 'tmp',
  'connect', 'disconnect', 'connections', 'peer', 'ask', 'federation', 'config', 'eco', 'people', 'feedback',
  'migrations', 'brain', 'link', 'links', 'unlink', 'notify', 'apps', 'handsfree', 'shares', 't3-chat',
  't3-run', 't3-account', 'mcp', 'install',
];
