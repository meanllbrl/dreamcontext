/** CLI of owner-turn-replay.ts (vite-node drops the script path from argv, so the library has no main guard). */
import { main } from './owner-turn-replay.js';

main(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
