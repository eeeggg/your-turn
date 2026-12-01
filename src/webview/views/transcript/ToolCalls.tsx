import { memo, use, useId, useMemo } from 'react';
import Check from 'lucide-react/icons/check';
import CircleDashed from 'lucide-react/icons/circle-dashed';
import CircleDot from 'lucide-react/icons/circle-dot';
import X from 'lucide-react/icons/x';
import type { LucideIcon } from 'lucide-react';
import { Chevron } from '@/webview/views/elements/Chevron';
import { DisclosureRow } from '@/webview/views/elements/DisclosureRow';
import type { PresentationTarget, ToolCallStatus } from '@/shared/WebviewMessages';
import { Markdown } from '@/webview/views/Markdown';
import { ToolCallDiffView } from '@/webview/views/ToolCallDiffView';
import { ChildTranscriptContext } from '@/webview/views/StoreContext';
import { BackgroundStop, belongsToCall, useBackgroundWork } from '@/webview/views/BackgroundWork';
import { AgentImageView } from '@/webview/views/transcript/Messages';
import { useFollowing } from '@/webview/views/transcript/hooks/useFollowing';
import { useTranscript, useTranscriptDispatch } from '@/webview/views/transcript/hooks/useTranscript';
import {
  shownContent,
  type EntryId,
  type PartIndex,
  type ShownBlock,
  type ToolCall,
  type ToolCallGroup,
} from '@/webview/state/Transcript';

export const ToolCallList = memo(function ToolCallList({ turnId, index, group }: { turnId: EntryId; index: PartIndex; group: ToolCallGroup }) {
  const dispatch = useTranscriptDispatch();
  const child = use(ChildTranscriptContext);
  const instance = useId();
  const listId = child ? instance : `tc-list-${turnId}-${index}`;
  const { toolCalls } = group;
  const background = useBackgroundWork();
  const override = useTranscript((state) => state.toolGroupOverrides.get(`${turnId}:${toolCalls[0]?.toolCallId ?? ''}`));
  const active = background?.items.some((item) => !item.ended && toolCalls.some((call) => belongsToCall(item, call)));
  const collapsed = override ?? (group.collapsed && !active);
  const count = toolCalls.length;
  return (
    <div className="turn-tools my-0.5 flex flex-col gap-0.5 border-l-2 border-border pl-2.5">
      <button
        type="button"
        className="turn-tools-summary flex cursor-pointer items-center gap-1.5 py-0.5 text-xs text-muted-foreground select-none hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring"
        aria-expanded={!collapsed}
        aria-controls={listId}
        onClick={() => dispatch({ type: 'toolCallsToggled', turnId, part: index, collapsed: !collapsed })}
      >
        <Chevron direction={collapsed ? 'right' : 'down'} />
        {`${count} tool call${count === 1 ? '' : 's'}`}
      </button>
      <div id={listId} className={collapsed ? 'turn-tools-list collapsed hidden' : 'turn-tools-list'}>
        {!collapsed && toolCalls.map((call) => (
          <ToolCallView key={call.toolCallId} turnId={turnId} call={call} />
        ))}
      </div>
    </div>
  );
});

/** Its body is mounted only while it is open, keeping closed tool calls lightweight. */
const ToolCallView = memo(function ToolCallView({ turnId, call }: { turnId: EntryId; call: ToolCall }) {
  const dispatch = useTranscriptDispatch();
  const commandSource = useTranscript((state) => firstCommandSource(call.content, state.terminals));
  const child = use(ChildTranscriptContext);
  const identity = useTranscript((state) => child ? undefined : state.projection?.target);
  const title = call.title || 'Tool Call';
  const background = useBackgroundWork();
  const active = background?.items.filter((item) => !item.ended && belongsToCall(item, call));
  const stops = active?.filter((item) => item.cancellable);
  const status = active?.length ? 'running' : call.status;
  const StatusIcon = statusIcon[status];
  return (
    <div className={stops?.length ? 'flex items-start gap-2' : 'contents'}><details
      className={`tool-call-inline rounded-sm bg-muted px-1.5 py-0.75 text-sm opacity-85 open:opacity-100${stops?.length ? ' min-w-0 flex-1' : ''}`}
      id={child ? undefined : `tc-${call.toolCallId}`}
      open={call.open}
      onToggle={(event) =>
        dispatch({ type: 'toolCallToggled', turnId, toolCallId: call.toolCallId, open: event.currentTarget.open })
      }
    >
      <DisclosureRow
        className="tc-summary"
        data-vscode-context={!child && commandSource !== undefined ? commandOutputContext(commandSource, identity, call.toolCallId, title) : undefined}
      >
        <span
          className={`tc-icon ${status} inline-flex size-3.5 flex-none items-center justify-center ${statusColor[status]}`}
          aria-hidden="true"
        >
          <StatusIcon
            size={14}
            className={status === 'running' ? 'animate-pulse motion-reduce:animate-none' : undefined}
          />
        </span>
        <span className="sr-only">{`${statusLabel[status]}: `}</span>
        <span className={`tc-title min-w-0 flex-1 ${call.open ? 'whitespace-pre-wrap wrap-anywhere' : 'truncate'}`}>{title}</span>
      </DisclosureRow>
      {call.open && <ToolCallBody call={call} identity={identity} title={title} />}
    </details>{stops?.map(({ kind, id, label }) => kind !== 'subagent' && <BackgroundStop key={`${kind}:${id}`} kind={kind} id={id} label={label} inline />)}</div>
  );
});

function ToolCallBody({ call, identity, title }: { call: ToolCall; identity: PresentationTarget | undefined; title: string }) {
  const terminals = useTranscript((state) => state.terminals);
  const sessionEnded = useTranscript((state) => state.sessionEnded);
  const { blocks, truncated } = useMemo(
    () => shownContent(call.content, { terminals, sessionEnded }, true),
    [call.content, terminals, sessionEnded],
  );
  const { paneRef, contentRef } = useFollowing({ spring: false });
  return (
    <div className="tc-body mt-1 border-t border-border pt-1" style={blocks.length === 0 ? { display: 'none' } : undefined}>
      <div ref={paneRef} className="tc-body-content max-h-80 overflow-y-auto font-mono text-[0.95em] leading-[1.45] opacity-90">
        <div ref={contentRef} className="tc-body-inner">
          {blocks.map((block, index) => {
            switch (block.kind) {
              case 'text':
                return (
                  <div key={index} className="tc-body-block mb-1 last:mb-0 whitespace-pre-wrap wrap-anywhere">
                    <Markdown key={call.markdownRevision ?? 0} text={block.text} streaming={call.status === 'running'} />
                  </div>
                );
              case 'image':
                return <AgentImageView key={index} src={block.src} alt="Image in tool output" reference={block.reference} fallback={block.fallback} />;
              case 'command':
                return <CommandOutputView key={index} block={block} identity={identity} toolCallId={call.toolCallId} title={title} />;
              case 'diff':
                return <ToolCallDiffView key={index} files={block.files} toolCallId={call.toolCallId} firstFile={block.firstFile} />;
            }
          })}
          {truncated && <div className="tc-body-truncated mt-1 text-muted-foreground italic">... (output truncated)</div>}
        </div>
      </div>
    </div>
  );
}

type CommandBlock = Extract<ShownBlock, { kind: 'command' }>;

function firstCommandSource(
  content: ToolCall['content'],
  terminals: ReadonlyMap<string, unknown>,
): string | null | undefined {
  for (const item of content) {
    if (item.kind === 'commandOutput') {
      return null;
    }
    if (item.kind === 'terminal' && terminals.has(item.terminalId)) {
      return item.terminalId;
    }
  }
  return undefined;
}

/**
 * What Open in Terminal reads, which `package.json` contributes to `webview/context` for a right-click on the command's
 * output or its tool call's title; VS Code's own items stay, so the output can be copied.
 */
function commandOutputContext(terminalId: string | null, identity: PresentationTarget | undefined, toolCallId: string, title: string): string | undefined {
  if (!identity) {
    return undefined;
  }
  const source = terminalId !== null ? { yourTurnTerminalId: terminalId } : { yourTurnToolCallId: toolCallId };
  return JSON.stringify({ webviewSection: 'commandOutput', yourTurnTarget: identity, yourTurnTitle: title, ...source });
}

function CommandOutputView({ block, identity, toolCallId, title }: {
  block: CommandBlock;
  identity: PresentationTarget | undefined;
  toolCallId: string;
  title: string;
}) {
  return (
    <div className="tc-command mb-1 last:mb-0" data-vscode-context={commandOutputContext(block.terminalId, identity, toolCallId, title)}>
      {block.truncated && <div className="tc-command-cut mb-1 text-muted-foreground italic">Earlier output not shown</div>}
      {block.text && <div className="tc-command-text whitespace-pre-wrap wrap-anywhere">{block.text}</div>}
      {block.status === 'disconnected' && (
        <div className="tc-command-disconnected mt-1 text-muted-foreground italic">The agent disconnected before the command finished.</div>
      )}
      {block.failure && <div className="tc-command-failure mt-1 text-failure">{block.failure}</div>}
    </div>
  );
}

const statusIcon: Record<ToolCallStatus, LucideIcon> = {
  pending: CircleDashed,
  running: CircleDot,
  completed: Check,
  failed: X,
};

const statusLabel: Record<ToolCallStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
};

const statusColor: Record<ToolCallStatus, string> = {
  pending: 'text-pending',
  running: 'text-progress',
  completed: 'text-success',
  failed: 'text-failure',
};
