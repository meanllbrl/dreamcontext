/**
 * The words hands-free says to the OWNER on the Mac (its banners) and in the terminal's two
 * status lines, in Turkish and English side by side. Which he reads: `macOwnerLang()`.
 */
import { join } from 'node:path';
import { anyOwnerLang } from '../../super/owner-lang.js';
import { both } from '../../telegram/both.js';
import type { RoomLang } from '../../telegram/room-lines.js';
import { listVaults } from '../../vaults.js';

/** His language where no single Super answers for a line: any project of his that knows it, else
 *  his own rule, else English. */
export function macOwnerLang(): RoomLang {
  let places: { root: string; id: 'main' }[] = [];
  try { places = listVaults().map((v) => ({ root: join(v.path, '_dream_context'), id: 'main' as const })); } catch { /* no list: his rule alone */ }
  return anyOwnerLang(places);
}

export const HF_MAC = both({
  tr: {
    signedInTitle: 'Hands-free: bir telefon giriş yaptı',
    signedIn: (label: string) => `${label} bu Mac'e giriş yaptı. Sen değil misin? Hands-free'yi aç ve "Sign all out"a bas.`,
    cloudflareTitle: "Hands-free: Cloudflare'e giriş yap",
    cloudflare: "Tarayıcında Cloudflare açıldı; bu Mac'i yetkilendirmek için alan adını seç.",
    newAddressTitle: 'Hands-free: yeni adres',
    newAddress: "Tünel yeniden başladı. Telefonu yeniden giriş yaptırmak için Mac'teki yeni QR'ı göster.",
    linkLostTitle: 'Telefon bağlantısı koptu',
    linkLost: "dreamcontext kendiliğinden yeniden bağlanmayı deniyor; durum Mac'teki Eller serbest panelinde.",
    addressBackTitle: 'Hands-free: kalıcı adres geri geldi',
    addressBack: (host: string) => `${host} yeniden çalışıyor. Geçici adres kapandı.`,
    oldSleepTitle: 'Hands-free: eski uyku ayarları geri getirilmedi',
    oldSleepCorrupt: 'Mac modunun daha önceki bir kapanışından dreamcontext\'in okuyamadığı güç ayarları kalmış, bu yüzden hiçbiri geri getirilmedi.',
    oldSleepStale: (on: string) => `Mac modunun daha önceki bir kapanışı bu Mac'in güç ayarlarını geri getirememiş; üstünden bir haftadan fazla geçtiği için (${on}) şimdi de getirilmedi.`,
    powerByHand: 'Bu Mac kapağı kapalıyken uyumuyorsa Terminal\'de "sudo pmset -a disablesleep 0" çalıştır ve Düşük Güç Modu\'nu Sistem Ayarları > Pil\'den eski haline getir.',
    batteryTitle: 'Hands-free: pil az',
    battery: (percent: string) => `Pil %${percent}. Kapağı kapanınca bu Mac yeniden uyuyabilir.`,
    notResumedTitle: 'Eller serbest yeniden açılmadı',
    notResumed: "Telefonun artık Eller serbest olmadan da bağlanır. Kapağı kapatacaksan Mac'te Eller serbest'i aç.",
    endedTitle: 'Hands-free kapandı',
    closedWhileOn: 'Mac modu açıkken dreamcontext kapandı.',
    keptSignedOut: 'yalnız bu oturum için eşlenen telefonların oturumu kapatıldı (kurulu uygulama eşli kalır)',
    allSignedOut: 'bütün telefonların oturumu kapatıldı',
    notSignedOut: "telefonların oturumu kapatılamadı: bu Mac'te Hands-free'yi açıp Revoke all'a bas",
    sleepAllowed: 'uyku yeniden serbest',
    sleepNotAllowed: 'uyku henüz serbest bırakılamadı: dreamcontext bir sonraki açılışında yeniden dener',
    and: ' ve ',
    but: ' Ama ',
    didNotReturnTitle: 'Hands-free geri gelmedi',
    didNotReturn: "dreamcontext kapandığında Mac modu açıktı ve yeniden başlatılamadı. Bu Mac'te Hands-free'de Start'a bas.",
    phoneOff: 'Telefon: bağlı değil',
    phoneUp: (host: string) => `Telefon: bağlı${host ? ` (${host})` : ''}`,
    phoneStarting: 'Telefon: bağlanıyor',
    phoneDown: (why: string) => `Telefon: bağlanamıyor${why ? ` (${why})` : ''}`,
    handsfree: (word: string) => `Eller serbest: ${word}`,
    on: 'açık',
    off: 'kapalı',
    starting: 'açılıyor',
    stopping: 'kapanıyor',
  },
  en: {
    signedInTitle: 'Hands-free: a phone signed in',
    signedIn: (label: string) => `${label} signed in to this Mac. Not you? Open Hands-free and press "Sign all out".`,
    cloudflareTitle: 'Hands-free: sign in to Cloudflare',
    cloudflare: 'Your browser opened Cloudflare; pick the domain to authorise this Mac.',
    newAddressTitle: 'Hands-free: new address',
    newAddress: 'The tunnel restarted. Show the new QR on your Mac to sign the phone in again.',
    linkLostTitle: 'The phone connection dropped',
    linkLost: 'dreamcontext is trying to reconnect by itself; the status is in the Hands-free panel on the Mac.',
    addressBackTitle: 'Hands-free: permanent address back',
    addressBack: (host: string) => `${host} works again. The temporary address is closed.`,
    oldSleepTitle: 'Hands-free: old sleep settings not restored',
    oldSleepCorrupt: 'An earlier Mac mode end left power settings dreamcontext could not read, so nothing was restored.',
    oldSleepStale: (on: string) => `An earlier Mac mode end could not restore this Mac's power settings, and that was over a week ago (${on}), so they were not restored now.`,
    powerByHand: 'If this Mac does not sleep with its lid closed, run "sudo pmset -a disablesleep 0" in Terminal, and set Low Power Mode back in System Settings > Battery.',
    batteryTitle: 'Hands-free: battery low',
    battery: (percent: string) => `Battery at ${percent}%. This Mac may sleep again when its lid is closed.`,
    notResumedTitle: 'Hands-free was not turned back on',
    notResumed: 'Your phone now connects without hands-free too. If you are going to close the lid, turn hands-free on on the Mac.',
    endedTitle: 'Hands-free ended',
    closedWhileOn: 'dreamcontext closed while Mac mode was on.',
    keptSignedOut: 'phones paired for this session only are signed out (the installed app stays paired)',
    allSignedOut: 'every phone is signed out',
    notSignedOut: 'the phones could not be signed out: open Hands-free on this Mac and press Revoke all',
    sleepAllowed: 'sleep is allowed again',
    sleepNotAllowed: 'sleep could not be allowed again yet: dreamcontext retries the next time it starts',
    and: ' and ',
    but: ' But ',
    didNotReturnTitle: 'Hands-free did not come back',
    didNotReturn: 'Mac mode was on when dreamcontext quit, and it could not start again. Press Start in Hands-free on this Mac.',
    phoneOff: 'Phone: not connected',
    phoneUp: (host: string) => `Phone: connected${host ? ` (${host})` : ''}`,
    phoneStarting: 'Phone: connecting',
    phoneDown: (why: string) => `Phone: can't connect${why ? ` (${why})` : ''}`,
    handsfree: (word: string) => `Hands-free: ${word}`,
    on: 'on',
    off: 'off',
    starting: 'starting',
    stopping: 'stopping',
  },
});
