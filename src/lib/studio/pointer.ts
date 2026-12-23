/**
 * What the agent is told when Studio hands it work (plan studio-video decision 16, 17): the one
 * source of the Studio pointer (comments sent to Claude, the Library's New / Add existing). It names
 * the skills to read for that kind and the CLI verbs, and the rule every paid step follows (owner,
 * 9 Dec): Studio has no generator of its own; the agent states the cost in chat, the owner's "yap"
 * there approves it, and the agent makes it with his skills and files it as a Studio version.
 */
import { studioSkills } from './skills.js';

export type BriefIntent = 'new' | 'add-existing';

/** A new version settles only what it names (comment-state.ts). */
const REST_RULE = 'Every other comment stays open; one where you asked him something stays open until he answers (answered in chat: note it with `whiteboard comments reply ... --owner-answered` before the version).';

const SPEND_RULE = 'A paid step (an image or a video model): say what it costs in chat first; the owner\'s "yap" / yes there is the approval, then make it with his skills (uretim-araclari). A new version EDITS the previous one, never from scratch (`--from <n>` records it); a from-scratch make only for a new asset he asked for.';

/**
 * Studio as every chat is told it (task studio-ajan-farkindalik, 2026-12-08): the one line the
 * full chat briefing and a Super child's lean one both carry, so main Chat, the Super, its children,
 * AI Team members, app windows and Codex or Antigravity chats read the same words. It only POINTS:
 * the rules themselves live in the design skill's `studio.md`. Probes before it: asked for an image,
 * a video or "last week's blue terminal video", 3 of 3 agents never reached Studio.
 */
export const STUDIO_CHAT_LINE = '- **Studio** — every image and video is made, found (`media find`) and versioned in Studio, never a loose file; read the design skill\'s `studio.md` first. Asked for one: make it with his skills (uretim-araclari), state the cost, his "yap" in chat approves, file it (`studio add --folder "<f>"`, `studio version add <slug> <file> --from <n> --comment <id>`). An app screen is never a Studio image but a screen of its design (a capture: `design master <flow> <screen> --picture <png>`). Open one with a `studio` button (`id`: the asset slug).';

/** D9 studio-yapi: what every Studio request says about screens (the road agents took to Home). */
export const SCREEN_CLAUSE = 'A product screen (a page of an app, designed or a capture of the real app) is never a Studio image: it is a screen in its design and section. Write a capture with `dreamcontext design master <flow> <screen> --picture <png> [--picture-dark <png>] [--device desktop]` and a designed one from the system\'s parts (the design skill\'s `design-board.md`); link its tabs and buttons (`design link add`).';

/** The pointer an asset's comment list carries (C2): its kind's skills and how a fix lands. */
export function studioPointer(contextRoot: string, kind: 'image' | 'video', slug: string, opts: { project?: boolean } = {}): string {
  const skills = studioSkills(contextRoot, kind).join(', ');
  // A video imported with no Remotion project cannot render (`studio render` refuses it): the
  // scratch-vault run of task studio-ajan-farkindalik told the agent to fix code that was not there.
  const how = kind === 'video' && opts.project === false
    ? `This video has no Remotion project: make the fix on the newest render with ffmpeg (the video-ffmpeg skill), then \`dreamcontext studio version add ${slug} <file> --comment <id,...>\` (the comments it fixes, no others); if its project turns up, register it with \`dreamcontext studio set ${slug} --repo <repo|~remotion> --dir <folder> --composition <id>\` and fix it there instead. Reply "rN'de çözüldü: ..." under each comment that render fixes and resolve only those. ${REST_RULE}`
    : kind === 'video'
    ? `Fix a video in its Remotion code; check one frame with \`npx remotion still\`; then \`dreamcontext studio render ${slug}\` (one render at the end). Reply "rN'de çözüldü: ..." under each comment that render fixes and resolve only those. ${REST_RULE}`
    : `Fix an image as an instructed edit of the version the comment is on (that file and the region crop as references, the comment as the instruction), then \`dreamcontext studio version add ${slug} <file> --from <n> --comment <id,...>\` (the comments it fixes, no others). Reply "vN'de çözüldü: ..." under those and resolve only those. ${REST_RULE}`;
  return `Studio ${kind} ${slug}: read the skills ${skills} first. ${how} ${SPEND_RULE}`;
}

export interface Brief { prompt: string; title: string }

/** The full text of a New / Add existing request, built on the server (one source, never the page). */
export function studioBrief(contextRoot: string, intent: BriefIntent, kind: 'image' | 'video', text: string): Brief {
  const ask = text.replace(/\s+$/g, '').slice(0, 4000);
  const skills = studioSkills(contextRoot, kind).join(', ');
  const lines: string[] = [];
  if (intent === 'add-existing') {
    lines.push(kind === 'video'
      ? `Add the owner's existing video to Studio. The owner wrote: "${ask}".`
      : `Add the owner's existing image to Studio. The owner wrote: "${ask}".`);
    lines.push(kind === 'video'
      ? 'Find it (a Remotion project under ~/remotion/<name> or a linked repo; its rendered mp4 under out/). Register it: `dreamcontext studio add "<name>" --kind video --repo <linked repo | ~remotion> --dir <project folder> --composition <id> --import <rendered mp4> --tags "<what it shows>"`. With no project, `--import <mp4>` alone keeps it as a local video.'
      : 'Find the file. Register it: `dreamcontext studio add "<name>" --kind image --import <file> --tags "<what it shows>" --folder "<its folder>"`.');
  } else {
    lines.push(kind === 'video' ? `Make a new video. The owner wrote: "${ask}".` : `Make a new image. The owner wrote: "${ask}".`);
    lines.push(kind === 'video'
      ? 'Build it as Remotion code (the video-remotion skill: a project under ~/remotion/<name>), register it with `dreamcontext studio add "<name>" --kind video --repo ~remotion --dir <name> --composition <id> --folder "<its folder>"`, then `dreamcontext studio render <slug>`.'
      : 'Make it with his skills (uretim-araclari: say the cost first, his yes in chat approves), then `dreamcontext studio add "<name>" --kind image --import <file> --tags "<what it shows>" --folder "<its folder>"`.');
  }
  lines.push(`Read these skills first: ${skills}.`);
  if (kind === 'image') lines.push(SCREEN_CLAUSE);
  lines.push(SPEND_RULE);
  lines.push('When it is in Studio, say its name and that it is in the Library.');
  const title = intent === 'add-existing' ? (kind === 'video' ? 'Add a video' : 'Add an image') : (kind === 'video' ? 'New video' : 'New image');
  return { prompt: lines.join('\n'), title };
}
