/** The explorer's line icons, one per kind (the prototype's set), 24-unit grid, 1.7 stroke. */
const PATHS: Record<string, string> = {
  Rule: 'M5 3h14v18l-7-4-7 4Z M9 9l2 2 4-4',
  Preference: 'M2 7h5m4 0h11M2 17h12m4 0h4M7 5h4v4H7zm7 10h4v4h-4z',
  Task: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM8 12l3 3 6-6',
  Fact: 'M5 3h10l4 4v14H5ZM9 12h6m-6 4h4',
  Value: 'M5 3h10l4 4v14H5ZM9 12h6m-6 4h4',
  Check: 'M5 3h10l4 4v14H5ZM9 14l2 2 4-4',
  Decision: 'M5 5v9q0 4 4 4h10m-4-4 4 4-4 4M5 14q0-8 8-8h6m-4-4 4 4-4 4',
  Alert: 'M12 3 2 20h20ZM12 10v4m0 3v.5',
  Knowledge: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  Pattern: 'M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h6v6h-6zM9 6h6M6 9v6m12-6v6m-9 3h6',
  Feature: 'm12 2 10 5-10 5L2 7Zm-10 10 10 5 10-5M2 17l10 5 10-5',
  'Core file': 'M4 4h16v16H4ZM8 9h8m-8 4h8m-8 4h5',
  Person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21q0-6 8-6t8 6',
  'Session start': 'M5 3l14 9-14 9Z',
  chat: 'M21 12a9 9 0 0 1-13 8l-6 2 2-6A9 9 0 1 1 21 12Z M8 10h8 M8 14h5',
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z M16 16l6 6',
  right: 'm9 6 6 6-6 6',
  back: 'm15 6-6 6 6 6',
  close: 'M6 6l12 12M6 18 18 6',
  plus: 'M12 5v14M5 12h14',
  other: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z',
};

export function Icon({ name, className }: { name: string; className?: string }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name] ?? PATHS.other} />
    </svg>
  );
}
