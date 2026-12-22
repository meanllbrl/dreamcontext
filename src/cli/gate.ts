// `dist/gate.js`: the PreToolUse gate on its own, loaded by the bin stub (bin.ts) instead of the
// whole CLI when the start is `hook pre-tool-use` (gate-args.ts).
//
// Why (measured 5 Dec 2026): the gate runs before every Bash, Edit/Write, Agent and MCP call, and
// Claude Code lets the call through UNCHECKED when the hook passes its timeout. In 14 days it was
// cut 1,055 times on one Mac, so the home-folder wipe guard, the heavy-step lock and the
// member-file guard did not run on those calls. Most of a gate start was Node parsing the 16 MB CLI
// bundle: on a Node without the compile cache (Node 20 has no `module.enableCompileCache`) every
// start parses it again, and on a loaded machine that alone passed 5 s. This bundle holds only the
// gate's own graph (src/cli/hooks/pre-tool-use.ts), so a start parses a small fraction of it on
// any Node.
//
// The answer is the same as `dreamcontext hook pre-tool-use` through the full CLI, byte for byte:
// the same function runs, with the same `--format` handling as hook.ts's preAction.
import './hide-windows.js';
import '../lib/frontmatter-cache.js';
import { gateStart } from './gate-args.js';
import { beginHookFormat, runPreToolUse } from './hooks/pre-tool-use.js';

beginHookFormat('pre-tool-use', gateStart(process.argv.slice(2))?.format);
runPreToolUse();
