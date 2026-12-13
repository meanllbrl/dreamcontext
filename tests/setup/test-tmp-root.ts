// Each worker's temp folder is the run's marked root (tests/setup/test-tmp-root.global.ts). Runs
// first among the setup files: they make temp folders too.
import { inject } from 'vitest';
import { pointTmpAt } from './test-tmp-root.global.js';

const root = inject('dcTestTmpRoot');
if (root) pointTmpAt(root);
