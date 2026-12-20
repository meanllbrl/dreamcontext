import { useEffect, useState } from 'react';

export function SharedNote({ token }: { token: string }) {
  const [html, setHtml] = useState('');
  useEffect(() => {
    fetch(`/s/${token}`).then((r) => r.text()).then(setHtml);
  });
  return <div className="shared-note" dangerouslySetInnerHTML={{ __html: html }} />;
}
