import { memo } from 'react';
import { CompactionBlock, PlanView, QuestionRecordBlock, ThoughtBlock } from '@/webview/views/transcript/Blocks';
import { ChildEntry } from '@/webview/views/transcript/ChildRows';
import { AgentImageView, AgentMessageView, CopyableMessage } from '@/webview/views/transcript/Messages';
import { ToolCallList } from '@/webview/views/transcript/ToolCalls';
import { useTranscript } from '@/webview/views/transcript/hooks/useTranscript';
import {
  partShown,
  turnShown,
  type EntryId,
  type PartIndex,
  type TranscriptEntry,
  type Turn,
  type TurnPart,
} from '@/webview/state/Transcript';

export const Entry = memo(function Entry({ entry }: { entry: TranscriptEntry }) {
  switch (entry.kind) {
    case 'childAssignment':
    case 'childCompletion':
      return <ChildEntry entry={entry} />;
    case 'prompt':
      return (
        <CopyableMessage
          author="user"
          markdown={entry.text}
          className="max-w-[95%] rounded-lg px-3 py-2 leading-normal whitespace-pre-wrap wrap-anywhere self-end bg-primary text-primary-foreground"
        >
          {entry.text}
        </CopyableMessage>
      );
    case 'promptImage':
      return <AgentImageView src={entry.src} alt="Image in user prompt" reference={entry.reference} fallback={entry.fallback} />;
    case 'turn':
      return <TurnView turn={entry} />;
    case 'compaction':
      return <CompactionBlock compaction={entry} />;
    case 'question':
      return <QuestionRecordBlock record={entry.record} open={entry.open} />;
    case 'error':
      return (
        <div
          className="message error max-w-[95%] rounded-lg px-3 py-2 leading-normal whitespace-pre-wrap wrap-anywhere self-center border border-destructive-border bg-destructive text-destructive-foreground"
        >
          {entry.text}
        </div>
      );
  }
});

function TurnView({ turn }: { turn: Turn }) {
  const current = useTranscript((state) => state.currentTurn === turn.id);
  if (!turnShown(turn)) {
    return null;
  }
  const last = turn.parts.length - 1;
  return (
    <div className="turn flex max-w-[95%] flex-col gap-1 self-start">
      {turn.parts.map((part, index) => (
        <PartView key={index} turnId={turn.id} index={index} part={part} streaming={current && index === last} />
      ))}
    </div>
  );
}

const PartView = memo(function PartView({
  turnId,
  index,
  part,
  streaming,
}: {
  turnId: EntryId;
  index: PartIndex;
  part: TurnPart;
  streaming: boolean;
}) {
  if (!partShown(part)) {
    return null;
  }
  switch (part.kind) {
    case 'childAssignment':
    case 'childCompletion':
      return <ChildEntry entry={part} />;
    case 'message':
      return <AgentMessageView message={part} streaming={streaming} />;
    case 'image':
      return <AgentImageView src={part.src} reference={part.reference} fallback={part.fallback} />;
    case 'thought':
      return <ThoughtBlock turnId={turnId} index={index} thought={part} />;
    case 'toolCalls':
      return <ToolCallList turnId={turnId} index={index} group={part} />;
    case 'plan':
      return <PlanView plan={part} />;
    case 'compaction':
      return <CompactionBlock compaction={part} />;
    case 'question':
      return <QuestionRecordBlock record={part.record} open={part.open} />;
  }
});
