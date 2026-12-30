/**
 * The Telegram text and buttons of a draft card, as the code writes them, for izin-domain.mjs to
 * draw beside the Mac card: JSON on stdout. Fictional person and numbers.
 */
import { draftCardButtons, draftCardHtml, draftShowsWhole, type DraftCardView } from '../../src/lib/access/card-text.js';
import { lastingGrant, openNames, type Check, type GatePerson } from '../../src/lib/access/domains.js';

const person: GatePerson = { status: 'allowed', lines: [], domains: { data: { state: 'grant', source: 'card', at: 1 } } };
const check: Check = { named: ['data', 'data.revenue', 'data.spend'], refused: false, failed: false, of: 'x' };
const view: DraftCardView = {
  personLabel: 'Alper Caymaz', roomTitle: '#growth', carrier: 'Slack', why: '', open: openNames(check, person, 'tr'),
  draft: '**8113 sonucu (Kasım)**\n- Gerçek alıcı: 16\n- Harcama: 1.907 $\n- Alıcı başına maliyet: 119 $\n- LTV4 ROAS (tahmin): 0,49',
};
const { grants, refuses } = lastingGrant(check, person, { wide: true });
const { rows } = draftCardButtons({ grants, refuses, whole: draftShowsWhole(view, 'tr'), lang: 'tr' });
process.stdout.write(JSON.stringify({ html: draftCardHtml(view, 'tr'), rows }));
