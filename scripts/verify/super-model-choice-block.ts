// The tools block a (fake) Mac renders, from this tree's source: super-model-choice.mjs runs it with
// vite-node and HOME set to its scratch HOME, so the cells and the token count are this build's.
import { liveToolsBlock } from '../../src/lib/super/tools-block.js';

process.stdout.write(liveToolsBlock({ home: process.env.HOME }));
