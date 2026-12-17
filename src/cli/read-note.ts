// `dist/read-note.js`: the Read hook alone (plan baslik-okuma, step 4), loaded by the bin stub (bin.ts) for
// `dreamcontext hook read-note` instead of the whole CLI. It runs before every Read, so it imports only
// the section map: a whole Read of a long brain file gets that file's heading list as context (never a
// block), a ranged Read or any other file gets nothing.
import { runReadNote } from './read-note-run.js';

runReadNote();
