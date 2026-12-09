/**
 * The phone's last good avatar picture per identity (a Super's project, an AI Team member),
 * kept across reloads and reconnects. iOS reloads the page on many reconnects and a starved
 * Mac or a cut link can fail one picture fetch, or send a list without the picture's stamp:
 * either used to drop the row to the bare gem (owner 2026-12-09, IMG_2816 vs IMG_2818). A
 * picture that loaded once is drawn small into a data URL here, so the avatar shows it at
 * once and only swaps it when a fresher one loads.
 */

const PREFIX = 'dc.phone.pic.';
/** Drawn at this many px a side: the largest avatar is 56 css px, 2x on a phone. */
const SIDE = 112;

export function superPictureKey(vault: string | null | undefined): string | null {
  return vault ? `super:${vault}` : null;
}

export function memberPictureKey(vault: string | null | undefined, slug: string | null | undefined): string | null {
  return vault && slug ? `member:${vault}:${slug}` : null;
}

export function keptPicture(key: string | null | undefined): string | null {
  if (!key || typeof localStorage === 'undefined') return null;
  try { return localStorage.getItem(PREFIX + key); } catch { return null; }
}

/** Keeps a picture that just loaded. A canvas the image taints, or a full store, keeps nothing. */
export function keepPicture(key: string | null | undefined, img: HTMLImageElement): void {
  if (!key || typeof document === 'undefined' || !img.naturalWidth || !img.naturalHeight) return;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SIDE;
    canvas.height = SIDE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Cover, like the avatar's object-fit.
    const scale = Math.max(SIDE / img.naturalWidth, SIDE / img.naturalHeight);
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    ctx.drawImage(img, (SIDE - w) / 2, (SIDE - h) / 2, w, h);
    const url = canvas.toDataURL('image/png');
    if (url.length > 8 && localStorage.getItem(PREFIX + key) !== url) localStorage.setItem(PREFIX + key, url);
  } catch {
    // A tainted canvas or a full store: the live picture still shows, nothing is kept.
  }
}
