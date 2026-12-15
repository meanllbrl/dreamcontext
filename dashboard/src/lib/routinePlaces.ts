/**
 * The routine dialog's "Where should the result go?" list (slack-izin-profili C5): which places
 * are drawn as choices, and what every ticked entry NOT among them is. Every ticked entry stays
 * on screen so it can be unticked (the server skips a stale one and tells the owner to remove it
 * here), and each is named for what it really is: never "gone" while the read is not in.
 */
export interface PlaceGroup { chatId: number; title: string; bot: string }
export interface PlaceChannel { id: string; name: string }
export interface PlacesRead {
  groups: PlaceGroup[];
  /** null: the app is connected but Slack's channel list could not be read right now. */
  channels: PlaceChannel[] | null;
}

/** `unchecked`: not known yet (or the read failed); `otherBot`: a group of another bot, which
 *  this routine's bot cannot post to; `goneGroup`/`goneChannel`: a finished read has no such place. */
export type OtherPlaceState = 'unchecked' | 'otherBot' | 'goneGroup' | 'goneChannel';

export interface RoutinePlacesView {
  groups: PlaceGroup[];
  channels: PlaceChannel[];
  others: { entry: string; state: OtherPlaceState }[];
}

/**
 * @param places the targets read, or undefined while it is not in (or failed)
 * @param routineBot the routine's bot as the server picks it, or null while that is not known
 */
export function routinePlaces(post: readonly string[], places: PlacesRead | undefined, routineBot: string | null): RoutinePlacesView {
  const groups = places && routineBot ? places.groups.filter((g) => g.bot === routineBot) : [];
  const channels = places?.channels ?? [];
  const drawn = new Set([...groups.map((g) => `tg-group:${g.chatId}`), ...channels.map((c) => `slack:${c.id}`)]);
  const others = post.filter((p) => !drawn.has(p)).map((entry) => ({ entry, state: stateOf(entry, places, routineBot) }));
  return { groups, channels, others };
}

/**
 * One `post:` entry as a person reads it on an approval surface: the live group title or channel
 * name when the read has it, else the kind and its id. Never the raw `tg-group:`/`slack:` key.
 * `words` carries the surface's language: `{name}` / `{id}` slots.
 */
export function postPlaceName(
  entry: string,
  places: PlacesRead | undefined,
  words: { group: string; groupId: string; channel: string; channelId: string },
): string {
  if (entry.startsWith('slack:')) {
    const id = entry.slice('slack:'.length);
    const c = places?.channels?.find((x) => x.id === id);
    return c ? words.channel.replace('{name}', () => c.name) : words.channelId.replace('{id}', () => id);
  }
  if (entry.startsWith('tg-group:')) {
    const id = entry.slice('tg-group:'.length);
    const g = places?.groups.find((x) => String(x.chatId) === id);
    return g ? words.group.replace('{name}', () => g.title) : words.groupId.replace('{id}', () => id);
  }
  return entry;
}

function stateOf(entry: string, places: PlacesRead | undefined, routineBot: string | null): OtherPlaceState {
  if (!places) return 'unchecked';
  if (entry.startsWith('slack:')) return places.channels === null ? 'unchecked' : 'goneChannel';
  if (!routineBot) return 'unchecked';
  const chatId = entry.slice('tg-group:'.length);
  return places.groups.some((g) => String(g.chatId) === chatId) ? 'otherBot' : 'goneGroup';
}
