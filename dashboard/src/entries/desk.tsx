/**
 * The desk entry (telefon-kucuk-paket C1, D2): the laptop app, the desktop windows and a touch
 * device on the laptop listener. It imports every part statically and registers it before the
 * first render, so the desk draws exactly as it did before the split: no part ever waits here.
 */
import { markBoot } from '../lib/bootMarks';
import { registerPart } from '../lib/parts';
import { installAppLinkListener } from '../lib/appLink';
import * as chat from '../parts/chat';
import * as shell from '../parts/shell';
import * as windows from '../parts/windows';
import * as deskChrome from '../parts/deskChrome';
import * as threads from '../parts/threads';
import * as insight from '../parts/insight';
import * as appAsk from '../parts/appAsk';
import { boot } from '../boot';

export function start(): Promise<void> {
  markBoot('dc:boot');
  registerPart('chat', chat);
  registerPart('shell', shell);
  registerPart('windows', windows);
  registerPart('deskChrome', deskChrome);
  registerPart('threads', threads);
  registerPart('insight', insight);
  registerPart('appAsk', appAsk);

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

  return boot();
}
