import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createFollowing, type Following } from '@/webview/views/transcript/Following';

/**
 * Binds the Following controller to a scroll pane and the content inside it. Put `paneRef` on the pane and
 * `contentRef` on its content; `following` is true while the pane follows new content.
 */
export function useFollowing({ spring }: { spring: boolean }) {
  const paneRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const controller = useRef<Following | undefined>(undefined);
  const [following, setFollowing] = useState(true);

  useLayoutEffect(() => {
    const pane = paneRef.current;
    const content = contentRef.current;
    if (!pane || !content) { return; }
    const created = createFollowing(pane, content, { spring, onChange: setFollowing });
    controller.current = created;
    setFollowing(created.following);
    return () => {
      created.dispose();
      controller.current = undefined;
    };
  }, [spring]);

  const follow = useCallback(() => controller.current?.follow(), []);
  return { paneRef, contentRef, following, follow };
}
