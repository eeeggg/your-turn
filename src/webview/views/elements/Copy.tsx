import { useEffect, useRef, useState } from 'react';
import Check from 'lucide-react/icons/check';
import CopyIcon from 'lucide-react/icons/copy';

const copiedDuration = 2000;

/**
 * Copies text to the clipboard. `copied` stays true for a while after a copy succeeds; `announcement` says whether the
 * last copy worked, for a live region.
 */
export function useCopy() {
  const [copied, setCopied] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
    }
  }, []);

  const copy = async (text: string, done: string, failed: string) => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setAnnouncement(done);
      timer.current = setTimeout(() => {
        setCopied(false);
        timer.current = null;
      }, copiedDuration);
    } catch {
      setCopied(false);
      setAnnouncement(failed);
    }
  };

  return { copied, announcement, copy };
}

/** A check mark for a while after a copy succeeds, and the copy icon otherwise. */
export function CopiedIcon({ copied, size }: { copied: boolean; size: number }) {
  return copied ? <Check size={size} aria-hidden="true" /> : <CopyIcon size={size} aria-hidden="true" />;
}
