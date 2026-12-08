#!/usr/bin/env node
// Pre-flight check for local Remotion rendering (macOS). Usage: node doctor.mjs [project-folder]
// Exit 0 = ready to render, 1 = at least one RED.
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, statfsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import os from 'node:os';

const dir = resolve(process.argv[2] ?? '.');
let red = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const warn = (m) => console.log(`  ⚠ ${m}`);
const bad = (m) => { red++; console.log(`  ✗ ${m}`); };
const run = (cmd, args) => { try { return execFileSync(cmd, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim(); } catch { return null; } };

console.log(`Remotion doctor — ${dir}\n`);

if (process.platform !== 'darwin') warn(`Written for macOS; platform: ${process.platform}`);
if (process.arch === 'x64' && run('sysctl', ['-n', 'sysctl.proc_translated']) === '1') bad('Node runs under Rosetta (x64) — install arm64 Node for Apple Silicon (brew install node@22)');

const major = Number(process.versions.node.split('.')[0]);
if (major < 18) bad(`Node ${process.versions.node} — at least 18 required, LTS (22) recommended`);
else if (major % 2 === 1) warn(`Node ${process.versions.node} is odd-numbered (not LTS) — switch to node@22 if problems appear`);
else ok(`Node ${process.versions.node}`);

const ff = run('ffprobe', ['-version']);
ff ? ok(`ffprobe found (${ff.split('\n')[0].split(' ').slice(0, 3).join(' ')})`) : bad('ffprobe missing — brew install ffmpeg (needed by check-output.mjs)');

const synced = [/OneDrive/i, /Dropbox/i, /Google ?Drive/i, /Mobile Documents/i, /iCloud/i];
if (synced.some((r) => r.test(dir))) bad('Project is in a synced folder (OneDrive/Dropbox/Drive/iCloud) — move it under ~/remotion/');
const icloudDesktop = existsSync(join(os.homedir(), 'Library/Mobile Documents/com~apple~CloudDocs/Desktop'));
if (/\/(Desktop|Documents)(\/|$)/.test(dir) && icloudDesktop) bad('Desktop/Documents are synced with iCloud — the project belongs under ~/remotion/');

try {
	const {bavail, bsize} = statfsSync(dir);
	const gb = (bavail * bsize) / 1e9;
	gb < 10 ? bad(`Free disk ${gb.toFixed(1)} GB — keep at least 10 GB for rendering`) : ok(`Free disk ${gb.toFixed(0)} GB`);
} catch { warn('Could not read free disk space'); }

const pkgPath = join(dir, 'package.json');
if (!existsSync(pkgPath)) {
	warn('No package.json — project not created yet (new-project.mjs)');
} else {
	const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
	const deps = {...pkg.dependencies, ...pkg.devDependencies};
	const rem = Object.entries(deps).filter(([n]) => n === 'remotion' || n.startsWith('@remotion/'));
	if (rem.length === 0) bad('remotion not in package.json');
	const loose = rem.filter(([, v]) => /[\^~*x]/.test(v));
	if (loose.length) bad(`Versions not pinned: ${loose.map(([n, v]) => `${n}@${v}`).join(', ')} — all must be the SAME version without ^`);
	const versions = new Set(rem.map(([, v]) => v.replace(/^[\^~]/, '')));
	if (versions.size > 1) bad(`Remotion packages at different versions: ${[...versions].join(', ')} — npx remotion upgrade`);
	else if (rem.length && !loose.length) ok(`Remotion ${[...versions][0]} (${rem.length} packages, all pinned)`);
	const official = [join(dir, '.claude/skills/remotion-best-practices'), join(os.homedir(), '.claude/skills/remotion-best-practices')];
	official.some(existsSync) ? ok('Official Remotion skills installed') : bad('Official Remotion skills missing — in the project folder: npx skills add remotion-dev/skills');
	if (!existsSync(join(dir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'))) bad('node_modules missing — npm install');
	else {
		const br = process.env.REMOTION_BROWSER_EXECUTABLE;
		if (br) existsSync(br) ? ok('REMOTION_BROWSER_EXECUTABLE set and file exists') : bad(`REMOTION_BROWSER_EXECUTABLE points to a missing file: ${br}`);
		const ensure = run(process.execPath, [join(dir, 'node_modules/@remotion/cli/remotion-cli.js'), 'browser', 'ensure']);
		ensure !== null ? ok('Browser ready (remotion browser ensure)') : bad('Browser could not be prepared — references/troubleshooting.md § "No browser found"');
	}
}

console.log(red ? `\n✗ ${red} problem(s) — fix before rendering.` : '\n✓ Ready to render.');
process.exit(red ? 1 : 0);
