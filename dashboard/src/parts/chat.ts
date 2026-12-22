/**
 * The `chat` part (telefon-kucuk-paket C2): a project's chat surface and what lives inside it.
 * The phone mounts it behind the home after the first paint (or at once when the open is for a
 * chat); the desk registers it before its first render (entries/desk.tsx).
 */
export { AgentSurface } from '../components/sleepy/AgentSurface';
export { MemberEditProvider } from '../components/aiteam/member/MemberEditProvider';
export { ManageMembersModal } from '../components/aiteam/ManageMembersModal';
export { DrawerIntentBridge } from '../components/layout/newshell/DrawerIntentBridge';
