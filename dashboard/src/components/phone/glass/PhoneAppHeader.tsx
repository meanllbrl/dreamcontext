import type { ReactNode } from 'react';

/**
 * The glass list header (pwa-01 `app-header`): one row (the Mac disc, the search field taking the
 * rest, the pen), an optional notice under it, then the project strip. The safe-area top inset
 * lives here now that the phone draws no title bar. Search focus folds the strip away.
 */
export function PhoneAppHeader({
  mac, search, pen, notice, strip, searching = false,
}: {
  mac: ReactNode;
  search: ReactNode;
  pen?: ReactNode;
  notice?: ReactNode;
  strip?: ReactNode;
  searching?: boolean;
}) {
  return (
    <header className="pg-app-header" data-searching={searching ? 'true' : undefined}>
      <div className="pg-app-header-row">
        {mac}
        <div className="pg-app-header-search">{search}</div>
        {pen}
      </div>
      {notice}
      {strip && !searching ? strip : null}
    </header>
  );
}
