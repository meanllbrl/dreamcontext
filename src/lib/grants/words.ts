/**
 * Why a call can be allowed once only, and what an always-choice does not check, as a permission
 * card says it. The record keeps the English sentence (the app's cards are English); a card the
 * OWNER reads on Telegram finds the sentence here and says it in his language.
 */
import { SAFETY_REWRITE_REASON } from '../super/types.js';
import { both } from '../telegram/both.js';
import type { RoomLang } from '../telegram/room-lines.js';

export const GRANT_WHY = both({
  tr: {
    notShell: 'Bu araca bir kez ya da bu iş için izin verilebilir, her zaman için verilemez.',
    argvShell: 'Bu komuta yalnız bir kez izin verilebilir.',
    shellSyntax: 'Komut kabuk sözdizimi kullanıyor (boru, yönlendirme, tırnak, değişken ya da alt komut), bu yüzden yalnız bir kez izin verilebilir.',
    newline: 'Komut birden fazla satıra yayılıyor, bu yüzden yalnız bir kez izin verilebilir.',
    control: 'Komutta gizli ya da denetim karakterleri var, bu yüzden yalnız bir kez izin verilebilir.',
    secret: 'Komutta bir gizli bilgi var, bu yüzden yalnız bir kez izin verilebilir.',
    wrapper: 'Yorumlayıcının önünde başka bir program çalışıyor, bu yüzden yalnız bir kez izin verilebilir.',
    assignment: 'Yorumlayıcıdan önce bir ortam ayarı geliyor, bu yüzden yalnız bir kez izin verilebilir.',
    interpreterPath: 'Yorumlayıcı bir yol olarak verilmiş, bu yüzden yalnız bir kez izin verilebilir.',
    notInterpreter: 'Yalnız node, python3, bash, sh ya da tsx ile çalışan bir betiğe her zaman izin verilebilir; bu komuta bir kez izin verilebilir.',
    noScript: 'Yorumlayıcıdan sonra betik gelmiyor, bu yüzden yalnız bir kez izin verilebilir.',
    option: 'Betikten önce bir seçenek geliyor, bu yüzden yalnız bir kez izin verilebilir.',
    noInterpreter: 'Yorumlayıcı bu Mac\'te bulunamadı, bu yüzden yalnız bir kez izin verilebilir.',
    plantedInterpreter: 'Yorumlayıcı ajanların yazabildiği bir klasörün içinde, bu yüzden yalnız bir kez izin verilebilir.',
    scriptMissing: 'Betik sıradan bir dosya değil, bu yüzden yalnız bir kez izin verilebilir.',
    scriptOutside: 'Betik projenin ve bağlı klasörlerinin dışında, bu yüzden yalnız bir kez izin verilebilir.',
    outward: 'Bu Mac\'ten dışarıya bir şey gönderiyor, bu yüzden yalnız bir kez izin verilebilir.',
    guarded: 'Korumalı bir dosyaya yazıyor, bu yüzden yalnız bir kez izin verilebilir.',
    store: 'Senin izin kayıtlarına dokunuyor, bu yüzden yalnız bir kez izin verilebilir.',
    unknownCategory: 'Güvenlik denetimi bunu bu kartın bilmediği bir nedenle işaretledi, bu yüzden yalnız bir kez izin verilebilir.',
    productionDeploy: 'Canlı ortama yayın yapıyor, bu yüzden yalnız bir kez izin verilebilir.',
    credentials: 'Kimlik bilgisi okuyor ya da üretiyor, bu yüzden yalnız bir kez izin verilebilir.',
    secretStore: 'Bir gizli bilgi deposuna yazıyor, bu yüzden yalnız bir kez izin verilebilir.',
    notWhole: 'Komut tamamı saklanamayacak kadar uzun, bu yüzden hiçbir kart izin veremez: işi açıp orada kendin çalıştır.',
    mcpOrFile: 'Bu araca bir kez ya da bu iş için izin verilebilir, her zaman için verilemez.',
    settingsRule: 'Bu Mac\'in Claude ayarlarındaki bir kural bu çağrıyı yasaklıyor; izin vermek için o kuralı değiştir.',
    safetyRewrite: "Claude Code'un kendi güvenlik denetimi durdurdu, hiçbir izin bu denetimi kaldıramaz. Ajandan güvenli biçimde yeniden yazmasını iste.",
  },
  en: {
    notShell: 'This tool can be allowed once or for this job, not always.',
    argvShell: 'This command can be allowed once only.',
    shellSyntax: 'The command uses shell syntax (a pipe, a redirect, quotes, a variable or a substitution), so it can be allowed once only.',
    newline: 'The command spans more than one line, so it can be allowed once only.',
    control: 'The command holds hidden or control characters, so it can be allowed once only.',
    secret: 'The command holds a secret, so it can be allowed once only.',
    wrapper: 'Another program runs in front of the interpreter, so it can be allowed once only.',
    assignment: 'An environment setting comes before the interpreter, so it can be allowed once only.',
    interpreterPath: 'The interpreter is given as a path, so it can be allowed once only.',
    notInterpreter: 'Only a script run by node, python3, bash, sh or tsx can be allowed always; this command can be allowed once.',
    noScript: 'No script follows the interpreter, so it can be allowed once only.',
    option: 'An option comes before the script, so it can be allowed once only.',
    noInterpreter: 'The interpreter was not found on this Mac, so it can be allowed once only.',
    plantedInterpreter: 'The interpreter resolves inside a folder agents can write to, so it can be allowed once only.',
    scriptMissing: 'The script is not a regular file, so it can be allowed once only.',
    scriptOutside: 'The script is outside the project and its linked folders, so it can be allowed once only.',
    outward: 'It sends something off this Mac, so it can be allowed once only.',
    guarded: 'It writes a protected file, so it can be allowed once only.',
    store: 'It touches the owner\'s permission store, so it can be allowed once only.',
    unknownCategory: 'The safety check flagged it for a reason this card does not know, so it can be allowed once only.',
    productionDeploy: 'It deploys to production, so it can be allowed once only.',
    credentials: 'It reads or creates credentials, so it can be allowed once only.',
    secretStore: 'It writes to a secret store, so it can be allowed once only.',
    notWhole: 'The command was too long to keep whole, so no card can allow it: open the job and run it there yourself.',
    mcpOrFile: 'This tool can be allowed once or for this job, not always.',
    settingsRule: 'A rule in this Mac\'s Claude settings forbids this call; change that rule to allow it.',
    safetyRewrite: SAFETY_REWRITE_REASON,
  },
});

/** The line about a pinned script's reach; `folder` is null for the project itself. */
export const NOT_CHECKED = both({
  tr: (folder: string | null) => `Her argümanla. ${folder ? `${folder}/ klasöründen` : 'Projeden'} yüklediği şeyler denetlenmedi.`,
  en: (folder: string | null) => `Any arguments. What it loads from ${folder ? `${folder}/` : 'the project'} is not checked.`,
});

/** A kept sentence as the owner reads it; one this table does not know is shown as it is. */
export function grantLineIn(text: string, lang: RoomLang): string {
  if (lang === 'en') return text;
  const key = (Object.keys(GRANT_WHY.en) as (keyof typeof GRANT_WHY.en)[]).find((k) => GRANT_WHY.en[k] === text);
  if (key) return GRANT_WHY[lang][key];
  const m = /^Any arguments\. What it loads from (?:(.+)\/|the project) is not checked\.$/.exec(text);
  return m ? NOT_CHECKED[lang](m[1] ?? null) : text;
}
