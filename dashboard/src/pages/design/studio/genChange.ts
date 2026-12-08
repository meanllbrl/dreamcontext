/**
 * The card being changed (criterion 14), pure: Change re-prices one of the waiting cards. Everything
 * the panel takes from that card lives in ONE value, and every request body reads it through
 * `changeFields`, so no field of the old card reaches a request it does not fit.
 */

export interface Changing {
  /** The card the new request replaces (it is dismissed once the new price is in). */
  id: string;
  /** The model the card was priced with. */
  model: string;
  /** The card's parameters: they belong to `model` and mean nothing to another model. */
  params: Record<string, string | number>;
}

export function changingOf(c: { id: string; model: { id: string }; params: Record<string, string | number> }): Changing {
  return { id: c.id, model: c.model.id, params: { ...c.params } };
}

/**
 * The fields a price request takes from the card being changed: always `replaces`; the card's
 * parameters only while its own model is the one sent. Another model (picked, or fallen back to
 * when the kind or the refs changed) is priced with its own defaults, never a parameter it lacks.
 */
export function changeFields(changing: Changing | null, sentModel: string): { params: Record<string, string | number>; replaces?: string } {
  if (!changing) return { params: {} };
  return { params: changing.model === sentModel ? { ...changing.params } : {}, replaces: changing.id };
}
