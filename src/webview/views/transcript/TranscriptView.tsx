import { useLayoutEffect, useState } from 'react';
import ArrowDown from 'lucide-react/icons/arrow-down';
import { useSelector } from '@/webview/views/StoreContext';
import { HeldChildren } from '@/webview/views/transcript/ChildRows';
import { Entry } from '@/webview/views/transcript/Entry';
import { useFollowing } from '@/webview/views/transcript/hooks/useFollowing';
import { showsEmptyState } from '@/webview/state/Transcript';

/**
 * The scrolling transcript, following the stream until the user scrolls up to read, with the empty state at its top
 * while there is neither a session nor a transcript, and a jump to the end while the user reads during a turn.
 */
export function TranscriptView() {
  const entries = useSelector((state) => state.transcript.entries);
  const sessionId = useSelector((state) => state.transcript.sessionId);
  const empty = useSelector((state) => showsEmptyState(state.transcript, state.activeSession));
  const followRequests = useSelector((state) => state.transcript.followRequests);
  const turnRunning = useSelector((state) => state.activeSession?.turnRunning ?? false);
  const { paneRef, contentRef, following, follow } = useFollowing({ spring: true });
  // Offered while the user reads during a turn, and kept after the turn ends until they are back at the bottom.
  const [jumpOffered, setJumpOffered] = useState(false);
  if (jumpOffered ? following : !following && turnRunning) {
    setJumpOffered(!jumpOffered);
  }

  useLayoutEffect(() => {
    follow();
  }, [followRequests, follow]);

  return <>
    <div className="transcript relative flex min-h-0 flex-1 flex-col" id="transcript">
      <div
        className="transcript-scroll flex-1 overflow-y-auto"
        tabIndex={-1}
        data-following={following}
        id="transcriptScroll"
        ref={paneRef}
        data-vscode-context='{"preventDefaultContextMenuItems":true}'
      >
        <div className="messages flex min-h-full flex-col gap-2 p-3" id="messages" ref={contentRef}>
          <EmptyState shown={empty} />
          {entries.map((entry) => (
            <Entry key={entry.id} entry={entry} />
          ))}
        </div>
      </div>
      {jumpOffered && <JumpToEnd onClick={follow} />}
      <LoadOverlay />
    </div>
    <HeldChildren parentId={sessionId} />
  </>;
}

function JumpToEnd({ onClick }: { onClick: () => void }) {
  // The hover color can be translucent, so it is laid over the opaque background instead of replacing it.
  return (
    <button
      type="button"
      aria-label="Jump to the end"
      title="Jump to the end"
      className="jump-to-end absolute bottom-3 left-1/2 flex size-8 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-popover-border bg-popover text-popover-foreground shadow-popover hover:bg-linear-to-b hover:from-hover hover:to-hover focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-ring"
      id="jumpToEnd"
      onClick={onClick}
    >
      <ArrowDown size={16} aria-hidden="true" />
    </button>
  );
}

/** Covers the transcript during replay and transcript delivery until the extension ends loading; tabs stay usable. */
function LoadOverlay() {
  const loading = useSelector((state) => state.activeSession?.loading ?? false);
  return (
    <div
      className={`load-overlay ${loading ? 'visible flex' : 'hidden'} absolute inset-0 z-10 flex-col items-center justify-center gap-2.5 bg-background/88 text-md text-foreground backdrop-blur-[2px]`}
      id="loadOverlay"
      role="status"
      aria-live="polite"
    >
      <div className="label animate-pulse opacity-85 motion-reduce:animate-none">Loading transcript…</div>
    </div>
  );
}

/** The agent actions live in the Agents view alone, so this only points there. */
function EmptyState({ shown }: { shown: boolean }) {
  return (
    <div
      className="empty-state flex flex-1 items-center justify-center px-5 py-6 text-center text-sm text-muted-foreground"
      id="emptyState"
      style={shown ? undefined : { display: 'none' }}
    >
      Add or pick an agent in the Agents view to start a session.
    </div>
  );
}
