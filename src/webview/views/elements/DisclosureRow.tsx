import type { ComponentProps } from 'react';

/**
 * The row that opens and closes a `<details>`, with the same pointer, hover, selection and focus feedback everywhere.
 * The caller sets the padding and text size, which line the row's chevron or status icon up with its neighbors.
 */
export function DisclosureRow({ className = '', ...props }: ComponentProps<'summary'>) {
  return <summary {...props} className={`flex cursor-pointer list-none items-center gap-1.5 rounded-sm select-none hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring ${className}`} />;
}
