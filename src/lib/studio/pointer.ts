/**
 * What the agent is told when Studio hands it work (plan studio-video decision 16, 17): the one
 * source of the Studio pointer (comments sent to Claude, the Library's New / Add existing). It names
 * the skills to read for that kind and the CLI verbs, and the rule every paid step follows: the
 * agent only PROPOSES a generation; the owner's click on the cost card spends.
 */
import { studioSkills } from './skills.js';

export type BriefIntent = 'new' | 'add-existing';

const SPEND_RULE = 'Never spend on a paid generation yourself: propose it with `dreamcontext studio gen propose` (the owner sees its cost card in Studio and presses Approve). Edit, do not regenerate: a fix of a part is an edit of that part.';

/**
 * Studio as every chat is told it (task studio-ajan-farkindalik, 2026-12-08): the one line the
 * full chat briefing and a Super child's lean one both carry, so main Chat, the Super, its children,
 * AI Team members, app windows and Codex or Antigravity chats read the same words. It only POINTS:
 * the rules themselves live in the design skill's `studio.md`. Probes before it: asked for an image,
 * a video or "last week's blue terminal video", 3 of 3 agents never reached Studio.
 */
export const STUDIO_CHAT_LINE = '- **Studio** — every image and video here is made, found (`media find`) and versioned in Studio, never a loose file: read the design skill\'s `studio.md` first. A paid generation only as `studio gen propose` (his click spends). Open one with a `studio` button (`id`: the asset slug).';

/** The pointer an asset's comment list carries (C2): its kind's skills and how a fix lands. */
export function studioPointer(contextRoot: string, kind: 'image' | 'video', slug: string, opts: { project?: boolean } = {}): string {
  const skills = studioSkills(contextRoot, kind).join(', ');
  // A video imported with no Remotion project cannot render (`studio render` refuses it): the
  // scratch-vault run of task studio-ajan-farkindalik told the agent to fix code that was not there.
  const how = kind === 'video' && opts.project === false
    ? `This video has no Remotion project: make the fix on the newest render with ffmpeg (the video-ffmpeg skill), then \`dreamcontext studio version add ${slug} <file>\`; if its project turns up, register it with \`dreamcontext studio set ${slug} --repo <repo|~remotion> --dir <folder> --composition <id>\` and fix it there instead. Reply "Fixed in rN: ..." to each comment.`
    : kind === 'video'
    ? `Fix a video in its Remotion code; check one frame with \`npx remotion still\`; then \`dreamcontext studio render ${slug}\` (one render at the end). Reply "Fixed in rN: ..." to each comment.`
    : `Fix an image by proposing an edit of the region: \`dreamcontext studio gen propose ${slug} --comment <id>\` (the region crop goes as a reference, the comment as the instruction). Reply "Proposed vN ($x): approve the card".`;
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
      : 'Find the file. Register it: `dreamcontext studio add "<name>" --kind image --import <file> --tags "<what it shows>"`.');
  } else {
    lines.push(kind === 'video' ? `Make a new video. The owner wrote: "${ask}".` : `Make a new image. The owner wrote: "${ask}".`);
    lines.push(kind === 'video'
      ? 'Build it as Remotion code (the video-remotion skill: a project under ~/remotion/<name>), register it with `dreamcontext studio add "<name>" --kind video --repo ~remotion --dir <name> --composition <id>`, then `dreamcontext studio render <slug>`.'
      : 'Create the asset with `dreamcontext studio add "<name>" --kind image`, then propose its first version with `dreamcontext studio gen propose <slug> --prompt "<prompt>"`; the owner approves the cost card in Studio.');
  }
  lines.push(`Read these skills first: ${skills}.`);
  lines.push(SPEND_RULE);
  lines.push('When it is in Studio, say its name and that it is in the Library.');
  const title = intent === 'add-existing' ? (kind === 'video' ? 'Add a video' : 'Add an image') : (kind === 'video' ? 'New video' : 'New image');
  return { prompt: lines.join('\n'), title };
}
