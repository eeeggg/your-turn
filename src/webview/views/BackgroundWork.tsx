import { use, useId, useRef, useState } from 'react';
import CircleStop from 'lucide-react/icons/circle-stop';
import { Chevron } from '@/webview/views/elements/Chevron';
import { IconButton } from '@/webview/views/elements/IconButton';
import { ChildTranscriptContext, useDispatch, useSelector } from '@/webview/views/StoreContext';
import type { ToolCall } from '@/webview/state/Transcript';

export function useBackgroundWork() {
  const child = use(ChildTranscriptContext);
  return useSelector((state) => child ? state.inspection?.background : state.background);
}

export function BackgroundStop({ kind, id, label, inline = false }: { kind: 'terminal' | 'tool_call'; id: string; label: string; inline?: boolean }) {
  const dispatch = useDispatch();
  const stop = () => dispatch({ type: 'cancelBackgroundWorkRequested', kind, id });
  return inline
    ? <IconButton small aria-label={`Stop ${label}`} title={`Stop ${label}`} className="text-failure" onClick={stop}><CircleStop size={14} aria-hidden="true" /></IconButton>
    : <button type="button" aria-label={`Stop ${label}`} className="shrink-0 cursor-pointer text-failure hover:underline" onClick={stop}>Stop</button>;
}

export function belongsToCall(item: { readonly kind: string; readonly id: string }, call: ToolCall): boolean {
  return item.kind === 'tool_call' ? item.id === call.toolCallId
    : item.kind === 'terminal' && call.content.some((part) => part.kind === 'terminal' && part.terminalId === item.id);
}

export function BackgroundWork() {
  const background = useBackgroundWork();
  const children = useSelector((state) => state.children);
  const open = useSelector((state) => state.backgroundExpanded === true);
  const dispatch = useDispatch();
  const [pointerFocus, setPointerFocus] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const itemsId = useId();
  if (!background) { return null; }
  const counts: readonly (readonly [number, string])[] = [[background.terminals, 'terminal'], [background.toolCalls, 'tool call'],
    [background.childSessions, 'child session'], [background.other, 'other item']];
  const text = counts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}${count === 1 ? '' : 's'}`).join(', ');
  if (!text) { return null; }
  const expanded = open && background.items.length > 0;
  // Browsers can keep :focus-visible after a pointer click on an already-focused control.
  const focusStyle = pointerFocus ? 'outline-none' : 'focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-ring';
  const rememberFocus = () => { returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; };
  // Unlike the usage details, only an explicit click or Escape closes the list; focus leaving it does not.
  const close = (restoreFocus: boolean) => {
    dispatch({ type: 'backgroundToggled', expanded: false });
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (!restoreFocus) { return; }
    if (target?.isConnected && !target.matches(':disabled')) {
      target.focus({ preventScroll: true });
      if (document.activeElement === target) { return; }
    }
    buttonRef.current?.focus({ preventScroll: true });
  };
  return <section aria-label="Background work" className="relative shrink-0 border-b border-border px-2 text-xs"
    onPointerDownCapture={() => setPointerFocus(true)}
    onKeyDownCapture={() => setPointerFocus(false)}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && expanded) {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    }}>
    <button ref={buttonRef} type="button" aria-expanded={expanded} aria-controls={expanded ? itemsId : undefined}
      className={`flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-sm px-1 py-0.5 text-left text-muted-foreground tabular-nums hover:bg-toolbar-hover hover:text-foreground ${focusStyle}`}
      onPointerDown={() => { if (!expanded) { rememberFocus(); } }}
      onClick={(event) => {
        if (expanded) { close(false); return; }
        if (event.detail === 0) { rememberFocus(); }
        dispatch({ type: 'backgroundToggled', expanded: true });
      }}>
      <span className="min-w-0 flex-1 wrap-anywhere">Background: {text}</span>
      <Chevron direction={expanded ? 'up' : 'down'} size={12} className="mt-0.5" />
    </button>
    {expanded && <div id={itemsId}
      className="absolute top-full right-0 left-0 z-100 mx-2 mt-1 max-h-[min(20rem,60vh)] overflow-y-auto rounded-md border border-popover-border bg-popover p-3 text-popover-foreground shadow-popover">
      <ul aria-label="Background work items" className="flex flex-col gap-y-2 leading-relaxed">
        {background.items.map(({ kind, id, label, cancellable }) => {
          const branch = kind === 'subagent' ? children?.find((child) => child.id === id)?.branchStop : undefined;
          return <li key={`${kind}:${id}`} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="min-w-0 wrap-anywhere">{kind === 'subagent' ? 'Child session' : kind === 'terminal' ? 'Terminal' : 'Tool call'}: {label}</span>
            {kind !== 'subagent' && cancellable && <BackgroundStop kind={kind} id={id} label={label} />}
            {branch && <button type="button" aria-label={`Stop branch: ${label}`} className="shrink-0 cursor-pointer text-failure hover:underline"
              onClick={() => dispatch({ type: 'cancelChildBranchRequested', id })}>Stop branch</button>}
            {branch && branch.cancellable < branch.active && <span className="text-muted-foreground">{branch.cancellable} of {branch.active} active sessions can be stopped directly.</span>}
          </li>;
        })}
      </ul>
    </div>}
  </section>;
}
