/**
 * The `deskChrome` part (telefon-kucuk-paket C2): the window chrome only a desk layout draws (the
 * title bar, the chat drawer, the Global team window, the new-project flow, the switchers). The
 * phone's glass face never draws them; a non-phone layout on the phone entry awaits this part
 * before its first render (entries/phone.tsx, D3); the desk registers it (entries/desk.tsx).
 */
export { TitleBar } from '../components/layout/newshell/TitleBar';
export { ChatDrawer } from '../components/layout/newshell/ChatDrawer';
export { NewProjectFlow } from '../components/layout/newshell/NewProjectFlow';
export { GlobalTeamInstance } from '../components/aiteam/GlobalTeamInstance';
export { ChatHistoryPicker } from '../components/sleepy/ChatHistoryPicker';
export { ProjectSwitcher } from '../components/search/ProjectSwitcher';
