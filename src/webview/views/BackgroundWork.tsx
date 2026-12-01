import { use } from 'react';
import CircleStop from 'lucide-react/icons/circle-stop';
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
  const dispatch = useDispatch();
  if (!background) { return null; }
  const counts: readonly (readonly [number, string])[] = [[background.terminals, 'terminal'], [background.toolCalls, 'tool call'],
    [background.childSessions, 'child session'], [background.other, 'other item']];
  const text = counts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}${count === 1 ? '' : 's'}`).join(', ');
  return text ? <section aria-label="Background work" className="max-h-32 shrink-0 overflow-y-auto border-b border-border bg-muted px-3 py-1 text-sm">
    <div>Background work: {text}</div>
    {background.items.length > 0 && <ul>
      {background.items.map(({ kind, id, label, cancellable }) => {
        const branch = kind === 'subagent' ? children?.find((child) => child.id === id)?.branchStop : undefined;
        return <li key={`${kind}:${id}`} className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 wrap-anywhere">{kind === 'subagent' ? 'Child session' : kind === 'terminal' ? 'Terminal' : 'Tool call'}: {label}</span>
          {kind !== 'subagent' && cancellable && <BackgroundStop kind={kind} id={id} label={label} />}
          {branch && <button type="button" aria-label={`Stop branch: ${label}`} className="shrink-0 cursor-pointer text-failure hover:underline"
            onClick={() => dispatch({ type: 'cancelChildBranchRequested', id })}>Stop branch</button>}
          {branch && branch.cancellable < branch.active && <span>{branch.cancellable} of {branch.active} active sessions can be stopped directly.</span>}
        </li>;
      })}
    </ul>}
  </section> : null;
}
