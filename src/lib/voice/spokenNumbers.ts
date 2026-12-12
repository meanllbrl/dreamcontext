/**
 * Versions and dotted dates spelled out in words, for the free TTS model only.
 *
 * MEASURED, NOT ASSUMED (2026-12-12, `fish-audio/s3-pro:free`, 4 runs a line, heard back through
 * whisper large-v3-turbo): "Build 0.33.0 hazır" came back as "Zero Point Deşi Tree Deşi Deşi" or
 * "0.33 Bet Odu" in 3 runs of 4, and "12.12.2026" as "12.8.2026" or "12 nekili 2026" in 3 of 4.
 * "%18", "1.4.2" and "3 testten 2'si" were read right every time, so only the two shapes that
 * broke are touched (single-digit versions like "1.4.2" share the shape of "0.33.0" and are
 * spelled too: harmless, and simpler than guessing which part trips the model): a version
 * (three or more dotted parts, or a `v` prefix) and a date
 * (`dd.mm.yyyy` or `yyyy-mm-dd`). Everything else, including `1.248` (a Turkish thousands
 * separator, not a version), is left exactly as written.
 *
 * Words in the LINE'S language: Turkish when the line has a letter only Turkish uses (ğ ı ş; ö ü ç are German
 * and French too) or a common Turkish word, English when it is plain
 * ASCII, and untouched otherwise. A German line with a version keeps its digits rather than gain
 * Turkish words in the middle of it.
 */

const TR_ONES = ['', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz'];
const TR_TENS = ['', 'on', 'yirmi', 'otuz', 'kırk', 'elli', 'altmış', 'yetmiş', 'seksen', 'doksan'];
const TR_MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

const EN_SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type SpokenLang = 'tr' | 'en';

function trBelow1000(n: number): string[] {
  const out: string[] = [];
  const h = Math.floor(n / 100);
  if (h) out.push(...(h > 1 ? [TR_ONES[h]!, 'yüz'] : ['yüz']));
  const t = Math.floor((n % 100) / 10);
  if (t) out.push(TR_TENS[t]!);
  const o = n % 10;
  if (o) out.push(TR_ONES[o]!);
  return out;
}

function enBelow1000(n: number): string[] {
  const out: string[] = [];
  const h = Math.floor(n / 100);
  if (h) out.push(EN_SMALL[h]!, 'hundred');
  const r = n % 100;
  if (r) {
    if (r < 20) out.push(EN_SMALL[r]!);
    else out.push(r % 10 ? `${EN_TENS[Math.floor(r / 10)]}-${EN_SMALL[r % 10]}` : EN_TENS[Math.floor(r / 10)]!);
  }
  return out;
}

/** An integer in words. Digits beyond 999,999,999, or a leading zero group (`007`), read digit by digit. */
export function numberWords(digits: string, lang: SpokenLang): string {
  const zero = lang === 'tr' ? 'sıfır' : 'zero';
  if (/^0\d/.test(digits) || digits.length > 9) {
    return [...digits].map((d) => (d === '0' ? zero : numberWords(d, lang))).join(' ');
  }
  const n = Number(digits);
  if (n === 0) return zero;
  const below = lang === 'tr' ? trBelow1000 : enBelow1000;
  const out: string[] = [];
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  if (millions) out.push(...below(millions), lang === 'tr' ? 'milyon' : 'million');
  if (thousands) {
    // Turkish says "bin", never "bir bin".
    if (lang === 'tr' && thousands === 1) out.push('bin');
    else out.push(...below(thousands), lang === 'tr' ? 'bin' : 'thousand');
  }
  if (rest) out.push(...below(rest));
  return out.join(' ');
}

/** Turkish when the line has a Turkish letter or a common Turkish word; English when it is plain ASCII. */
export function spokenLang(text: string): SpokenLang | null {
  if (/[ğışĞİŞ]/.test(text) || /(^|[^\p{L}])(ve|bir|bu|için|ile|hazır|sürüm|tarih|yayında|geçti|bitti)([^\p{L}]|$)/iu.test(text)) return 'tr';
  // ç ö ü alone: Turkish unless the line also shows a German or French letter or word.
  if (/[çöüÇÖÜ]/.test(text)
    && !/[äßéèêàâîôûœëÄÉÈ]/.test(text)
    && !/(^|[^\p{L}])(der|die|das|ist|und|nicht|ein|eine|le|la|les|est|et|une)([^\p{L}]|$)/iu.test(text)) return 'tr';
  if (/^[\x00-\x7F]*$/.test(text)) return 'en';
  return null;
}

function dateWords(day: number, month: number, year: string, lang: SpokenLang): string {
  return lang === 'tr'
    ? `${numberWords(String(day), 'tr')} ${TR_MONTHS[month - 1]} ${numberWords(year, 'tr')}`
    : `${EN_MONTHS[month - 1]} ${numberWords(String(day), 'en')}, ${numberWords(year, 'en')}`;
}

const validDate = (d: number, m: number): boolean => d >= 1 && d <= 31 && m >= 1 && m <= 12;

/** The line with its versions and dotted dates in words; anything else unchanged. */
export function spellNumbersForSpeech(text: string, lang: SpokenLang | null = spokenLang(text)): string {
  if (!lang) return text;
  const point = lang === 'tr' ? 'nokta' : 'point';
  let out = text;
  // Dates first, so `12.12.2026` is not taken for a three-part version.
  out = out.replace(/(?<![\w.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?![\w]|\.\d)/g, (all, d: string, m: string, y: string) =>
    validDate(Number(d), Number(m)) ? dateWords(Number(d), Number(m), y, lang) : all);
  out = out.replace(/(?<![\w.-])(\d{4})-(\d{2})-(\d{2})(?![\w]|-\d)/g, (all, y: string, m: string, d: string) =>
    validDate(Number(d), Number(m)) ? dateWords(Number(d), Number(m), y, lang) : all);
  // Versions: three or more dotted parts, or `v` + two or more. A number whose later groups are
  // all three digits (`1.248.000`) is a thousands separator, not a version: left alone.
  out = out.replace(/(?<![\w.])(v)?(\d+(?:\.\d+)+)(?![\w]|\.\d)/gi, (all, v: string | undefined, num: string) => {
    const parts = num.split('.');
    if (!v && parts.length < 3) return all;
    if (!v && parts.slice(1).every((p) => p.length === 3)) return all;
    const words = parts.map((p) => numberWords(p, lang)).join(` ${point} `);
    return v ? `v ${words}` : words;
  });
  return out;
}
