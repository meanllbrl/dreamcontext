import type { ReactNode } from 'react';
import { PgIcon, type PgIconName } from './icons';

/**
 * A 44 x 44 round glass control (pwa-01 `icon-button`): `glass` = thin glass, icon only;
 * `glass-accent` = thick glass with the icon in primary ink (the pen); `glass-primary` = the one
 * filled accent (Send). Never carries text: its name is the accessibility label.
 */
export function GlassButton({
  icon, label, variant = 'glass', onClick, disabled, className, children, pressed, expanded, testId,
}: {
  icon?: PgIconName;
  label: string;
  variant?: 'glass' | 'glass-accent' | 'glass-primary';
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
  pressed?: boolean;
  /** Opens a dialog (a sheet): announced as such, with its open state. */
  expanded?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      className={`pg-glass-btn pg-glass-btn--${variant}${className ? ` ${className}` : ''}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      {...(pressed !== undefined ? { 'aria-pressed': pressed } : {})}
      {...(expanded !== undefined ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': expanded } : {})}
      {...(testId ? { 'data-testid': testId } : {})}
    >
      {icon ? <PgIcon name={icon} stroke={variant === 'glass-primary' ? 2.4 : variant === 'glass-accent' ? 2.2 : 2} /> : null}
      {children}
    </button>
  );
}
