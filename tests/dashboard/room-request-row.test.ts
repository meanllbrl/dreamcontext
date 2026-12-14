/**
 * A room request in the Super chat (slack-oda-gorunum, owner 14 Dec: "Slack'ten attığım mesaj
 * telegram gibi duruyor"): the chat reads the server's header line and draws only the room, who
 * wrote and their words, under the room's own chip (Slack or Telegram); the instructions around
 * the words never reach his screen. Fictional people and rooms.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { parseRoomRequest } from '../../dashboard/src/lib/roomRequest.js';
import { approvedTurnText } from '../../src/lib/telegram/rooms.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ t: (k: string) => (k === 'telegram.card.chip' ? 'Telegram' : k) }),
}));

const { TelegramTurnCard } = await import('../../dashboard/src/components/telegram/TelegramTurnCard.js');

const slackTurn = approvedTurnText({ group: '#test_dc', author: 'Deniz', owner: 'Deniz', requestId: 'fqn308zr6o', words: 'bana bir fotoğraf yolla', summary: '—', own: true, slack: true, context: 'Can: dünkü grafik' });

describe('parseRoomRequest', () => {
  it('reads the server\'s own turn: the room, who wrote, the carrier and only their words', () => {
    expect(parseRoomRequest(slackTurn)).toEqual({ id: 'fqn308zr6o', via: 'slack', room: '#test_dc', from: 'Deniz', words: 'bana bir fotoğraf yolla' });
  });
  it('a Telegram group request reads as Telegram', () => {
    const t = approvedTurnText({ group: 'Ürün ekibi', author: 'Can', owner: 'Deniz', requestId: 'abc123def4', words: 'raporu at', summary: 'Rapor.' });
    expect(parseRoomRequest(t)).toMatchObject({ via: 'telegram', room: 'Ürün ekibi', from: 'Can', words: 'raporu at' });
  });
  it('anything else is an ordinary message: no header first, or no fenced words', () => {
    expect(parseRoomRequest('merhaba')).toBeNull();
    expect(parseRoomRequest(`ön söz\n${slackTurn}`)).toBeNull();
    expect(parseRoomRequest('[Room request id=fqn308zr6o via=slack room="#x" from="D"]\nfence yok')).toBeNull();
  });
});

describe('the room chip', () => {
  it('Slack\'s logo and "#room · person" on the same pill a Telegram message wears; Telegram keeps its own', () => {
    const slack = renderToStaticMarkup(createElement(TelegramTurnCard, { brand: 'slack', label: '#test_dc · Deniz' }, createElement('div', { className: 'chat-msg-user-bubble' }, 'bana bir fotoğraf yolla')));
    expect(slack).toContain('data-brand="slack"');
    expect(slack).toContain('#test_dc · Deniz');
    expect(slack).not.toContain('>Telegram<');
    expect(slack).not.toContain('dreamcontext super room say');
    const tg = renderToStaticMarkup(createElement(TelegramTurnCard, null, 'x'));
    expect(tg).toContain('data-brand="telegram"');
    expect(tg).toContain('Telegram');
  });
});
