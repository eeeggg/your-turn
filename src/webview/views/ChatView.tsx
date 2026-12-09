import { useCallback, useLayoutEffect, useRef } from 'react';
import { BackgroundWork } from '@/webview/views/BackgroundWork';
import { InputArea } from '@/webview/views/InputArea';
import { SessionTabs } from '@/webview/views/SessionTabs';
import { ChildTranscriptContext, useDispatch, useSelector } from '@/webview/views/StoreContext';
import { ChildTranscript } from '@/webview/views/transcript/ChildTranscript';
import { OpenChildTranscript } from '@/webview/views/transcript/ChildRows';
import { TranscriptView } from '@/webview/views/transcript/TranscriptView';
import { Questions } from '@/webview/views/Questions';
import { QueuedPrompts } from '@/webview/views/QueuedPrompts';

/** The whole page of the chat view. */
export function ChatView() {
  const children = useSelector((state) => state.children);
  const path = useSelector((state) => state.inspection?.path);
  const received = useSelector((state) => state.inspection?.received);
  const childId = path?.at(-1);
  const dispatch = useDispatch();
  const parent = useRef<HTMLDivElement>(null);
  const focused = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const positions = useRef<{ entryId: number | string; expanded: boolean | undefined; scrollTop: number; held: boolean; following: boolean }[]>([]);
  const returning = useRef(false);
  const pendingReturn = useRef<(typeof positions.current)[number] | undefined>(undefined);
  const scrollPane = useCallback((child: boolean) => {
    return child ? focused.current?.querySelector<HTMLElement>('.messages') : parent.current?.querySelector<HTMLElement>('#transcriptScroll');
  }, []);
  const open = useCallback((id: string, entryId: number | string, expanded?: boolean, held = false) => {
    const pane = scrollPane(childId !== undefined);
    const scrollTop = pane?.scrollTop ?? 0;
    const following = pane ? childId === undefined ? pane.dataset['following'] === 'true'
      : pane.scrollHeight - pane.clientHeight - scrollTop <= 1 : false;
    positions.current.push({ entryId, expanded, scrollTop, held, following });
    dispatch({ type: 'childOpened', id });
  }, [childId, dispatch, scrollPane]);
  const restore = useCallback((position: (typeof positions.current)[number], child: boolean) => {
    const pane = scrollPane(child);
    const container = child ? focused.current : parent.current;
    const entry = typeof position.entryId === 'number'
      ? container?.querySelector<HTMLButtonElement>(`[data-child-entry="${position.entryId}"]`)
      : Array.from(container?.querySelectorAll<HTMLButtonElement>('[data-held-child]') ?? [])
        .find((button) => button.dataset['childBranch'] === position.entryId);
    const details = entry?.previousElementSibling;
    if (position.expanded !== undefined && details instanceof HTMLDetailsElement) { details.open = position.expanded; }
    if (position.held && pane && entry && !entry.hasAttribute('data-held-child') && position.following) {
      pane.scrollTop += entry.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom;
      entry.focus({ preventScroll: true });
      return;
    }
    if (pane) { pane.scrollTop = position.scrollTop; }
    if (position.held && pane && (!entry || (!entry.hasAttribute('data-held-child') && !isVisibleInPane(entry, pane)))) {
      pane.focus({ preventScroll: true });
      return;
    }
    (entry ?? back.current)?.focus({ preventScroll: true });
  }, [scrollPane]);
  useLayoutEffect(() => {
    if (!returning.current) {
      pendingReturn.current = undefined;
      if (childId === undefined) { positions.current = []; }
      else { back.current?.focus({ preventScroll: true }); }
      return;
    }
    returning.current = false;
    const position = positions.current.pop();
    if (!position) { return; }
    if (childId === undefined) { restore(position, false); }
    else { pendingReturn.current = position; }
  }, [childId, restore]);
  useLayoutEffect(() => {
    if (received && pendingReturn.current) {
      restore(pendingReturn.current, true);
      pendingReturn.current = undefined;
    }
  }, [childId, received, restore]);

  return (
    <OpenChildTranscript value={open}>
    <div id="chatLayers" className="relative flex min-h-0 flex-1 flex-col">
      <div id="parentChat" ref={parent} className="relative z-0 flex min-h-0 flex-1 flex-col" inert={childId !== undefined} aria-hidden={childId === undefined ? undefined : true}>
        <SessionTabs />
        <BackgroundWork />
        <TranscriptView />
        <Questions />
        <QueuedPrompts />
        <InputArea />
      </div>
      {childId !== undefined && <section ref={focused} aria-label="Child transcript" className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background">
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-2 text-sm">
          <button type="button" ref={back} className="cursor-pointer text-link underline focus-visible:outline-1 focus-visible:outline-ring"
            onClick={() => { returning.current = true; dispatch({ type: 'childBack' }); }}>Back</button>
          <h2 className="min-w-0 wrap-anywhere font-semibold">{children?.find((child) => child.id === childId)?.label ?? childId}</h2>
        </header>
        <ChildTranscriptContext value={true}>
          <ChildTranscript key={childId} />
        </ChildTranscriptContext>
      </section>}
    </div>
    </OpenChildTranscript>
  );
}

function isVisibleInPane(entry: HTMLElement, pane: HTMLElement): boolean {
  const row = entry.getBoundingClientRect();
  const viewport = pane.getBoundingClientRect();
  return row.top >= viewport.top && row.bottom <= viewport.bottom;
}

