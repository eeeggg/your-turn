import type { ComponentProps } from 'react';

/**
 * A button that shows only an icon, so it needs an `aria-label`. `small` fits it in a transcript row's 20 px header;
 * otherwise it is 24 px, as in the toolbar and the session tabs. The caller sets its color and position.
 */
export function IconButton({ small = false, className = '', ...props }: ComponentProps<'button'> & { 'aria-label': string; small?: boolean }) {
  return <button type="button" {...props}
    className={`inline-flex ${small ? 'size-5' : 'size-6'} flex-none items-center justify-center rounded-sm enabled:cursor-pointer enabled:hover:bg-toolbar-hover focus-visible:outline-1 focus-visible:outline-ring disabled:opacity-40 ${className}`} />;
}
