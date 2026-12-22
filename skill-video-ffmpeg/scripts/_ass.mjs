// libass (ASS) helpers. Text and captions are burned with the same engine: libass shapes every script correctly
// (Arabic right-to-left with joined letters, CJK, Thai…). drawtext without fribidi prints Arabic reversed and broken.
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

export const assTime = (s) => { const cs = Math.max(0, Math.round(s * 100)); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`; };
// #RRGGBB (+ optional opacity 0–1) → &HAABBGGRR
export const assColor = (hex, opacity = 1) => { const h = hex.replace('#', ''); const aa = Math.round((1 - opacity) * 255).toString(16).padStart(2, '0'); return `&H${aa}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase(); };
export const assEscape = (t) => t.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\n/g, '\\N');

export const writeAss = (file, {W, H, styles, events}) => {
	mkdirSync(dirname(file), {recursive: true});
	writeFileSync(file, `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n${styles.join('\n')}\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${events.join('\n')}\n`);
};

// Style line. box: opaque background box (BorderStyle 3) · otherwise outline. align: 8 top · 5 middle · 2 bottom (numpad).
export const assStyle = ({name, info, size, color = '#FFFFFF', box, boxOpacity = 0.85, align, marginV, marginLR}) =>
	box
		? `Style: ${name},${info.family},${size},${assColor(color)},${assColor(color)},${assColor(box, boxOpacity)},${assColor(box, boxOpacity)},${info.bold ? -1 : 0},0,0,0,100,100,0,0,3,${Math.round(size * 0.22)},0,${align},${marginLR},${marginLR},${marginV},1`
		: `Style: ${name},${info.family},${size},${assColor(color)},${assColor(color)},${assColor('#000000')},${assColor('#000000', 0.5)},${info.bold ? -1 : 0},0,0,0,100,100,0,0,1,${Math.max(3, Math.round(size * 0.08))},2,${align},${marginLR},${marginLR},${marginV},1`;

export const subtitlesFilter = (assFile, fontsdir) => {
	const esc = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
	return `subtitles='${esc(assFile)}':fontsdir='${esc(fontsdir)}'`;
};
