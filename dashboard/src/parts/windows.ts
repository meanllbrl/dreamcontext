/**
 * The `windows` part (telefon-kucuk-paket C2): the desk's single-purpose windows (the pinned
 * checklist, the document viewer, the Notifications window, the notch) and today's launcher. The
 * phone never opens one of them on its first screen; the desk registers this part before its
 * first render (entries/desk.tsx), so each window draws exactly as before.
 */
export { ChecklistWindow } from '../components/checklist/ChecklistWindow';
export { ViewerWindow } from '../components/appLink/ViewerWindow';
export { InboxWindow } from '../components/appLink/InboxWindow';
export { Notch } from '../components/assistant/Notch';
export { TodayLauncher } from '../pages/TodayLauncher';
