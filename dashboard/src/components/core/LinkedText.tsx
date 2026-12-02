import { linkParts } from '../../lib/linkText';
import './LinkedText.css';

/** Plain card text whose links are clickable (see lib/linkText.ts). Renders inline, no wrapper. */
export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {linkParts(text).map((p, i) => p.kind === 'link'
        ? <a key={i} className="linked-text-a" href={p.href} target="_blank" rel="noopener noreferrer">{p.text}</a>
        : <span key={i}>{p.text}</span>)}
    </>
  );
}
