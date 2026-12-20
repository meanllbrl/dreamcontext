/**
 * The bus event a project's chat surface publishes its rollup on (what it is doing), apart from
 * the surface itself (telefon-kucuk-paket C2): the chrome subscribes before the surface loads.
 *
 * On the bus rather than on `window` for the usual reason — with several projects mounted in
 * one window, a `window` event would have every chip repainted from whichever surface emitted
 * last. The detail is a {@link ProjectRollup}; the chrome keys it by the vault of the instance
 * that forwarded it, so the surface never has to name itself.
 */
export const PROJECT_ROLLUP_EVENT = 'dc-project-rollup';
