/**
 * The REAL phone viewer (PhonePresent, its CSS, the page's no-pinch) over an HTML report and a PDF
 * stand-in, for the two-finger zoom proof (owner 16 Dec). The report is a sandboxed frame with the
 * REAL zoom bridge, as DocumentReader builds it; the PDF is a same-origin frame of the PDF viewer's
 * class (headless Chromium draws no PDF plugin), long enough to scroll.
 *   ?s=html|pdf
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../dashboard/src/styles/global.css';
import '../../../../dashboard/src/styles/phoneGlass.css';
import { I18nProvider } from '../../../../dashboard/src/context/I18nContext';
import { PhonePresent } from '../../../../dashboard/src/components/phone/PhonePresent';
import { buildSandboxSrcdoc, SANDBOX_GRANT } from '../../../../dashboard/src/lib/sandboxHtml';
import { ZOOM_BRIDGE } from '../../../../dashboard/src/components/layout/frameZoomBridge';
import { installNoPagePinch } from '../../../../dashboard/src/lib/noPagePinch';

installNoPagePinch();
document.documentElement.setAttribute('data-theme', 'dark');
const s = new URLSearchParams(location.search).get('s') ?? 'html';

const rows = Array.from({ length: 40 }, (_, i) => `<tr><td>${i + 1}</td><td>Kampanya ${i + 1}</td><td>${(1.2 + i / 10).toFixed(2)}</td><td>${120 + i * 7}</td></tr>`).join('');
const report = `<h1 style="font:600 22px -apple-system;margin:16px">Haftalık rapor</h1>
<p style="font:13px -apple-system;margin:0 16px 12px;color:#666">Küçük yazı: yakınlaştırınca okunur. ROAS ve harcama, kampanya kampanya.</p>
<table style="font:11px -apple-system;margin:0 16px;border-collapse:collapse;width:calc(100% - 32px)">${rows}</table>`;
const pdfDoc = `<body style="margin:0;background:#fff;font:12px Helvetica">${Array.from({ length: 6 }, (_, i) => `<div style="height:520px;margin:12px;border:1px solid #ccc;padding:20px"><b>Sayfa ${i + 1}</b><p>Sözleşme maddesi ${i + 1}: küçük punto metin.</p></div>`).join('')}</body>`;

function Slide({ kind }: { kind: string }) {
  if (kind === 'html') {
    const doc = buildSandboxSrcdoc({ html: report, css: 'html,body{background:#fff;color:#111}', tokens: {}, scheme: 'light', headScript: ZOOM_BRIDGE });
    return <iframe className="doc-reader-html-frame" data-testid="report-frame" sandbox={SANDBOX_GRANT} srcDoc={doc} style={{ width: '100%', height: '100%', border: 0, background: '#fff' }} title="report" />;
  }
  return <iframe className="pdf-viewer-frame" data-testid="pdf-frame" srcDoc={pdfDoc} style={{ width: '100%', height: '100%', border: 0, background: '#fff' }} title="pdf" />;
}

function App() {
  const card = s === 'pdf' ? { path: 'tmp/belge.pdf', kind: 'pdf' as const, title: 'Sözleşme.pdf' } : { path: 'tmp/rapor.html', kind: 'html' as const, title: 'Haftalık rapor' };
  const [slide, setSlide] = useState(card.path);
  return (
    <PhonePresent p={{ id: 'p1', title: card.title, cards: [card] } as never} vault="v" session="s" slide={slide} pair={false}
      onSlide={setSlide} onPair={() => {}} onClose={() => {}} shareable={false}
      renderSlide={(c) => <Slide kind={c.kind} />} />
  );
}

createRoot(document.getElementById('root')!).render(<I18nProvider><App /></I18nProvider>);
