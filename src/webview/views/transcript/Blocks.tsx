import { memo, useMemo, useState } from 'react';
import ArrowRight from 'lucide-react/icons/arrow-right';
import Square from 'lucide-react/icons/square';
import SquareCheck from 'lucide-react/icons/square-check';
import type { LucideIcon } from 'lucide-react';
import { Chevron } from '@/webview/views/elements/Chevron';
import { DisclosureRow } from '@/webview/views/elements/DisclosureRow';
import type { PlanStepStatus, QuestionRecord } from '@/shared/WebviewMessages';
import { Markdown } from '@/webview/views/Markdown';
import { AgentImageView } from '@/webview/views/transcript/Messages';
import { useTranscriptDispatch } from '@/webview/views/transcript/hooks/useTranscript';
import {
  compactionBlocks,
  compactionSummary,
  thoughtSummary,
  type Compaction,
  type EntryId,
  type PartIndex,
  type Plan,
  type Thought,
} from '@/webview/state/Transcript';

export const QuestionRecordBlock = memo(function QuestionRecordBlock({ record, open }: { record: QuestionRecord; open: boolean }) {
  const dispatch = useTranscriptDispatch();
  const outcome = record.response.action === 'accept' ? 'Submitted' : record.response.action === 'decline' ? 'Declined' : 'Cancelled';
  return <details className="question-record mb-1 w-full max-w-full" open={open} onToggle={(event) => {
    if (event.target === event.currentTarget && event.currentTarget.open !== open) {
      dispatch({ type: 'questionRecordToggled', interactionId: record.interactionId, open: event.currentTarget.open });
    }
  }}>
    <DisclosureRow className="px-2 py-1 text-sm text-muted-foreground">
      <Chevron direction={open ? 'down' : 'right'} />
      Elicitation — {outcome}{record.title === null ? '' : `: ${record.title}`}
    </DisclosureRow>
    <div className="mt-1 space-y-2 rounded-md border border-border bg-muted px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere">
      <p className="text-muted-foreground">{record.agentName}</p>
      <p>{record.message}</p>
      {record.description !== null && <p>{record.description}</p>}
      {record.fields.map((field) => <div key={field.name} className="space-y-1">
        <p className="font-semibold">{field.title ?? field.name}{field.required ? ' *' : ''}</p>
        {field.description !== null && <p>{field.description}</p>}
        {field.choices?.map((choice) => <p key={choice.value}>{choice.title} ({JSON.stringify(choice.value)}){choice.description === null ? '' : ` — ${choice.description}`}</p>)}
      </div>)}
      {record.response.action === 'accept' ? <dl className="space-y-2">
        {Object.entries(record.response.content).map(([name, value]) => {
          const field = record.fields.find((field) => field.name === name);
          return <div key={name}><dt className="font-semibold">{field?.title ?? name}</dt><dd>{JSON.stringify(value)}</dd></div>;
        })}
      </dl> : <p>No answers sent.</p>}
    </div>
  </details>;
});

export const CompactionBlock = memo(function CompactionBlock({ compaction }: { compaction: Compaction }) {
  const dispatch = useTranscriptDispatch();
  const blocks = useMemo(() => compactionBlocks(compaction.summary), [compaction.summary]);
  const progressing = compaction.status === 'in_progress';
  const header = <>
    {progressing && <span aria-hidden="true" className="compaction-indicator inline-block size-1.5 flex-none animate-pulse motion-reduce:animate-none rounded-full bg-progress forced-colors:border forced-colors:border-current" />}
    {compactionSummary(compaction)}
  </>;
      const error = compaction.error !== null && compaction.error !== '' ? <CompactionError error={compaction.error} /> : null;
  if (blocks.length === 0) {
    return <div className="compaction-block mb-1 w-full max-w-full"><div className="compaction-header flex items-center gap-1.5 rounded-sm px-2 py-1 text-sm text-muted-foreground">{header}</div>{error}</div>;
  }
  return <><details
    className="compaction-block group mb-1 w-full max-w-full"
    open={compaction.open}
    onToggle={(event) => {
      if (event.target === event.currentTarget) {
        dispatch({ type: 'compactionToggled', compactionId: compaction.compactionId, open: event.currentTarget.open });
      }
    }}
  >
    <DisclosureRow className="compaction-header px-2 py-1 text-sm text-muted-foreground">
      <Chevron direction={compaction.open ? 'down' : 'right'} />
      {header}
    </DisclosureRow>
    {compaction.open && (
      <div className="compaction-content mt-1 rounded-md border border-border bg-muted px-3 py-2 text-[0.88em] leading-normal wrap-anywhere">
        {blocks.map((block, index) => block.kind === 'text'
          ? <div key={index}><Markdown text={block.text} streaming={progressing} /></div>
          : <div key={index} className="text-muted-foreground italic">Unsupported {block.type} content</div>)}
      </div>
    )}
  </details>{error}</>;
});

function CompactionError({ error }: { error: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="compaction-error mt-1 text-sm text-muted-foreground"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <DisclosureRow className="px-2 py-1">
        <Chevron direction={open ? 'down' : 'right'} />
        Reported error
      </DisclosureRow>
      <pre className="rounded-md border border-border bg-muted px-3 py-2 whitespace-pre-wrap wrap-anywhere">{error}</pre>
    </details>
  );
}

export const ThoughtBlock = memo(function ThoughtBlock({ turnId, index, thought }: { turnId: EntryId; index: PartIndex; thought: Thought }) {
  const dispatch = useTranscriptDispatch();
  const thinking = thought.endedAt === null;
  return (
    <details
      className={`thought-block ${thinking ? 'streaming ' : ''}group mb-1 w-full`}
      open={thought.open}
      onToggle={(event) => dispatch({ type: 'thoughtToggled', turnId, part: index, open: event.currentTarget.open })}
    >
      <DisclosureRow className="px-2 py-1 text-sm text-muted-foreground">
        <Chevron direction={thought.open ? 'down' : 'right'} />
        {thinking ? (
          <>
            <span aria-hidden="true" className="thought-indicator inline-block size-1.5 flex-none animate-pulse motion-reduce:animate-none rounded-full bg-progress forced-colors:border forced-colors:border-current" />{' '}
            Thinking…
          </>
        ) : (
          thoughtSummary(thought)
        )}
      </DisclosureRow>
      {thought.open && (
        <div
          className="thought-content mt-1 rounded-md border border-border bg-muted px-3 py-2 text-[0.88em] leading-normal text-muted-foreground italic whitespace-pre-wrap wrap-anywhere"
        >
          {thought.imageSrc === undefined ? <Markdown key={thought.markdownRevision ?? 0} text={thought.text} streaming={thinking} /> : <AgentImageView src={thought.imageSrc} alt="Image in agent thought" reference={thought.imageReference} fallback={thought.imageFallback} />}
        </div>
      )}
    </details>
  );
});

const planStepIcon: Record<PlanStepStatus, LucideIcon> = {
  pending: Square,
  running: ArrowRight,
  completed: SquareCheck,
};

const planStepColor: Record<PlanStepStatus, string> = {
  pending: 'text-muted-foreground',
  running: 'text-progress',
  completed: 'text-success',
};

const planStepLabel: Record<PlanStepStatus, string> = {
  pending: 'Pending',
  running: 'In progress',
  completed: 'Completed',
};

export function PlanView({ plan }: { plan: Plan }) {
  return (
    <div className="plan rounded-lg border border-border bg-muted px-3 py-2">
      <div className="plan-title mb-1.5 font-semibold">Plan</div>
      <ul className="m-0 list-none p-0">
        {plan.steps.map((step, index) => {
          const StepIcon = planStepIcon[step.status];
          return (
            <li
              key={index}
              className={`plan-entry flex items-start gap-1.5 py-0.5 ${step.status === 'completed' ? 'completed text-muted-foreground line-through' : ''}`}
            >
              <span
                className={`plan-icon mt-0.5 inline-flex size-3.5 flex-none items-center justify-center ${planStepColor[step.status]}`}
                aria-hidden="true"
              >
                <StepIcon size={14} />
              </span>
              <span className="sr-only">{`${planStepLabel[step.status]}: `}</span>
              <span>{step.text}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
