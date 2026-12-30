/** "revenue and spend" / "gelir ve harcama": names as one list in the app's language. */
export function andList(names: readonly string[], locale: string): string {
  try { return new Intl.ListFormat(locale === 'tr' ? 'tr' : 'en-GB', { type: 'conjunction' }).format(names); } catch { return names.join(', '); }
}
