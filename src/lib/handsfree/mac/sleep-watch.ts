import { spawn } from 'node:child_process';

/**
 * Tells the server the Mac is about to sleep (its lid closed, or Sleep chosen), while there is still
 * a network: what was held for the phone goes out then (`push-notifier.ts`). Nothing in Node hears
 * it, so a small `osascript` listens for AppKit's will-sleep notice, which needs no permission, and
 * keeps the Mac awake until it is answered (macOS allows 30 s, {@link ANSWER_MS} is the cap here).
 * It runs only while something is held, and ends with this process.
 */

const ANSWER_MS = 8_000;

/** Prints one line at will-sleep, then waits for a line back (or for the pipe to close). */
export const SLEEP_WATCH_SCRIPT = `
ObjC.import('AppKit');
ObjC.bindFunction('getppid', ['int', []]);
function say(s) { $.NSFileHandle.fileHandleWithStandardOutput.writeData($(s + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)); }
function run(argv) {
  ObjC.registerSubclass({ name: 'DreamcontextSleepWatch', methods: { 'willSleep:': { types: ['void', ['id']], implementation: function () {
    say('sleep');
    $.NSFileHandle.fileHandleWithStandardInput.availableData;
  } } } });
  var watch = $.DreamcontextSleepWatch.alloc.init;
  var center = $.NSWorkspace.sharedWorkspace.notificationCenter;
  center.addObserverSelectorNameObject(watch, 'willSleep:', $.NSWorkspaceWillSleepNotification, $());
  say('ready');
  if (argv[1] === 'test') center.postNotificationNameObject($.NSWorkspaceWillSleepNotification, $());
  while ($.getppid() === Number(argv[0])) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(5));
}
`;

/** Starts listening; the returned function stops it. `test` plays one will-sleep at once. */
export function watchMacSleep(onSleep: () => Promise<unknown>, test = false): () => void {
  if (process.platform !== 'darwin') return () => {};
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SLEEP_WATCH_SCRIPT, String(process.pid), ...(test ? ['test'] : [])], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.on('error', () => { /* no watch: what is held goes once the Mac wakes */ });
  child.stdin.on('error', () => { /* it ended first */ });
  child.stdout.setEncoding('utf8');
  let buffered = '';
  child.stdout.on('data', (chunk: string) => {
    const lines = (buffered + chunk).split('\n');
    buffered = lines.pop() ?? '';
    if (!lines.includes('sleep')) return;
    let cap: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise((r) => { cap = setTimeout(r, ANSWER_MS); });
    void Promise.race([onSleep().catch(() => undefined), late]).then(() => {
      clearTimeout(cap);
      if (child.stdin.writable) child.stdin.write('ok\n');
    });
  });
  child.unref();
  return () => { child.kill(); };
}
