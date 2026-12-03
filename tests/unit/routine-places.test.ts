/**
 * The routine dialog's "Where should the result go?" (slack-izin-profili C5): every ticked place
 * stays on screen so it can be unticked, and is named for what it is, never "gone" while the read
 * is not in. Fictional groups and channels only.
 */
import { describe, expect, it } from 'vitest';
import { routinePlaces, type PlacesRead } from '../../dashboard/src/lib/routinePlaces.js';

const read: PlacesRead = {
  groups: [
    { chatId: -100, title: 'Ürün ekibi', bot: 'super' },
    { chatId: -200, title: 'Pazarlama', bot: 'atlas' },
  ],
  channels: [{ id: 'C1', name: 'genel' }],
};

describe('routinePlaces', () => {
  it('draws only the routine bot\'s groups and every channel', () => {
    const v = routinePlaces([], read, 'super');
    expect(v.groups.map((g) => g.chatId)).toEqual([-100]);
    expect(v.channels.map((c) => c.id)).toEqual(['C1']);
    expect(v.others).toEqual([]);
  });

  it('keeps a ticked group of another bot visible as otherBot, not hidden', () => {
    const v = routinePlaces(['tg-group:-200'], read, 'super');
    expect(v.others).toEqual([{ entry: 'tg-group:-200', state: 'otherBot' }]);
  });

  it('names a finished read\'s missing group and channel gone', () => {
    const v = routinePlaces(['tg-group:-999', 'slack:C9'], read, 'super');
    expect(v.others).toEqual([{ entry: 'tg-group:-999', state: 'goneGroup' }, { entry: 'slack:C9', state: 'goneChannel' }]);
  });

  it('while the routine bot is unknown draws no group and keeps every ticked group as unchecked', () => {
    const v = routinePlaces(['tg-group:-100', 'tg-group:-200', 'slack:C1'], read, null);
    expect(v.groups).toEqual([]);
    expect(v.others).toEqual([{ entry: 'tg-group:-100', state: 'unchecked' }, { entry: 'tg-group:-200', state: 'unchecked' }]);
  });

  it('while the read is not in keeps every ticked entry, unchecked', () => {
    const v = routinePlaces(['tg-group:-100', 'slack:C1'], undefined, 'super');
    expect(v.groups).toEqual([]);
    expect(v.channels).toEqual([]);
    expect(v.others.map((o) => o.state)).toEqual(['unchecked', 'unchecked']);
  });

  it('a channel list Slack could not give keeps a ticked channel unchecked, never gone', () => {
    const v = routinePlaces(['slack:C1'], { ...read, channels: null }, 'super');
    expect(v.others).toEqual([{ entry: 'slack:C1', state: 'unchecked' }]);
  });
});
