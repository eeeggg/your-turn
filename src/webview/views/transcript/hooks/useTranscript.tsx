import { use } from 'react';
import { ChildTranscriptContext, useDispatch, useSelector } from '@/webview/views/StoreContext';
import type { TranscriptAction, TranscriptState } from '@/webview/state/Transcript';

export function useTranscript<T>(select: (state: TranscriptState) => T): T {
  const child = use(ChildTranscriptContext);
  return useSelector((state) => select(child && state.inspection ? state.inspection.transcript : state.transcript));
}

export function useTranscriptDispatch() {
  const child = use(ChildTranscriptContext);
  const dispatch = useDispatch();
  return (action: TranscriptAction) => dispatch(child ? { type: 'childTranscriptAction', action } : action);
}
