#!/usr/bin/env node
// Starts Studio in the background, opens the browser and prints the URL. The user never touches a terminal.
// Usage: node studio.mjs <project-folder> [--comp Ad-v-tweet]
// If already running, returns the same URL. Log: <project>/.studio.log · Stop: node studio.mjs <project> --stop
import {spawn, execFileSync} from 'node:child_process';
import {existsSync, openSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';

const dir = resolve(process.argv[2] ?? '.');
const ci = process.argv.indexOf('--comp');
const comp = ci > 0 ? process.argv[ci + 1] : null;
const cli = join(dir, 'node_modules/@remotion/cli/remotion-cli.js');
const pidFile = join(dir, '.studio.pid');
const logFile = join(dir, '.studio.log');
const urlFile = join(dir, '.studio.url');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const open = (url) => { try { execFileSync('open', [url]); } catch {} };

if (process.argv.includes('--stop')) {
	if (existsSync(pidFile)) { try { process.kill(-Number(readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch {} }
	for (const f of [pidFile, urlFile]) rmSync(f, {force: true});
	console.log('✓ Studio stopped');
	process.exit(0);
}
if (!existsSync(cli)) { console.error(`✗ Not a Remotion project or npm install not run: ${dir}`); process.exit(1); }

if (existsSync(pidFile) && existsSync(urlFile) && alive(Number(readFileSync(pidFile, 'utf8')))) {
	const url = readFileSync(urlFile, 'utf8').trim() + (comp ? `/${comp}` : '');
	open(url);
	console.log(`✓ Studio already running: ${url}`);
	process.exit(0);
}

const child = spawn(process.execPath, [cli, 'studio', '--no-open'], {cwd: dir, detached: true, stdio: ['ignore', openSync(logFile, 'w'), openSync(logFile, 'a')]});
child.unref();
writeFileSync(pidFile, String(child.pid));

const t0 = Date.now();
const wait = () => {
	const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
	const m = log.match(/https?:\/\/localhost:\d+/);
	if (m) {
		writeFileSync(urlFile, m[0]);
		const url = m[0] + (comp ? `/${comp}` : '');
		open(url);
		console.log(`✓ Studio started: ${url}`);
		process.exit(0);
	}
	if (!alive(child.pid) || Date.now() - t0 > 90_000) {
		console.error(`✗ Studio did not start. Last log lines:\n${log.split('\n').slice(-15).join('\n')}`);
		process.exit(1);
	}
	setTimeout(wait, 500);
};
wait();
