#!/usr/bin/env node
// Creates a new Remotion project from the template and installs ALL Remotion packages at one exact version.
// Usage: node new-project.mjs <project-name> [--version 4.0.xxx]
// The project is created under ~/remotion/<project-name> (outside synced folders).
import {cpSync, existsSync, mkdirSync, renameSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import os from 'node:os';

const name = process.argv[2];
if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
	console.error('Usage: node new-project.mjs <lower-case-dashed-name> [--version 4.0.xxx]');
	process.exit(1);
}
const vIdx = process.argv.indexOf('--version');
const npm = (args) => execFileSync('npm', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']}).trim();
const version = vIdx > 0 ? process.argv[vIdx + 1] : npm(['view', 'remotion', 'version']);

const root = join(os.homedir(), 'remotion');
const dest = join(root, name);
if (existsSync(dest)) { console.error(`Already exists: ${dest}`); process.exit(1); }
mkdirSync(root, {recursive: true});

const template = join(dirname(fileURLToPath(import.meta.url)), '..', 'template');
cpSync(template, dest, {recursive: true});
renameSync(join(dest, 'gitignore.txt'), join(dest, '.gitignore'));

writeFileSync(join(dest, 'package.json'), JSON.stringify({
	name, version: '1.0.0', private: true, type: 'module',
	scripts: {studio: 'remotion studio'},
}, null, 2) + '\n');

console.log(`Installing Remotion ${version} → ${dest}`);
const pkgs = ['remotion', '@remotion/cli', '@remotion/media', '@remotion/google-fonts', '@remotion/captions', '@remotion/layout-utils', '@remotion/transitions', '@remotion/install-whisper-cpp'].map((p) => `${p}@${version}`);
execFileSync('npm', ['install', '--save-exact', ...pkgs, 'react@19', 'react-dom@19'], {cwd: dest, stdio: 'inherit'});
execFileSync('npm', ['install', '--save-exact', '--save-dev', 'typescript', '@types/react'], {cwd: dest, stdio: 'inherit'});
// For Studio's Props form (zColor, zTextarea). `remotion add` picks the zod version compatible with Remotion.
execFileSync(process.execPath, [join(dest, 'node_modules/@remotion/cli/remotion-cli.js'), 'add', 'zod', '@remotion/zod-types'], {cwd: dest, stdio: 'inherit'});
// Official Remotion agent skills (the single source of truth for the API) into the project's .claude/skills/.
try {
	execFileSync('npx', ['-y', 'skills', 'add', 'remotion-dev/skills', '--yes', '--agent', 'claude-code'], {cwd: dest, stdio: 'inherit'});
} catch {
	console.warn('⚠ Official Remotion skills could not be installed — in the project folder run: npx skills add remotion-dev/skills');
}
console.log(`\n✓ Ready: ${dest}\n  Start the agent FROM this folder. Preview: npx remotion studio`);
