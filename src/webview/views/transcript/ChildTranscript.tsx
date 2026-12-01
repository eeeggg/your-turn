import { useSelector } from '@/webview/views/StoreContext';
import { BackgroundWork } from '@/webview/views/BackgroundWork';
import { HeldChildren } from '@/webview/views/transcript/ChildRows';
import { Entry } from '@/webview/views/transcript/Entry';
import { useTranscript } from '@/webview/views/transcript/hooks/useTranscript';

export function ChildTranscript() {
  const entries = useTranscript((state) => state.entries);
  const sessionId = useTranscript((state) => state.sessionId);
  const received = useSelector((state) => state.inspection?.received);
  return <>{received && <BackgroundWork />}<div tabIndex={-1} className="messages flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
    {!received ? <p role="status">Opening child transcript…</p> : entries.length === 0 && <p>No child transcript has been reported.</p>}
    {entries.map((entry) => <Entry key={entry.id} entry={entry} />)}
  </div>{received && <HeldChildren parentId={sessionId} />}</>;
}
