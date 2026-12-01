import { uploadAgentFile } from '../../../lib/agentDrop';
import { dataUrlBlob, pickBlock, pickChipName, type WebPick } from '../../../lib/webPick';
import { addAttachments, nextAttachmentId, settleAttachment, trackUpload } from './composerScratch';

/**
 * Inspect's one way into a composer (owner 2026-10-22: "the selected component should reach the
 * composer"; 2026-11-28: the Browser panel had lost it). Every surface that picks an element (a
 * web card on the Super stage, the right panel's Browser tab in Super, a normal chat or a member's
 * chat) stages its pick here, so they all give the same chip: AT THE CARET (owner 2026-10-30:
 * never a tag above the text), named by `pickChipName`, carrying `pickBlock`, its picture in the
 * chip and uploaded like a pasted image, joining the block once it lands. Several picks, several
 * chips. A send right after the pick waits for the picture (the composer awaits it).
 */
export function stageElementChip(vault: string | null, convId: string, pick: WebPick, where: { id: string; title: string } | 'browser', page: string): void {
  const att = nextAttachmentId();
  const blob = pick.crop ? dataUrlBlob(pick.crop) : null;
  addAttachments(convId, [{
    id: att, kind: 'element', name: pickChipName(pick), text: pickBlock(pick, where, page),
    ...(pick.crop ? { url: pick.crop } : {}), ...(blob ? { uploading: true } : {}),
    inline: true, pending: true,
  }]);
  if (blob) {
    const job = uploadAgentFile(vault, blob, `element-${pick.tag}.${blob.type === 'image/jpeg' ? 'jpg' : 'png'}`).then((path) => settleAttachment(convId, att, path));
    trackUpload(convId, job);
  }
}
