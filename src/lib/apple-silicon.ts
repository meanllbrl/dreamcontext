// Is this Mac's HARDWARE Apple Silicon? The Mac app ships for Apple Silicon only, so whatever picks
// the app (the npm bridge's move note, `dreamcontext app install`'s asset) asks the hardware, not
// this process: an x64 Node under Rosetta (an Intel Homebrew carried over by Migration Assistant)
// reports process.arch 'x64' on an Apple Silicon Mac. install.sh asks the same question with the
// same sysctl (is_apple_silicon_mac). Never throws: any doubt is "no".
import { spawnSync } from 'node:child_process';

/** `sysctl -n hw.optional.arm64` is 1 on Apple Silicon, also from a translated process. */
export function macHardwareIsArm64(): boolean {
  try {
    const r = spawnSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf-8', timeout: 2000 });
    return r.status === 0 && String(r.stdout).trim() === '1';
  } catch {
    return false;
  }
}

/**
 * True on an Apple Silicon Mac. The probe runs only for a darwin x64 process (the one case
 * process.arch cannot answer), so an arm64 Node and every other platform pay nothing.
 */
export function isAppleSiliconMac(
  platform: string = process.platform,
  arch: string = process.arch,
  hwArm64: () => boolean = macHardwareIsArm64,
): boolean {
  if (platform !== 'darwin') return false;
  if (arch === 'arm64') return true;
  return arch === 'x64' && hwArm64();
}
