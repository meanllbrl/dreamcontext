import { execFile } from 'node:child_process';
import { freemem, homedir } from 'node:os';
import { FREE_GB_PER_SLOT, HEAVY_SLOT_FLOOR, clampHeavyLimit, heavySlotDir, heavySlotsHeld, machineLoad, machineStepLimit, type LimitReading, type MachineLoad, type MachineRoom } from './builder-tools.js';
import { HEAT_HOT, type MacThermalState } from './handsfree/mac/contract.js';
import { readMacState } from './handsfree/mac/session.js';
import { readThermalState } from './handsfree/mac/thermal.js';

/**
 * The machine's real signals and its heavy steps (owner, 2026-10-24, 2026-11-01: speed wins).
 * Every repo together runs at most this many heavy steps (`builder heavy` / `builder test`):
 *   calm       the machine's own room ({@link machineStepLimit}: cores, total and free memory; 2-4 on
 *              an 8-core 16 GB Mac, up to 16 on a big one), plus the fast line's own 2 slots;
 *   busy       1-minute load past the cores: at most 2 (and the fast line's 2);
 *   saturated  load past twice the cores: 1 (owner, 2026-11-21: load 124, six steps at once);
 *   tight      macOS warns about memory AND no room for one more step is left without swapping
 *              ({@link memoryTight}): 1 heavy step, light ones go on (2026-12-24: the app froze);
 *   heat, memory  `thermalState` serious or critical, or critical memory pressure: the HARD STOP,
 *              one step for the whole machine, light steps included, running ones counted
 *              (owner, 2026-11-29).
 * High swap alone lowers nothing. Every mode, hands-free on or off: Bag mode alone does not lower
 * it. Children are never limited by this, only heavy steps, and a running step is never stopped.
 * (2026-12-05, slowness audit: the fixed cap of 2 and "busy load -> 1" made the line 38 % of a
 * simple job's time; both are gone, the hard stops are unchanged.)
 */

/** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical. */
const MEMORY_PRESSURE_WARN = 2;
const MEMORY_PRESSURE_CRITICAL = 4;

export { HEAT_HOT };

export function isHot(level: MacThermalState | null | undefined): boolean {
  return level != null && (HEAT_HOT as readonly string[]).includes(level);
}

/**
 * Available memory from a `vm_stat` sample: free + inactive + purgeable + speculative pages
 * times the page size the header names. Null when the sample is not one.
 */
export function parseVmStat(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text);
  if (!size) return null;
  const pages = (label: string): number => {
    const m = new RegExp(`^Pages ${label}:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text);
    return m ? Number(m[1]) : 0;
  };
  const total = pages('free') + pages('inactive') + pages('purgeable') + pages('speculative');
  return total * Number(size[1]);
}

/**
 * Memory macOS can hand out WITHOUT swapping, from a `vm_stat` sample: free + purgeable +
 * file-backed pages. {@link parseVmStat} also counts inactive app memory, which only comes free by
 * going to swap, so it read 4-5 GB on 2026-12-24 with swap 95 % full. Null when not a sample.
 */
export function parseReclaimable(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text);
  const pages = (label: string): number | null => {
    const m = new RegExp(`^${label}:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const free = pages('Pages free');
  const file = pages('File-backed pages');
  if (!size || free === null || file === null) return null;
  return (free + file + (pages('Pages purgeable') ?? 0)) * Number(size[1]);
}

/** Both must hold: the kernel's own warning (a full swap alone is no sign), and less room than one step takes. */
export function memoryTight(pressure: number | null, reclaimableGb: number | null): boolean {
  return pressure !== null && pressure >= MEMORY_PRESSURE_WARN && reclaimableGb !== null && reclaimableGb < FREE_GB_PER_SLOT;
}

type LoadLevel = Pick<MachineLoad, 'busy' | 'saturated'>;
const CALM_LOAD: LoadLevel = { busy: false, saturated: false };

/** The heavy limit at this reading, with its cause. `load` defaults to calm: never a live read here. */
export function heavyLimitReading(level: MacThermalState | null, memoryCritical = false, slots: number = machineStepLimit(), load: LoadLevel = CALM_LOAD, tight = false): LimitReading {
  if (level === 'critical' || isHot(level)) return { limit: 1, why: 'heat' };
  if (memoryCritical) return { limit: 1, why: 'memory' };
  if (load.saturated) return { limit: 1, why: 'saturated' };
  if (tight) return { limit: 1, why: 'tight' };
  const room = clampHeavyLimit(slots);
  if (load.busy) return { limit: Math.min(room, HEAVY_SLOT_FLOOR), why: 'busy' };
  return { limit: room, why: 'calm' };
}

/** How many heavy steps the machine runs at once at this reading. */
export function heavyLimitFor(level: MacThermalState | null, memoryCritical = false, slots: number = machineStepLimit(), load: LoadLevel = CALM_LOAD): number {
  return heavyLimitReading(level, memoryCritical, slots, load).limit;
}

interface Memory { availGb: number | null; reclaimableGb: number | null }

/** Free memory the way `capacity.ts` counts it, and what is free without swapping (macOS only), in GB; null when it cannot be read. */
async function readMemory(vmStat?: () => Promise<string>): Promise<Memory> {
  if (!vmStat && process.env.VITEST) return { availGb: null, reclaimableGb: null };
  if (!vmStat && process.platform !== 'darwin') return { availGb: freemem() / 1024 ** 3, reclaimableGb: null };
  const read = vmStat ?? (() => new Promise<string>((done, fail) => {
    execFile('/usr/bin/vm_stat', { timeout: 2000 }, (err, out) => { if (err) fail(err); else done(String(out)); });
  }));
  let sample: string;
  try { sample = await read(); } catch { return { availGb: null, reclaimableGb: null }; }
  const gb = (bytes: number | null): number | null => (bytes === null ? null : bytes / 1024 ** 3);
  return { availGb: gb(parseVmStat(sample)), reclaimableGb: gb(parseReclaimable(sample)) };
}

/**
 * macOS's memory pressure level right now. Asks the kernel, not swap or free memory: swap sat 89 %
 * full on 2026-11-01 with the kernel saying only "warn". Null off macOS, under vitest unless a
 * reader is injected, and on any doubt: a failed probe never slows a check.
 */
export async function readMemoryPressure(deps: { platform?: NodeJS.Platform; read?: () => Promise<string> } = {}): Promise<number | null> {
  if ((deps.platform ?? process.platform) !== 'darwin') return null;
  if (!deps.read && process.env.VITEST) return null;
  const read = deps.read ?? (() => new Promise<string>((done, fail) => {
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 }, (err, out) => { if (err) fail(err); else done(String(out)); });
  }));
  try {
    const n = Number((await read()).trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

/** Is it critical? False on any doubt. */
export async function readMemoryCritical(deps: { platform?: NodeJS.Platform; read?: () => Promise<string> } = {}): Promise<boolean> {
  return (await readMemoryPressure(deps)) === MEMORY_PRESSURE_CRITICAL;
}

/**
 * May LIGHT steps (the fast line) go on beside a heavy limit of 1? Yes unless a hard stop holds it
 * there (serious or critical heat, critical memory pressure: owner, 2026-11-29). Only asked for a
 * bare-number limit reader; the default reader's {@link LimitReading} says it itself. False under
 * vitest unless a reader is injected, and on any doubt.
 */
export async function lightStepsAllowed(deps: { level?: () => Promise<MacThermalState | null>; memoryCritical?: () => Promise<boolean> } = {}): Promise<boolean> {
  if (!deps.level && !deps.memoryCritical && process.env.VITEST) return false;
  try {
    const [level, mem] = await Promise.all([
      deps.level ? deps.level() : readHeatLevel(),
      deps.memoryCritical ? deps.memoryCritical() : readMemoryCritical(),
    ]);
    return !(level === 'critical' || mem || isHot(level));
  } catch { return false; }
}

/** A limit as the lock may use it: an integer in [1, HEAVY_SLOT_CAP]; junk reads as the machine's own. */
export const clampLimit = clampHeavyLimit;

/**
 * macOS's thermal state, or null off macOS (no spawn) and under vitest unless a reader is
 * injected (a test never runs osascript). Never throws.
 */
export async function readHeatLevel(deps: { platform?: NodeJS.Platform; read?: () => Promise<MacThermalState | null> } = {}): Promise<MacThermalState | null> {
  if ((deps.platform ?? process.platform) !== 'darwin') return null;
  if (!deps.read && process.env.VITEST) return null;
  try { return await (deps.read ?? (() => readThermalState()))(); } catch { return null; }
}

/** Tests hand in the memory readings (and the load and cores beside them), never a full machine. */
export interface HeavyLimitDeps { pressure?: () => Promise<number | null>; vmStat?: () => Promise<string>; load?: LoadLevel; room?: Pick<MachineRoom, 'cores' | 'totalGb'> }

/** The heavy-step limit at the current reading, with its cause (what `builder heavy` / `builder test` use). */
export async function readHeavyLimit(deps: HeavyLimitDeps = {}): Promise<LimitReading> {
  const [level, pressure, mem] = await Promise.all([
    readHeatLevel(), deps.pressure ? deps.pressure() : readMemoryPressure(), readMemory(deps.vmStat),
  ]);
  const slots = machineStepLimit({ ...deps.room, availGb: mem.availGb, held: heavySlotsHeld(heavySlotDir()) });
  return heavyLimitReading(level, pressure === MEMORY_PRESSURE_CRITICAL, slots, deps.load ?? machineLoad(), memoryTight(pressure, mem.reclaimableGb));
}

/** The heavy-step limit at the current reading. */
export async function currentHeavyLimit(): Promise<number> {
  return (await readHeavyLimit()).limit;
}

/**
 * Is hands-free Mac mode on in Bag mode right now? Read from its state file, alive server pid
 * only. Information only: a reused pid can read true. Never throws.
 */
export function readBagMode(home: string = homedir(), isAlive: (pid: number) => boolean = pidAlive): boolean {
  try {
    const s = readMacState(home);
    if (!s || s.bagMode !== true) return false;
    return Number.isInteger(s.serverPid) && s.serverPid > 1 && isAlive(s.serverPid);
  } catch {
    return false;
  }
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException)?.code === 'EPERM'; }
}
