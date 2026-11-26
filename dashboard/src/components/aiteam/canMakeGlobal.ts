import { phoneAllows } from '../../lib/phoneSurface';
import { useIsNewShell } from '../../lib/uxMode';

/** The one gate for making a global member: the new shell's Works-in choice and the route allowed.
 *  Every Global entry point (list +, Global team + New, both new-member forms) reads this. */
export function useCanMakeGlobal(): boolean {
  const newShell = useIsNewShell();
  return newShell && phoneAllows('POST', '/api/launcher/global-agents');
}
