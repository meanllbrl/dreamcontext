/**
 * The desk entry (telefon-kucuk-paket C1, D2): the laptop app, the desktop windows and a touch
 * device on the laptop listener. It loads every part and registers it before the first render, so
 * the desk draws exactly as it did before the split: no part ever waits there.
 *
 * The parts are loaded with the registry's own dynamic imports, never imported statically here: a
 * static import would let the bundler fold every part into this entry's chunk, and the phone's
 * first tap on a part would then fetch the whole desk.
 */
import { markBoot } from '../lib/bootMarks';
import { PART_NAMES, loadPart } from '../lib/parts';
import { installAppLinkListener } from '../lib/appLink';
import { boot } from '../boot';
import { announcePage } from '../lib/voice/nativeMic';

export function start(): Promise<void> {
  markBoot('dc:boot');

  // A recording the page before this one left running is closed and kept, whatever screen this is.
  void announcePage();

  // `dreamcontext://` links (a clicked banner). Only the launcher and project windows act on
  // them — the installer checks the label — and it takes whatever the shell parked on a cold
  // launch, which is why it runs at boot rather than inside any one surface's mount.
  installAppLinkListener();

  // Inside the desktop shell the window uses the macOS "overlay" title-bar style:
  // the native title bar is transparent and the traffic-light buttons float over
  // our own header. Flag the document so the header can reserve room for them.
  // Windows/Linux keep the native title bar: no traffic lights, so `tauri-native-frame`
  // lets a header drop the gap it reserves for them.
  const isTauri = !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  if (isTauri && navigator.platform.toLowerCase().includes('mac')) {
    document.documentElement.classList.add('tauri-overlay');
  } else if (isTauri) {
    document.documentElement.classList.add('tauri-native-frame');
  }

  // Every part is here (and registered by loadPart) before the first render.
  return boot(() => Promise.all(PART_NAMES.map((n) => loadPart(n))));
}
