/**
 * An app request card in the owner's language, for a surface that draws the plan's own words
 * (Telegram). The plan is written once, in Turkish, and hashed (app-plan.ts): it never changes
 * here, only what is shown does. The Mac's chat card has its own words (`appreq.*`).
 *
 * Only the server's words are translated, each under the label it belongs to; what an agent or
 * another person wrote (a note, a file, a name, a setting's value) stays exactly as it is.
 */
import type { AppCardLine, AppCardView } from '../../assistant/proposals.js';
import type { RoomLang } from '../../telegram/room-lines.js';

const TITLES: Readonly<Record<string, string>> = {
  'Herkese açık yayınla': 'Publish publicly',
  'Yayınla': 'Publish',
  'Yeni sürümü yayınla': 'Publish the new version',
  'Güncellemeyi uygula': 'Apply the update',
  'Kur': 'Install',
  'Daveti kabul et ve kur': 'Accept the invitation and install',
  'Logoyu değiştir': 'Change the logo',
  'Süresi doldu: yeniden onaylıyor musun?': 'Expired: do you approve again?',
};

const WARNS: Readonly<Record<string, string>> = {
  'Herkese açık yayın geri alınamaz.': 'A public publish cannot be undone.',
  "Bu güncelleme app'in yapabileceklerini değiştiriyor.": 'This update changes what the app can do.',
  'Bu davet tanımadığın bir GitHub hesabından geliyor.': "This invitation comes from a GitHub account you don't know.",
};

/** `is`: the values the server writes whole. `end`: what it adds after a value it was given. */
interface Words { label: string; is?: Readonly<Record<string, string>>; end?: readonly (readonly [RegExp, string])[] }

/** A list's tail (`listValue`). */
const MORE = [/ \+(\d+) daha$/, ' +$1 more'] as const;

const LINES: Readonly<Record<string, Words>> = {
  'Nereye': { label: 'To' },
  'Görünürlük': { label: 'Visibility', is: { 'Herkese açık': 'Public', 'Yalnız davet ettiklerin': 'Only the people you invite' } },
  'Sürüm': { label: 'Version' },
  'Değişen dosyalar': { label: 'Changed files', is: { yok: 'none' }, end: [MORE] },
  'Gidecek dosyalar': { label: 'Files that go', end: [[/^1 dosya$/, '1 file'], [/^(\d+) dosya$/, '$1 files']] },
  'Ne değişti': { label: 'What changed' },
  'Davet': { label: 'Invite', end: [MORE] },
  'Geçirilecek': { label: 'Let through', end: [MORE, [/" · 1 satır: (?!.*" · \d+ satır: )/, '" · 1 line: '], [/" · (\d+) satır: (?!.*" · \d+ satır: )/, '" · $1 lines: ']] },
  'Beyin listesi': { label: 'Brain list', is: { 'Listelenir': 'Listed', 'Listelenmez': 'Not listed' } },
  'Kaynak': { label: 'Source' },
  'Yeni sürüm': { label: 'New version' },
  'Notlar': { label: 'Notes' },
  'İzin değişikliği': { label: 'Permission change' },
  'Senin değişikliklerin': { label: 'Your changes', end: [MORE] },
  'Nasıl': { label: 'How', is: { 'Birleştir': 'Merge', 'Değişikliklerin kenara alınır, güncellenir': 'Your changes are set aside, then it updates' } },
  'Çakışabilir': { label: 'May conflict', end: [MORE] },
  'Kenara alınacak': { label: 'Set aside', end: [MORE] },
  'Geri alma': { label: 'Undo', is: { 'Önce geri alma noktası bırakır': 'It leaves an undo point first' } },
  'Lisans': {
    label: 'Licence',
    is: { 'Lisans yok: yalnız kullanabilirsin': 'No licence: you may only use it', 'Kullanabilirsin, başkasıyla paylaşamazsın': 'You may use it, not share it on', 'Lisansı tanınmadı': 'Licence not recognised' },
    end: [[/ \(açık lisans: paylaşabilirsin\)$/, ' (open licence: you may share it)']],
  },
  'Yazan': { label: 'Written by', end: [[/ \(GitHub'da (\d{4}) yılından beri\)$/, ' (on GitHub since $1)']] },
  'Nerede çalışır': { label: 'Runs', is: { "Senin Mac'inde, senin izinlerinle": 'On your Mac, with your permissions' } },
  'MCP sunucuları': { label: 'MCP servers', end: [MORE] },
  'Dikkat isteyen işlem': { label: 'Actions that need care' },
  'Zamanlanmış iş': { label: 'Scheduled jobs' },
  'Anahtarlar': { label: 'Keys', end: [[/ \(kurulumdan sonra, ayrı kartla\)$/, ' (after the install, on a separate card)'], MORE, [/ \+(\d+) daha (?=\(after the install, on a separate card\)$)/, ' +$1 more ']] },
  'Repo': { label: 'Repository' },
  'Çalıştırır': { label: 'Starts', is: { 'Arka uç yok (yalnız sayfa)': 'No backend (a page only)' } },
  'Derleme': { label: 'Build' },
  'npm paketi': { label: 'Packages' },
  'Kodundaki adresler': { label: 'Addresses in its code', end: [MORE] },
  'Davet eden': { label: 'Invited by', end: [[/ \(tanımadığın bir GitHub hesabı\)$/, " (a GitHub account you don't know)"]] },
  'İçerik': {
    label: 'Contents',
    is: { 'Onaylarsan daveti kabul edip kurar. MCP sunucuları ve dikkat isteyen işlemler kullanıldıkları anda yine onayını ister; kurulamayacak bir şey (yasak dosya, paket sorunu) çıkarsa kurmadan durur.': 'If you approve, it accepts the invitation and installs the app. MCP servers and risky actions still ask for your approval when they are used; if something can never install (a forbidden file, a package problem), nothing is installed.' },
  },
  'Dosya': { label: 'File' },
  'Boyut': { label: 'Size' },
  'Nerede': { label: 'Where', is: { "Yalnız bu Mac'te; app'in kendi dosyalarına dokunmaz": "Only on this Mac; it does not touch the app's own files" } },
};

/** `Ayar: <key>` carries the setting's own name. */
const SETTING = /^Ayar: /;

function lineIn(l: AppCardLine): AppCardLine {
  if (SETTING.test(l.label)) return { ...l, label: l.label.replace(SETTING, 'Setting: ') };
  const w = LINES[l.label];
  if (!w) return l;
  const value = w.is?.[l.value] ?? (w.end ?? []).reduce((v, [re, to]) => v.replace(re, to), l.value);
  return { ...l, label: w.label, value };
}

/** The card as this owner reads it: Turkish is the plan itself. */
export function appCardIn(view: AppCardView, lang: RoomLang): AppCardView {
  if (lang === 'tr') return view;
  return {
    ...view,
    title: TITLES[view.title] ?? view.title,
    lines: view.lines.map(lineIn),
    ...(view.warn ? { warn: WARNS[view.warn] ?? view.warn } : {}),
  };
}
