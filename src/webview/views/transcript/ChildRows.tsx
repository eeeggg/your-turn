import { createContext, use, useId, useRef, useState } from 'react';
import CircleAlert from 'lucide-react/icons/circle-alert';
import CircleCheck from 'lucide-react/icons/circle-check';
import CircleDot from 'lucide-react/icons/circle-dot';
import CircleMinus from 'lucide-react/icons/circle-minus';
import CircleStop from 'lucide-react/icons/circle-stop';
import CircleX from 'lucide-react/icons/circle-x';
import SquareArrowRightExit from 'lucide-react/icons/square-arrow-right-exit';
import { Chevron } from '@/webview/views/elements/Chevron';
import { DisclosureRow } from '@/webview/views/elements/DisclosureRow';
import { IconButton } from '@/webview/views/elements/IconButton';
import { useDispatch, useSelector } from '@/webview/views/StoreContext';
import type { ChildCompletion, TranscriptEntry } from '@/webview/state/Transcript';

export const OpenChildTranscript = createContext<((id: string, entryId: number | string, expanded?: boolean, held?: boolean) => void) | null>(null);

const childRow = 'child-row relative min-w-0 border-l-2 border-subagent-accent pl-2.5';
const childFrame = 'rounded-sm bg-muted py-0.75 text-sm';
const childHeader = 'flex min-h-5 items-center gap-1.5 pr-7';
const childTitle = 'min-w-0 flex-1 truncate';
const childOpen = 'absolute top-0.75 right-1.5 text-link';

export function ChildEntry({ entry }: { entry: ChildCompletion | Extract<TranscriptEntry, { kind: 'childAssignment' }> }) {
  const open = use(OpenChildTranscript);
  const assignment = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(false);
  const label = useSelector((state) => state.children?.find(({ id }) => id === entry.childId)?.label);
  const title = label ?? entry.childId;
  if (entry.kind === 'childAssignment') {
    const expandable = Boolean(entry.text?.trim());
    const header = <>
      <Chevron direction={expandable && expanded ? 'down' : 'right'} className={expandable ? '' : 'text-muted-foreground'} />
      <span className={childTitle}>{title} — {entry.text === null ? 'Announced' : 'Assigned'}</span>
    </>;
    return <div className={childRow}>
      {expandable ? <details ref={assignment} className={childFrame} onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <DisclosureRow className={childHeader}>{header}</DisclosureRow>
        <div className="tc-body mt-1 border-t border-border pt-1 px-1.5">
          <div className="tc-body-content max-h-80 overflow-y-auto font-mono text-[0.95em] leading-[1.45] opacity-90 whitespace-pre-wrap wrap-anywhere">{entry.text}</div>
        </div>
      </details> : <div className={childFrame}><div className={childHeader}>{header}</div></div>}
      <IconButton small aria-label="Open child transcript" title={`Open ${title} transcript`}
        data-child-entry={entry.id} disabled={!open || label === undefined}
        className={childOpen}
        onClick={() => open?.(entry.childId, entry.id, assignment.current?.open)}>
        <SquareArrowRightExit size={14} aria-hidden="true" />
      </IconButton>
    </div>;
  }
  return <ChildSummary childId={entry.childId} entryId={entry.id} stopReason={entry.stopReason} foregroundOnly={entry.descendantsActive === true}
    toolCallCount={entry.toolCallCount} />;
}

function ChildSummary({ childId, entryId, activity, stopReason: reason, foregroundOnly, descendants, toolCallCount, branchStop }: { childId: string; entryId: number | string;
  activity?: 'running' | 'requiresAction'; stopReason?: string | null; foregroundOnly?: boolean;
  descendants?: { readonly running: number; readonly requiresAction: number }; toolCallCount?: number | undefined;
  branchStop?: { readonly cancellable: number; readonly active: number } | undefined }) {
  const open = use(OpenChildTranscript);
  const dispatch = useDispatch();
  const coverageId = useId();
  const label = useSelector((state) => state.children?.find(({ id }) => id === childId)?.label);
  const title = label ?? childId;
  const status = reason === 'end_turn' ? foregroundOnly ? 'Turn ended' : 'Finished' : reason === 'cancelled' ? 'Cancelled' : reason === 'error' ? 'Failed'
    : reason === 'max_tokens' ? 'Token limit reached' : reason === 'max_turn_requests' ? 'Turn request limit reached'
      : reason === 'refusal' ? 'Refused' : reason === null ? 'Stopped (no reason reported)' : reason === undefined
        ? activity === 'running' ? 'Running' : activity === 'requiresAction' ? 'Requires action' : 'Active descendants' : `Stopped (${reason})`;
  const running = activity === 'running' || (activity === undefined && (descendants?.running ?? 0) > 0);
  const Icon = activity === 'requiresAction' || (descendants?.requiresAction ?? 0) > 0 ? CircleAlert : running ? CircleDot : reason === 'end_turn' ? CircleCheck
    : reason === 'cancelled' ? CircleStop : reason === 'error' ? CircleX : CircleMinus;
  const counts = [
    descendants?.running ? `${descendants.running} descendant${descendants.running === 1 ? '' : 's'} working` : '',
    descendants?.requiresAction ? `${descendants.requiresAction} descendant${descendants.requiresAction === 1 ? ' needs' : 's need'} action` : '',
    toolCallCount ? `${toolCallCount} tool call${toolCallCount === 1 ? '' : 's'}` : '',
  ].filter(Boolean).map((count) => ` · ${count}`).join('');
  const held = reason === undefined;
  const partial = branchStop && branchStop.cancellable < branchStop.active;
  return <div className={childRow}>
    <div className={childFrame}>
      <div className={childHeader}>
        <Icon size={14} aria-hidden="true" className={Icon === CircleDot ? 'flex-none animate-pulse text-progress motion-reduce:animate-none' : 'flex-none text-muted-foreground'} />
        <span className={childTitle}>{title}{!held && ` — ${status}`}{counts}</span>
        {branchStop && <IconButton small aria-label={`Stop branch: ${title}`} title={`Stop branch: ${title}`}
          aria-describedby={partial ? coverageId : undefined}
          className="text-failure"
          onClick={() => dispatch({ type: 'cancelChildBranchRequested', id: childId })}>
          <CircleStop size={14} aria-hidden="true" />
        </IconButton>}
      </div>
      {partial && <div id={coverageId} className="pl-5 pr-1.5 text-xs text-muted-foreground">
        {branchStop.cancellable} of {branchStop.active} active sessions can be stopped directly.
      </div>}
    </div>
    <IconButton small aria-label={`${title} — ${status}${counts}`} title={`Open ${title} transcript (${status}${counts})`}
      data-child-entry={entryId} data-held-child={held ? '' : undefined} data-child-branch={held ? `branch:${childId}` : undefined}
      disabled={!open || label === undefined}
      className={childOpen} onClick={() => open?.(childId, entryId, undefined, held)}>
      <SquareArrowRightExit size={14} aria-hidden="true" />
    </IconButton>
  </div>;
}

export function HeldChildren({ parentId }: { parentId: string | null | undefined }) {
  const children = useSelector((state) => state.children);
  const held = children?.filter((child) => child.parentId === parentId && (child.held ?? child.descendants) !== undefined);
  return held?.length ? <section aria-label="Active child sessions" className="flex max-h-32 shrink-0 flex-col gap-1 overflow-y-auto px-3 py-1">
    {held.map(({ id, held, descendants, toolCallCount, branchStop }) => <ChildSummary key={id} childId={id} entryId={held?.entryId ?? `branch:${id}`} toolCallCount={toolCallCount} branchStop={branchStop}
      {...(held ? { activity: held.status } : {})} {...(descendants ? { descendants } : {})} />)}
  </section> : null;
}
