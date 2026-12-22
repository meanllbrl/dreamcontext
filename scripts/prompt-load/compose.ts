/** CLI of compose-turn.ts (vite-node drops the script path from argv, so the library has no main guard). */
import { main } from './compose-turn.js';

main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
