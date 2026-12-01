import type { ExtensionToWebviewMessage, WebviewToExtensionMessage } from '@/shared/WebviewMessages';
import { contentApplied, initialState, update, type Action, type RootState } from '@/webview/state/RootState';
import { createStore, type Store } from '@/webview/state/Store';

/**
 * The webview's only link to the extension: it creates the store, posts the store's outgoing webview messages, and
 * dispatches the extension's. `commit` applies one action; the entry uses it to choose how React renders the change.
 * `start` listens for the extension's messages and tells it the webview is ready.
 */
export function connect(commit: (action: Action, apply: () => void) => void): { store: Store<RootState, Action>; start: () => void } {
  // VS Code throws if a page calls acquireVsCodeApi twice.
  const api = acquireVsCodeApi();
  const postMessage = (message: WebviewToExtensionMessage) => api.postMessage(message);

  let pendingComposer: Extract<WebviewToExtensionMessage, { type: 'composerEdited' }> | undefined;
  let composerTimer: ReturnType<typeof setTimeout> | undefined;
  let editingComposer = false;

  function flushComposer(): void {
    if (composerTimer !== undefined) { clearTimeout(composerTimer); composerTimer = undefined; }
    const pending = pendingComposer;
    pendingComposer = undefined;
    if (pending) { postMessage(pending); }
  }

  const posting = createStore(initialState, update, (message) => {
    if (message.type === 'composerEdited' && editingComposer) {
      if (composerTimer !== undefined) { clearTimeout(composerTimer); }
      pendingComposer = message;
      composerTimer = setTimeout(flushComposer, 200);
      return;
    }
    if (message.type === 'composerEdited' || message.type === 'sendPrompt'
      || message.type === 'selectSessionTab' || message.type === 'closeSessionTab') { flushComposer(); }
    postMessage(message);
  });

  const store: Store<RootState, Action> = {
    ...posting,
    dispatch: (action) => {
      if (action.type === 'promptSent' || action.type === 'slashCommandChosen') { flushComposer(); }
      editingComposer = action.type === 'promptEdited';
      try {
        commit(action, () => posting.dispatch(action));
      } finally { editingComposer = false; }
    },
  };

  const pendingApplied = new Map<number, NonNullable<ReturnType<typeof contentApplied>>>();
  let appliedTimer: ReturnType<typeof setTimeout> | undefined;

  function start(): void {
    window.addEventListener('pagehide', flushComposer);
    window.addEventListener('message', (event: MessageEvent<ExtensionToWebviewMessage>) => {
      const message = event.data;
      if (message.type === 'viewSnapshot' || (message.type === 'contentSnapshot' && message.readingRequest === undefined)) { flushComposer(); }
      const previousProjection = store.getSnapshot().transcript.projection?.target.projection;
      store.dispatch(message);
      const applied = contentApplied(store.getSnapshot(), message);
      if (applied) {
        if (message.type === 'contentPatch' && message.baseTarget && applied.target.projection !== previousProjection) { flushComposer(); }
        pendingApplied.set(applied.target.projection, applied);
        appliedTimer ??= setTimeout(() => {
          appliedTimer = undefined;
          for (const receipt of pendingApplied.values()) { postMessage(receipt); }
          pendingApplied.clear();
        }, 50);
      }
    });
    postMessage({ type: 'ready' });
  }

  return { store, start };
}
