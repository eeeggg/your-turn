// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import type {
  DiffFile,
  ToolCallContent,
  WebviewToExtensionMessage
} from '@/shared/WebviewMessages';
import { ChatView } from '@/webview/views/ChatView';
import { initialState, update } from '@/webview/state/RootState';
import { createStore } from '@/webview/state/Store';
import { StoreContext } from '@/webview/views/StoreContext';
import { hookClasses } from '@tests/hookClasses';
import { setup as retainedSession, sessionInfo } from '@tests/unit/core/ChatViewControllerTestSupport';
import { ContentProjection, isContentReport, type ContentReport, type FixtureAction } from '@tests/ContentProjection';
const SESSION_ID = 'ddcb43e9-df3c-4604-8444-be1fb55dcdfa';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  followingPanes.all.length = 0;
});

/** A file as the extension sends it; by default one it reported no lines of. */
const diffFile = (file: Partial<DiffFile> & Pick<DiffFile, 'operation' | 'path'>): DiffFile => ({
  oldPath: null,
  added: 0,
  removed: 0,
  hunks: [],
  note: null,
  opens: 'file',
  ...file,
});

// jsdom has no layout to scroll. The controller's rule has its own tests in Following.test.ts; this records each pane
// a view hands it and lets a test decide when the user is Following. The transcript's is the one with the spring.
const followingPanes = vi.hoisted(() => {
  interface Pane {
    pane: HTMLElement;
    content: HTMLElement;
    spring: boolean;
    disposed: boolean;
    /** Whether the user is Following, which the controller decides from their scrolling. */
    setFollowing: (following: boolean) => void;
  }
  return { all: [] as Pane[], follow: vi.fn() };
});
vi.mock('@/webview/views/transcript/Following', () => ({
  createFollowing: (pane: HTMLElement, content: HTMLElement, { spring, onChange }: { spring: boolean; onChange: (following: boolean) => void }) => {
    let following = true;
    const record = {
      pane, content, spring, disposed: false,
      setFollowing: (value: boolean) => {
        following = value;
        onChange(value);
      },
    };
    followingPanes.all.push(record);
    return {
      follow: () => {
        followingPanes.follow();
        record.setFollowing(true);
      },
      get following() { return following; },
      dispose: () => { record.disposed = true; },
    };
  },
}));
const livePanes = () => followingPanes.all.filter((pane) => !pane.disposed);
const transcriptFollowing = {
  get current() {
    const [transcript, ...others] = livePanes().filter((pane) => pane.spring);
    if (!transcript || others.length > 0) { throw new Error('expected one transcript pane'); }
    return transcript;
  },
  get pane() { return this.current.pane; },
  get content() { return this.current.content; },
  follow: followingPanes.follow,
  setFollowing(following: boolean) { this.current.setFollowing(following); },
};
const toolOutputFollowing = () => livePanes().filter((pane) => !pane.spring);

type ToolCallReport = Omit<Extract<ContentReport, { type: 'toolCall' }>, 'type'>;

function renderChatView(retained = false) {
  const posted: WebviewToExtensionMessage[] = [];
  const composerEdits: Extract<WebviewToExtensionMessage, { type: 'composerEdited' }>[] = [];
  let time = 0;
  const content = new ContentProjection();
  const store = createStore(initialState, update, (message: WebviewToExtensionMessage) => {
    if (message.type === 'composerEdited') {
      composerEdits.push(message);
      runtime?.sessions.editComposer(message.target, message.target.generation, message.revision, message.text);
      return;
    }
    posted.push(message);
    if (runtime) { void runtime.controller.handleMessage(message); }
  }, () => time);
  const runtime = retained ? retainedSession(undefined, (sessions) => { for (const prompt of sessions.prompts.splice(0)) { prompt.reply.resolve(undefined); } }) : undefined;
  if (runtime) {
    runtime.sessions.session = sessionInfo({ sessionId: SESSION_ID, agentName: 'Fake' });
    runtime.sessions.activeId = SESSION_ID;
    const publish = runtime.environment.post.bind(runtime.environment);
    runtime.environment.post = (message) => {
      publish(message);
      if (message.type === 'viewSnapshot' || message.type === 'contentSnapshot' || message.type === 'contentPatch') { dispatch(structuredClone(message)); }
    };
  }
  const dispatch = store.dispatch;
  const dispatchAction = (action: FixtureAction) => {
    const registration = runtime?.sessions.session;
    if (runtime && registration && (action.type === 'agentText' || action.type === 'plan' || action.type === 'error')) {
      if (action.type === 'plan') { runtime.sessions.retained.accept(registration, { kind: 'plan', steps: action.steps }, time); }
      else if (action.type === 'agentText') { runtime.sessions.retained.accept(registration, { kind: 'agentText', messageId: action.messageId, text: action.text }, time); }
      else { runtime.sessions.retained.promptFailed(registration, action.message); }
      runtime.controller.notifyActiveSessionChanged();
      return;
    }
    if (runtime?.sessions.session && action.type === 'promptEnd') {
      runtime.sessions.finishProjectedTurn(time);
    }
    const projected = !runtime ? content.project(action, store.getSnapshot().transcript, time, store.getSnapshot().activeSession?.turnRunning, store.getSnapshot().activeSession?.loading) : undefined;
    if (projected) { dispatch(projected); }
    if (!isContentReport(action)) { dispatch(action); }
    if (runtime && action.type === 'promptEnd') {
      dispatch({ type: 'foregroundActivity', running: runtime.controller.hasRunningTurn });
    }
  };
  store.dispatch = dispatchAction;
  const send = (...actions: FixtureAction[]) => act(() => actions.forEach(dispatchAction));
  const { container } = render(
    <StoreContext value={store}>
      <ChatView />
    </StoreContext>,
  );
  const part = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const found = container.querySelector<T>(selector);
    if (!found) {
      throw new Error(`nothing matches ${selector}`);
    }
    return found;
  };
  return {
    container,
    store,
    send,
    part,
    all: (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)],
    at: (now: number) => {
      time = now;
    },
    connect: () => {
      send({
        type: 'state',
        activeSessionId: SESSION_ID,
        session: { sessionId: SESSION_ID, agentName: 'Fake', cwd: '/work', pickers: [], commands: [] },
      });
      if (runtime?.sessions.session) {
        const registration = runtime.sessions.session;
        act(() => {
          runtime.sessions.retained.attach(registration);
          runtime.controller.notifyActiveSessionChanged();
        });
      }
    },
  target: () => store.getSnapshot().transcript.projection?.target,
    assign: (childId: string, text: string, senderId = SESSION_ID) => {
      const registration = runtime?.sessions.session;
      if (!runtime || !registration) { throw new Error('Missing retained session'); }
      const update = { kind: 'sessionMessage' as const, messageId: 'assignment', senderId, recipientId: childId, text };
      act(() => {
        if (senderId === registration.sessionId) { runtime.sessions.retained.accept(registration, update, time); }
        else {
          const origin = { sourceId: registration.agentId, identity: { configuredName: registration.agentName, sessionId: senderId } };
          runtime.sessions.retained.acceptChild(origin, update, time, () => true);
        }
      });
    },
    childActivity: (childId: string, state: 'running' | 'requiresAction' | 'idle') => {
      const registration = runtime?.sessions.session;
      if (!runtime || !registration) { throw new Error('Missing retained session'); }
      act(() => {
        runtime.sessions.retained.acceptChild({ identity: { configuredName: registration.agentName, sessionId: childId },
          sourceId: registration.agentId }, state === 'idle' ? { kind: 'foreground', state, stopReason: 'end_turn' } : { kind: 'foreground', state }, time, () => true);
      });
    },
    childToolCall: (childId: string, toolCallId: string, status: 'running' | 'completed' = 'running') => {
      const registration = runtime?.sessions.session;
      if (!runtime || !registration) { throw new Error('Missing retained session'); }
      act(() => {
        runtime.sessions.retained.acceptChild({ identity: { configuredName: registration.agentName, sessionId: childId },
          sourceId: registration.agentId }, { kind: 'toolCall', toolCallId, status }, time, () => true);
      });
    },
    childStop: (childId: string) => {
      const registration = runtime?.sessions.session;
      if (!runtime || !registration) { throw new Error('Missing retained session'); }
      act(() => {
        const origin = { identity: { configuredName: registration.agentName, sessionId: childId }, sourceId: registration.agentId };
        runtime.sessions.retained.acceptChild(origin, { kind: 'foreground', state: 'running' }, time, () => true);
        runtime.sessions.retained.acceptChild(origin, { kind: 'foreground', state: 'idle', stopReason: 'cancelled' }, time, () => true);
      });
    },
    child: (parentId: string, childId: string, title: string, text: string, cancellable = false) => {
      if (!runtime) { throw new Error('Missing retained session'); }
      const { sessions } = runtime;
      const registration = sessions.session;
      if (!registration) { throw new Error('Missing retained session'); }
      const origin = (sessionId: string) => ({ identity: { configuredName: registration.agentName, sessionId }, sourceId: registration.agentId });
      act(() => {
        const announcement = { kind: 'childSession' as const, childId, title, cancellable };
        if (parentId === SESSION_ID) { sessions.retained.accept(registration, announcement, time); }
        else { sessions.retained.acceptChild(origin(parentId), announcement, time, () => true); }
        sessions.retained.acceptChild(origin(childId), { kind: 'agentText', messageId: null, text }, time, () => true);
      });
    },
    answer: (text: string) => {
      const registration = runtime?.sessions.session;
      if (runtime && registration) {
        act(() => {
          runtime.sessions.retained.accept(registration, { kind: 'agentText', messageId: null, text }, time);
          runtime.controller.notifyActiveSessionChanged();
        });
      } else { send({ type: 'agentText', messageId: null, text }); }
    },
    thought: (text: string) => send({ type: 'thoughtText', messageId: null, text }),
    toolCall: (report: ToolCallReport) => send({ type: 'toolCall', ...report }),
    takePosted: () => posted.splice(0),
    backgroundTool: (update?: 'complete' | 'group' | 'terminalExit') => {
      const registration = runtime?.sessions.session;
      if (!runtime || !registration) { throw new Error('Missing retained session'); }
      act(() => {
        if (update === 'terminalExit') {
          runtime.sessions.retained.accept(registration, { kind: 'terminal', terminalId: 'watch', exitStatus: { exitCode: 0, signal: null } }, time);
          return;
        }
        if (update === 'complete') {
          runtime.sessions.retained.accept(registration, { kind: 'toolCall', toolCallId: 'watch', status: 'completed' }, time);
          return;
        }
        if (update === 'group') {
          for (const id of ['one', 'two', 'three']) {
            runtime.sessions.retained.accept(registration, { kind: 'toolCall', toolCallId: id, status: 'completed' }, time);
          }
          runtime.sessions.retained.accept(registration, { kind: 'toolCall', toolCallId: 'watch', title: 'Watch files', status: 'completed', content: [{ kind: 'terminal', terminalId: 'watch' }] }, time);
          runtime.sessions.retained.accept(registration, { kind: 'terminal', terminalId: 'watch', cancellable: true }, time);
        } else {
          runtime.sessions.retained.accept(registration, { kind: 'toolCall', toolCallId: 'watch', title: 'Watch files', status: 'pending', cancellable: true }, time);
        }
        runtime.sessions.retained.accept(registration, { kind: 'foreground', state: 'idle', background: [{ kind: update === 'group' ? 'terminal' : 'tool_call', id: 'watch' }] }, time);
      });
    },
    background: (background?: readonly ('terminal' | 'tool_call' | 'subagent' | 'other')[], sessionId = SESSION_ID) => {
      const registration = runtime?.sessions.session;
      if (!runtime || !registration) { throw new Error('Missing retained session'); }
      const update = { kind: 'foreground', state: 'idle', ...(background ? { background: background.map((kind, index) =>
        kind === 'other' ? { kind } : { kind, id: `item-${index}` }) } : {}) } as const;
      act(() => {
        if (sessionId === SESSION_ID) { runtime.sessions.retained.accept(registration, update, time); }
        else { runtime.sessions.retained.acceptChild({ identity: { configuredName: registration.agentName, sessionId },
          sourceId: registration.agentId }, update, time, () => true); }
      });
    },
    cancelChildBranch: runtime?.sessions.cancelChildBranch,
    takeComposerEdits: () => composerEdits.splice(0),
  };
}

const retainedQueueView = () => renderChatView(true);

const backgroundToggle = (container: HTMLElement = document.body) =>
  within(container).getByRole('button', { name: /^Background: / });
const backgroundItems = (container: HTMLElement = document.body) => within(container).queryByRole('list', { name: 'Background work items' });

it('pins the latest reported background work above the scroll pane while the root is idle', () => {
  const chat = renderChatView(true);
  chat.connect();
  expect(screen.queryByText(/^Background:/)).toBeNull();
  chat.background(['terminal', 'tool_call', 'subagent', 'subagent', 'other']);
  const summary = screen.getByText('Background: 1 terminal, 1 tool call, 2 child sessions, 1 other item');
  expect(document.querySelector('#transcriptScroll')?.contains(summary)).toBe(false);
  const scroll = document.querySelector('#transcriptScroll');
  if (!scroll) { throw new Error('Missing transcript scroll pane'); }
  expect(summary.compareDocumentPosition(scroll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel current turn' }).disabled).toBe(true);
  expect(screen.queryByRole('region', { name: 'Active child sessions' })).toBeNull();
  chat.background(['tool_call']);
  expect(screen.getByText('Background: 1 tool call')).toBeTruthy();
  chat.background([]);
  expect(screen.queryByText(/^Background:/)).toBeNull();
  chat.background(['terminal']);
  chat.background();
  expect(screen.queryByText(/^Background:/)).toBeNull();
});

it('collapses background work to one usage-style row and floats its items only while expanded', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.background(['terminal', 'subagent']);
  const region = screen.getByRole('region', { name: 'Background work' });
  const toggle = backgroundToggle(region);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.getAttribute('aria-controls')).toBeNull();
  expect(toggle.className).toMatch(/\btext-muted-foreground\b/);
  expect(toggle.className).toMatch(/\btabular-nums\b/);
  expect(toggle.className).toMatch(/\bpy-0\.5\b/);
  expect(toggle.querySelector('svg')).not.toBeNull();
  expect(region.className).toMatch(/\btext-xs\b/);
  expect(region.className).not.toMatch(/\b(absolute|fixed)\b/);
  expect(backgroundItems()).toBeNull();
  expect(region.textContent).not.toContain('Terminal:');

  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const items = backgroundItems();
  assert.exists(items);
  const popover = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
  assert.exists(popover);
  expect(popover.contains(items)).toBe(true);
  expect(popover.className).toMatch(/\babsolute\b/);
  expect(popover.className).toMatch(/\bmax-h-\[min\(20rem,60vh\)\]/);
  expect(popover.className).toMatch(/\boverflow-y-auto\b/);
  expect(items.textContent).toContain('Terminal: item-0');
  expect(items.textContent).toContain('Child session: item-1');

  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(backgroundItems()).toBeNull();
});

it('keeps background work expanded when focus leaves and closes it on Escape with focus returned', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.backgroundTool();
  const prompt = chat.part<HTMLTextAreaElement>('#promptInput');
  prompt.focus();
  const toggle = backgroundToggle();
  fireEvent.click(toggle);
  const items = backgroundItems();
  assert.exists(items);

  const stop = within(items).getByRole('button', { name: 'Stop Watch files' });
  act(() => { stop.focus(); });
  act(() => { prompt.focus(); });
  expect(document.activeElement).toBe(prompt);
  expect(backgroundItems()).not.toBeNull();

  act(() => { stop.focus(); });
  fireEvent.keyDown(stop, { key: 'Escape' });
  expect(backgroundItems()).toBeNull();
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(prompt);
});

it('remembers the expanded state across an empty background list and between root and child transcripts', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'child', 'Child', 'Child transcript text');
  chat.background(['terminal']);
  chat.background(['tool_call'], 'child');
  fireEvent.click(backgroundToggle());
  expect(backgroundItems()).not.toBeNull();

  chat.background([]);
  expect(screen.queryByRole('region', { name: 'Background work' })).toBeNull();
  chat.background(['terminal']);
  expect(backgroundToggle().getAttribute('aria-expanded')).toBe('true');
  expect(backgroundItems()).not.toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Open child transcript' }));
  const inspection = screen.getByRole('region', { name: 'Child transcript' });
  expect(backgroundToggle(inspection).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(backgroundToggle(inspection));
  expect(backgroundItems(inspection)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(backgroundToggle().getAttribute('aria-expanded')).toBe('false');

  chat.background([]);
  chat.background(['terminal']);
  expect(backgroundToggle().getAttribute('aria-expanded')).toBe('false');
});

it('offers the same item stop in the panel and on its tool call row', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.backgroundTool();
  expect(screen.getAllByRole('button', { name: 'Stop Watch files' })).toHaveLength(1);
  fireEvent.click(backgroundToggle());
  const stops = screen.getAllByRole('button', { name: 'Stop Watch files' });
  expect(stops).toHaveLength(2);
  expect(stops.map((stop) => stop.textContent)).toEqual(['Stop', '']);
  chat.takePosted();
  for (const stop of stops) { fireEvent.click(stop); }
  expect(chat.takePosted().filter(({ type }) => type === 'cancelBackgroundWork')).toEqual(Array.from({ length: 2 }, () => ({
    type: 'cancelBackgroundWork', target: chat.target(), kind: 'tool_call', id: 'watch',
  })));
  expect(screen.getByRole('region', { name: 'Background work' }).textContent).toContain('Watch files');
  chat.backgroundTool('complete');
  expect(screen.queryByRole('button', { name: 'Stop Watch files' })).toBeNull();
});

it.each([false, true])('keeps a completed group expanded while its background terminal is live (manual toggle: %s)', (manual) => {
  const chat = renderChatView(true);
  chat.connect();
  chat.backgroundTool('group');
  chat.send({ type: 'promptEnd' });
  const group = screen.getByRole('button', { name: '4 tool calls' });
  expect(group.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('Watch files', { exact: true }).closest('summary')?.querySelector('.animate-pulse')).not.toBeNull();
  if (manual) {
    fireEvent.click(group);
    expect(group.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(group);
    expect(group.getAttribute('aria-expanded')).toBe('true');
  }
  if (manual) { chat.background([]); }
  else { chat.backgroundTool('terminalExit'); }
  expect(group.getAttribute('aria-expanded')).toBe(String(manual));
});

it('shows only the inspected session’s background work and restores the parent summary on Back', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'child', 'Child', 'Child transcript text');
  chat.child('child', 'nested', 'Nested', 'Nested transcript text');
  chat.background(['subagent']);
  chat.background(['terminal', 'terminal'], 'child');
  chat.background(['tool_call'], 'nested');
  fireEvent.click(screen.getByRole('button', { name: 'Open child transcript' }));
  const inspection = () => screen.getByRole('region', { name: 'Child transcript' });
  expect(inspection().textContent).toContain('Background: 2 terminals');
  fireEvent.click(screen.getByRole('button', { name: 'Open child transcript' }));
  expect(inspection().textContent).toContain('Background: 1 tool call');
  chat.background(['other'], 'nested');
  expect(inspection().textContent).toContain('Background: 1 other item');
  chat.background(undefined, 'nested');
  expect(inspection().textContent).not.toContain('Background:');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(inspection().textContent).toContain('Background: 2 terminals');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByText('Background: 1 child session')).toBeTruthy();
});

it('offers Stop for an eligible branch without enabling Root Stop or stopping the branch optimistically', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'coordinator', 'Coordinator', 'Coordinator transcript');
  chat.child('coordinator', 'worker', 'Worker', 'Worker transcript', true);
  chat.child('coordinator', 'other', 'Other worker', 'Other transcript');
  chat.childActivity('worker', 'running');
  chat.childActivity('other', 'running');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel current turn' }).disabled).toBe(true);
  const stop = screen.getByRole('button', { name: 'Stop branch: Coordinator' });
  expect(stop.getAttribute('aria-describedby')).toBeTruthy();
  expect(screen.getByText('1 of 2 active sessions can be stopped directly.')).toBeTruthy();
  fireEvent.click(stop);
  expect(chat.takePosted()).toContainEqual({ type: 'cancelChildBranch', target: chat.target(), childId: 'coordinator' });
  expect(chat.cancelChildBranch).toHaveBeenCalledWith(chat.target(), SESSION_ID, 'coordinator');
  expect(screen.getByText('Coordinator · 2 descendants working')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Coordinator — Active descendants · 2 descendants working' }));
  fireEvent.click(screen.getByRole('button', { name: 'Stop branch: Worker' }));
  expect(chat.cancelChildBranch).toHaveBeenLastCalledWith(chat.target(), 'coordinator', 'worker');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  chat.childActivity('worker', 'idle');
  expect(screen.queryByRole('button', { name: 'Stop branch: Coordinator' })).toBeNull();
  expect(screen.getByText('Coordinator · 1 descendant working')).toBeTruthy();
});

it('holds a running child outside the parent scroll pane and releases it only on the child stop', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  chat.childActivity('child', 'running');
  const held = screen.getByRole('region', { name: 'Active child sessions' });
  expect(held.textContent).toContain('Review tests');
  expect(chat.part('#transcriptScroll').contains(held)).toBe(false);
  const opener = held.querySelector('button');
  assert.exists(opener);
  fireEvent.click(opener);
  expect(screen.getByText('Child transcript')).toBeTruthy();
  chat.send({ type: 'foregroundActivity', running: false });
  expect(held.isConnected).toBe(true);
  chat.childActivity('child', 'idle');
  chat.childActivity('child', 'idle');
  expect(screen.getByText('Child transcript')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.queryByRole('region', { name: 'Active child sessions' })).toBeNull();
  const released = screen.getByRole('button', { name: 'Review tests — Finished' });
  expect(chat.part('#messages').contains(released)).toBe(true);
  expect(document.activeElement).toBe(released);
});

it('summarizes a grandchild at the root and restores its individual opener in the immediate parent', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  chat.child('child', 'nested', 'Inspect fixtures', 'Nested transcript');
  chat.childActivity('nested', 'running');
  expect(screen.getByRole('region', { name: 'Active child sessions' }).textContent).toContain('Review tests · 1 descendant working');
  fireEvent.click(screen.getByRole('button', { name: 'Open child transcript' }));
  const openHeld = () => screen.getByRole('region', { name: 'Active child sessions' }).querySelector('button');
  const opener = openHeld();
  assert.exists(opener);
  fireEvent.click(opener);
  expect(screen.getByText('Nested transcript')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(openHeld());
});

it('releases the coordinator once while rolling up working and needs-action descendants at any depth', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'coordinator', 'Coordinate audit', 'Coordinator transcript');
  chat.child('coordinator', 'worker', 'Audit tests', 'Worker transcript');
  chat.child('worker', 'deep', 'Inspect fixtures', 'Deep transcript');
  chat.childActivity('coordinator', 'running');
  chat.childActivity('worker', 'requiresAction');
  chat.childActivity('deep', 'running');
  const held = () => screen.getByRole('region', { name: 'Active child sessions' });
  expect(held().textContent).toContain('Coordinate audit · 1 descendant working · 1 descendant needs action');
  expect(held().querySelectorAll('button')).toHaveLength(1);

  chat.childActivity('coordinator', 'idle');
  const released = screen.getByRole('button', { name: 'Coordinate audit — Turn ended' });
  expect(chat.part('#messages').contains(released)).toBe(true);
  expect(held().textContent).toContain('Coordinate audit · 1 descendant working · 1 descendant needs action');
  const opener = held().querySelector('button');
  assert.exists(opener);
  fireEvent.click(opener);
  expect(held().textContent).toContain('Audit tests · 1 descendant working');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(opener);

  chat.childActivity('worker', 'idle');
  expect(held().textContent).toBe('Coordinate audit · 1 descendant working');
  chat.childActivity('deep', 'idle');
  expect(screen.queryByRole('region', { name: 'Active child sessions' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Coordinate audit — Turn ended' })).toEqual([released]);
  expect(screen.queryByRole('button', { name: 'Coordinate audit — Finished' })).toBeNull();
});

it('counts distinct calls across a branch and freezes the total on each release', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'coordinator', 'Coordinate audit', 'Coordinator transcript');
  chat.child('coordinator', 'worker', 'Audit tests', 'Worker transcript');
  chat.child('worker', 'deep', 'Inspect fixtures', 'Deep transcript');
  chat.child(SESSION_ID, 'sibling', 'Separate branch', 'Sibling transcript');
  chat.childActivity('coordinator', 'running');
  chat.childActivity('deep', 'running');
  chat.childActivity('sibling', 'running');
  const held = () => screen.getByRole('region', { name: 'Active child sessions' });
  expect(held().textContent).not.toContain('0 tool calls');
  chat.childToolCall('coordinator', 'shared');
  expect(held().textContent).toContain('1 tool call');
  chat.childToolCall('coordinator', 'shared', 'completed');
  chat.childToolCall('deep', 'shared');
  chat.childToolCall('sibling', 'shared');
  expect(held().textContent).toContain('Coordinate audit · 1 descendant working · 2 tool calls');
  chat.childActivity('coordinator', 'idle');
  chat.childToolCall('deep', 'later');
  expect(held().textContent).toContain('Coordinate audit · 1 descendant working · 3 tool calls');
  const first = screen.getByRole('button', { name: 'Coordinate audit — Turn ended · 2 tool calls' });
  chat.childActivity('deep', 'idle');
  expect(held().textContent).not.toContain('Coordinate audit');
  chat.childActivity('coordinator', 'running');
  expect(held().textContent).toContain('Coordinate audit · 3 tool calls');
  chat.childToolCall('coordinator', 'new work');
  chat.childActivity('coordinator', 'idle');
  expect(screen.getByRole('button', { name: 'Coordinate audit — Turn ended · 2 tool calls' })).toBe(first);
  expect(screen.getByRole('button', { name: 'Coordinate audit — Finished · 4 tool calls' })).toBeTruthy();
});

it('restores Reading position and focuses the transcript if the released child row is offscreen', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  chat.childActivity('child', 'running');
  act(() => transcriptFollowing.setFollowing(false));
  const pane = chat.part('#transcriptScroll');
  pane.scrollTop = 120;
  const opener = screen.getByRole('region', { name: 'Active child sessions' }).querySelector('button');
  assert.exists(opener);
  fireEvent.click(opener);
  chat.childActivity('child', 'idle');
  pane.scrollTop = 0;
  const released = chat.part<HTMLButtonElement>('[aria-label="Review tests — Finished"]');
  vi.spyOn(released, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 300, 10, 10));
  vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(pane.scrollTop).toBe(120);
  expect(document.activeElement).toBe(pane);
});

it('updates the announced card in place and enables its chevron only when instructions arrive', async () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  const announced = screen.getByText('Review tests — Announced');
  expect(announced.closest('details')).toBeNull();
  const opener = screen.getByRole('button', { name: 'Open child transcript' });
  chat.answer('Reported between the announcement and assignment.');
  fireEvent.click(opener);
  chat.assign('child', '');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByText('Review tests — Assigned').closest('details')).toBeNull();
  expect(document.activeElement).toBe(opener);
  chat.assign('child', 'Read the fixtures.');
  expect(screen.getByRole('button', { name: 'Open child transcript' })).toBe(opener);
  expect(chat.part('#messages').textContent).toMatch(/Review tests — Assigned.*Reported between/s);
  const details = screen.getByText('Review tests — Assigned').closest('details');
  assert.exists(details);
  const chevron = () => details.querySelector('summary svg');

  expect(chevron()?.classList.contains('lucide-chevron-right')).toBe(true);
  await toggle(details);
  expect(chevron()?.classList.contains('lucide-chevron-down')).toBe(true);
  await toggle(details);
  expect(chevron()?.classList.contains('lucide-chevron-right')).toBe(true);
});

it('opens the assigned child and returns to the assignment rather than the completion', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.answer('Before assignment');
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  chat.assign('child', 'Read the fixtures.');
  chat.childStop('child');
  chat.answer('After completion');
  expect(chat.part('#messages').textContent).toMatch(/Before assignment.*Review tests — Assigned.*Read the fixtures\..*Review tests — Cancelled.*After completion/s);
  const assignment = screen.getByText('Review tests — Assigned');
  const details = assignment.closest('details');
  assert.exists(details);
  expect(details.open).toBe(false);
  fireEvent.click(assignment);
  expect(details.open).toBe(true);
  expect(screen.getByText('Read the fixtures.').closest('.tc-body-content')).not.toBeNull();
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  fireEvent.click(assignment);
  expect(details.open).toBe(false);
  fireEvent.click(assignment);
  const open = screen.getByRole('button', { name: 'Open child transcript' });
  const scroll = chat.part('#transcriptScroll');
  scroll.scrollTop = 120;
  fireEvent.click(open);
  expect(screen.getByText('Child transcript')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(open);
  expect(details.open).toBe(true);
  expect(scroll.scrollTop).toBe(120);
});

it('keeps an expanded assignment when Back reopens an inspected parent', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  chat.child('child', 'nested', 'Inspect fixtures', 'Nested transcript');
  chat.assign('nested', 'Read one fixture.', 'child');
  fireEvent.click(screen.getByRole('button', { name: 'Open child transcript' }));
  fireEvent.click(screen.getByText('Inspect fixtures — Assigned'));
  fireEvent.click(screen.getByRole('button', { name: 'Open child transcript' }));
  expect(screen.getByText('Nested transcript')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByText('Inspect fixtures — Assigned').closest('details')?.open).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open child transcript' }));
});

it('shows a cancelled child stop in received order and returns to the completion entry', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.answer('Parent before stop');
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  chat.childStop('child');
  chat.answer('Parent after stop');
  const completion = screen.getByRole('button', { name: 'Review tests — Cancelled' });
  const transcript = chat.part('#messages');
  expect(transcript.textContent).toMatch(/Parent before stop.*Review tests — Cancelled.*Parent after stop/s);
  expect(transcript.textContent).not.toContain('Child transcript');
  const parent = chat.part('#transcriptScroll');
  parent.scrollTop = 120;
  fireEvent.click(completion);
  expect(screen.getByText('Child transcript')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(completion);
  expect(parent.scrollTop).toBe(120);
});

it('inspects immediate children and returns focus and scroll position one level at a time', () => {
  const chat = renderChatView(true);
  chat.connect();
  chat.answer('Parent transcript');
  chat.child(SESSION_ID, 'child', 'Review tests', 'Child transcript');
  chat.child('child', 'nested', 'Read fixtures', 'Nested transcript');
  const parent = chat.part('#transcriptScroll');
  parent.scrollTop = 120;
  expect(screen.queryByRole('navigation', { name: 'Child sessions' })).toBeNull();
  expect(screen.queryByText('Read fixtures — Announced')).toBeNull();
  expect(screen.getByText('Review tests — Announced')).toBeTruthy();
  const entry = screen.getByRole('button', { name: 'Open child transcript' });
  entry.focus();
  fireEvent.click(entry);
  expect(screen.getByText('Child transcript')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
  expect(chat.part('#transcriptScroll').closest('[inert]')).not.toBeNull();
  chat.child(SESSION_ID, 'child', 'Review tests', ' updated during inspection');
  expect(screen.getByText('updated during inspection')).toBeTruthy();
  expect(screen.getAllByText('Read fixtures — Announced')).toHaveLength(1);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
  expect(screen.queryByRole('navigation', { name: 'Child sessions' })).toBeNull();
  expect(screen.getByText('Read fixtures — Announced')).toBeTruthy();
  const nested = screen.getByRole('button', { name: 'Open child transcript' });
  fireEvent.click(nested);
  expect(screen.getByText('Nested transcript')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open child transcript' }));

  chat.childStop('nested');
  const completion = screen.getByRole('button', { name: 'Read fixtures — Cancelled' });
  expect(chat.part('#messages').textContent).not.toContain('Read fixtures — Cancelled');
  const childScroll = chat.part('[aria-label="Child transcript"] .messages');
  childScroll.scrollTop = 85;
  fireEvent.click(completion);
  expect(screen.getByText('Nested transcript')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Read fixtures — Cancelled' }));
  expect(chat.part('[aria-label="Child transcript"] .messages').scrollTop).toBe(85);

  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(entry);
  expect(parent.scrollTop).toBe(120);
  expect(chat.takePosted().filter(({ type }) => type === 'sendPrompt' || type === 'cancelTurn')).toEqual([]);
});

/** Click the summary, as the user does, and wait for the `toggle` event the browser queues. */
async function toggle(details: HTMLDetailsElement): Promise<void> {
  const toggled = new Promise((resolve) => details.addEventListener('toggle', resolve, { once: true }));
  const summary = details.querySelector('summary');
  assert.exists(summary);
  fireEvent.click(summary);
  await act(() => toggled);
}

describe('the chat view', () => {
  it.each(['accept', 'decline', 'cancel'] as const)('shows a distinct collapsed %s record with inert question and response details', async (action) => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'contentSnapshot', queue: [], composer: { text: '', revision: 0 },
      target: { configuredName: 'Fake', sessionId: SESSION_ID, generation: 1, projection: 1 }, revision: 0,
      currentTurn: null, nextId: 2, usage: null, terminals: [], entries: [{ kind: 'question', id: 1, open: false, record: {
      interactionId: 'q1', sessionId: SESSION_ID, agentName: 'Agent', title: 'Settings', message: 'Visit https://example.com?', description: 'Choose carefully',
      fields: [{ name: 'enabled', kind: 'boolean', title: 'Enabled', description: 'Enable it?', required: false, choices: null, minimum: null, maximum: null, minLength: null, maxLength: null, minItems: null, maxItems: null, pattern: null, format: null }],
      response: action === 'accept' ? { action, content: { enabled: false } } : { action },
    } }] });
    const record = view.part<HTMLDetailsElement>('details.question-record');
    expect(record.open).toBe(false);
    const outcome = action === 'accept' ? 'Submitted' : action === 'decline' ? 'Declined' : 'Cancelled';
    expect(record.querySelector('summary')?.textContent).toBe(`Elicitation — ${outcome}: Settings`);
    await toggle(record);
    expect(record.open).toBe(true);
    expect(record.textContent).toContain('Visit https://example.com?');
    expect(record.textContent).toContain('Choose carefully');
    expect(record.textContent).toContain('Enable it?');
    expect(record.textContent).toContain('Agent');
    expect(record.querySelector('a')).toBeNull();
    if (action === 'accept') {
      expect([...record.querySelectorAll('dt, dd')].map((element) => element.textContent)).toEqual(['Enabled', 'false']);
    } else {
      expect(record.querySelector('dl')).toBeNull();
      expect(record.textContent).toContain('No answers sent.');
    }
    expect(view.takePosted()).toEqual([]);
    await toggle(record);
    expect(record.open).toBe(false);
  });

  it('lays out the tabs, the transcript with its load overlay, and the input area in that order', () => {
    const { container } = renderChatView();

    expect([...container.querySelectorAll('#parentChat > *')].map((child) => child.id)).toEqual(['sessionTabs', 'sessionTabStatus', 'transcript', 'inputArea']);
    expect(container.querySelector('#transcript > #loadOverlay')).not.toBeNull();
  });

  const elicitation = { interactionId: 'q1', agentName: 'Agent', sessionId: null, message: 'Pick one.', title: 'Settings', description: null, draft: null, fields: [] };

  it('docks open elicitations in the column between the transcript and the input area, not over the transcript', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'questions', questions: [elicitation] });

    const dock = view.part('#elicitations');
    const surface = screen.getByRole('region', { name: 'Elicitations' });
    expect([...view.container.querySelectorAll('#parentChat > *')].map((child) => child.id)).toEqual(['sessionTabs', 'sessionTabStatus', 'transcript', 'elicitations', 'inputArea']);
    expect(dock.contains(screen.getByRole('button', { name: 'An elicitation is awaiting your response' }))).toBe(true);
    expect(dock.contains(surface)).toBe(true);
    expect(dock.className).not.toMatch(/\b(absolute|fixed)\b/);
    expect(surface.className).not.toMatch(/\b(absolute|fixed)\b/);
  });

  it('opens the session usage details over open elicitations without closing them or losing their order', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'usage', usage: { used: 1, size: 2, cost: null } });
    const usage = screen.getByRole('button', { name: 'Session usage' });
    fireEvent.click(usage);
    expect(screen.queryByRole('region', { name: 'Session usage details' })).not.toBeNull();

    view.send({ type: 'questions', questions: [elicitation] });
    expect(screen.queryByRole('region', { name: 'Session usage details' })).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Elicitations' })).not.toBeNull();

    fireEvent.click(usage);
    fireEvent.click(usage);
    expect(screen.queryByRole('region', { name: 'Elicitations' })).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Session usage details' })).not.toBeNull();
  });

  it('gives the controller that follows the stream the transcript to scroll and the entries inside it to watch', () => {
    const view = renderChatView();

    expect(transcriptFollowing.pane).toBe(view.part('#transcript > #transcriptScroll'));
    expect(transcriptFollowing.content).toBe(view.part('#transcriptScroll > #messages'));
  });

  it('marks the transcript with whether the user is Following', () => {
    const view = renderChatView();
    const pane = view.part('#transcriptScroll');
    expect(pane.dataset['following']).toBe('true');

    act(() => transcriptFollowing.setFollowing(false));
    expect(pane.dataset['following']).toBe('false');
  });

  it('follows the stream again when the user sends a prompt, and not as the agent streams', () => {
    const view = retainedQueueView();
    view.connect();
    transcriptFollowing.follow.mockClear();

    view.answer('streaming');
    expect(transcriptFollowing.follow).not.toHaveBeenCalled();

    view.send({ type: 'promptEdited', text: 'question' }, { type: 'promptSent' });
    expect(transcriptFollowing.follow).toHaveBeenCalledOnce();
  });

  it('covers only the transcript, not the tabs or the input area, and only while a session loads', () => {
    const view = renderChatView();
    const overlay = view.part('#loadOverlay');
    expect(hookClasses(overlay)).toBe('load-overlay');
    expect(overlay.parentElement).toBe(view.part('#transcript'));
    expect(overlay.classList).toContain('absolute');
    expect(overlay.classList).toContain('inset-0');
    expect(overlay.classList).not.toContain('fixed');

    view.connect();
    view.send({ type: 'loadSessionStart' });
    expect(hookClasses(overlay)).toBe('load-overlay visible');
    expect(overlay.getAttribute('role')).toBe('status');
    expect(overlay.getAttribute('aria-live')).toBe('polite');
    expect(overlay.querySelector('.spinner, .animate-spin, .load-indicator')).toBeNull();
    const label = overlay.querySelector('.label');
    expect(label?.textContent).toBe('Loading transcript…');
    expect(Array.from(label?.classList ?? [])).toEqual(expect.arrayContaining([
      'animate-pulse',
      'motion-reduce:animate-none',
    ]));

    view.send({ type: 'loadSessionEnd', ok: true });
    expect(hookClasses(overlay)).toBe('load-overlay');
  });
});

describe('the queue', () => {
  const renderChatView = () => retainedQueueView();
  const queue = (view: ReturnType<typeof renderChatView>) => view.container.querySelector('#queuedPrompts');
  const queued = (view: ReturnType<typeof renderChatView>) =>
    view.all('#queuedPrompts > .queued-prompt').map((item) => [item.querySelector('.queued-label')?.textContent, item.querySelector('.queued-text')?.textContent, item.title]);
  const prompt = (view: ReturnType<typeof renderChatView>, value: string) =>
    view.send({ type: 'promptEdited', text: value }, { type: 'promptSent' });
  const userMessages = (view: ReturnType<typeof renderChatView>) =>
    view.all('#messages > .message.user').map((message) => message.querySelector('.message-content')?.textContent);

  it('is not shown while no prompt is queued', () => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');

    expect(queue(view)).toBeNull();
  });

  it('pins the prompts sent during a turn between the transcript and the input area, next to go out at the top, each marked as queued', () => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');

    prompt(view, 'second');
    prompt(view, 'third');

    expect([...view.container.querySelectorAll('#parentChat > *')].map((child) => child.id)).toEqual(['sessionTabs', 'sessionTabStatus', 'transcript', 'queuedPrompts', 'inputArea']);
    expect(queue(view)?.getAttribute('aria-label')).toBe('Queued prompts');
    expect(queued(view)).toEqual([
      ['Queued', 'second', 'second'],
      ['Queued', 'third', 'third'],
    ]);
    expect(userMessages(view)).toEqual(['first']);
  });

  it('offers to send only the top prompt now, which cancels the running turn', () => {
    const view = renderChatView();
    view.connect();
    const target = { configuredName: 'fake', sessionId: SESSION_ID, generation: 1, projection: 1 };
    view.send({ type: 'contentSnapshot', queue: [], composer: { text: '', revision: 0 }, target, revision: 0, entries: [], currentTurn: null, nextId: 1, usage: null, terminals: [] });
    prompt(view, 'first');
    prompt(view, 'second');
    prompt(view, 'third');
    view.takePosted();

    const buttons = view.all('#queuedPrompts .send-now');
    expect(buttons.map((button) => button.closest('.queued-prompt')?.querySelector('.queued-text')?.textContent)).toEqual(['second']);
    expect(buttons[0]?.textContent).toBe('Stop and send now');
    fireEvent.click(view.part('#queuedPrompts .send-now'));

    expect(view.takePosted()).toEqual([{ type: 'queueChanged', target: view.target(), change: { kind: 'stop', id: view.store.getSnapshot().transcript.queued[0]?.id } }]);
  });

  it('steers only the queue head without cancellation and keeps the remainder queued', () => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');
    view.send({ type: 'agentText', messageId: 'a1', text: 'before' });
    expect(view.store.getSnapshot().transcript.entries.map((entry) => entry.id)).toEqual([1, 2]);
    prompt(view, 'second');
    prompt(view, 'third');
    view.takePosted();
    const buttons = view.all('#queuedPrompts .steer-now');
    expect(buttons.map((button) => button.closest('.queued-prompt')?.querySelector('.queued-text')?.textContent)).toEqual(['second']);
    expect(buttons[0]?.textContent).toBe('Steer now');
    const target = view.target();
    const id = view.store.getSnapshot().transcript.queued[0]?.id;
    fireEvent.click(view.part('#queuedPrompts .steer-now'));
    expect(view.takePosted()).toEqual([{ type: 'queueChanged', target, change: { kind: 'steer', id } }]);
    expect(queued(view).map(([, value]) => value)).toEqual(['third']);
    expect(userMessages(view)).toEqual(['first', 'second']);
    expect(view.store.getSnapshot().transcript.entries.map((entry) => entry.id)).toEqual([1, 2, 3]);
    view.send({ type: 'promptStart' }, { type: 'agentText', messageId: 'a2', text: 'after' });
    expect(userMessages(view)).toEqual(['first', 'second']);
    expect(view.store.getSnapshot().transcript.entries.map((entry) => entry.id)).toEqual([1, 2, 3, 4]);
    expect(view.all('#messages .message-content').map((element) => element.textContent)).toEqual(['first', 'before', 'second', 'after']);
    expect(view.takePosted()).toEqual([]);
  });

  it('moves a queued prompt into the transcript when it goes out, and is gone once the last one has', () => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');
    prompt(view, 'second');
    prompt(view, 'third');

    view.send({ type: 'promptEnd' });
    expect(queued(view).map(([, value]) => value)).toEqual(['third']);
    expect(userMessages(view)).toEqual(['first', 'second']);

    view.send({ type: 'promptEnd' });
    expect(queue(view)).toBeNull();
    expect(userMessages(view)).toEqual(['first', 'second', 'third']);
  });

  it('expands a queued prompt without changing its text, the composer or the running turn', () => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');
    prompt(view, 'line one\nline two\nline three\nline four');
    view.send({ type: 'promptEdited', text: 'composer draft' });
    view.takePosted();
    const expand = view.part<HTMLButtonElement>('[aria-label="Expand queued prompt"]');
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(expand);
    expect(expand.getAttribute('aria-expanded')).toBe('true');
    expect(view.part('.queued-text').className).not.toContain('line-clamp');
    expect(view.part('.queued-text').textContent).toBe('line one\nline two\nline three\nline four');
    fireEvent.click(expand);
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect(view.part<HTMLTextAreaElement>('#promptInput').value).toBe('composer draft');
    expect(view.store.getSnapshot().activeSession?.turnRunning).toBe(true);
    expect(view.takePosted()).toEqual([]);
  });

  it('holds the queue head during inline editing and sends the saved text when the agent is idle', () => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');
    prompt(view, 'second');
    prompt(view, 'third');
    view.takePosted();
    expect(view.all('#queuedPrompts button').map((button) => button.textContent)).not.toContain('Edit');
    fireEvent.click(view.part('.queued-text'));
    const editor = view.part<HTMLTextAreaElement>('[aria-label="Queued prompt text"]');
    expect(document.activeElement).toBe(editor);
    fireEvent.change(editor, { target: { value: 'saved second' } });
    const id = view.store.getSnapshot().transcript.queued[0]?.id;
    expect(view.takePosted()).toEqual([
      { type: 'queueChanged', target: view.target(), change: { kind: 'editStarted', id, revision: 1 } },
      { type: 'queueChanged', target: view.target(), change: { kind: 'edited', id, revision: 2, text: 'saved second' } },
    ]);
    view.send({ type: 'promptEnd' });
    expect(view.takePosted()).toEqual([]);
    expect(userMessages(view)).toEqual(['first']);
    expect(editor.value).toBe('saved second');
    const target = view.target();
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(view.takePosted()).toEqual([{ type: 'queueChanged', target, change: { kind: 'editSaved', id, revision: 3 } }]);
    expect(userMessages(view)).toEqual(['first', 'saved second']);
    expect(queued(view).map(([, text]) => text)).toEqual(['third']);
  });

  it('uses Escape to discard only the inline edit, and ignores Enter during composition or with Shift', () => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');
    prompt(view, 'second');
    fireEvent.click(view.part('.queued-text'));
    const editor = view.part<HTMLTextAreaElement>('[aria-label="Queued prompt text"]');
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    view.takePosted();
    fireEvent.keyDown(editor, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true });
    expect(editor.value).toBe('unsaved');
    expect(view.container.querySelector('[aria-label="Queued prompt text"]')).toBe(editor);
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(view.container.querySelector('[aria-label="Queued prompt text"]')).toBeNull();
    expect(document.activeElement).toBe(view.part('.queued-text'));
    expect(queued(view).map(([, text]) => text)).toEqual(['second']);
    expect(view.takePosted()).toEqual([{ type: 'queueChanged', target: view.target(), change: { kind: 'editDiscarded', id: view.store.getSnapshot().transcript.queued[0]?.id, revision: 3 } }]);
  });

  it.each(['cancel', 'empty save'] as const)('%s preserves the composer and excludes unsent text from recall and transcript', (method) => {
    const view = renderChatView();
    view.connect();
    prompt(view, 'first');
    prompt(view, 'second');
    prompt(view, 'third');
    view.send({ type: 'promptEdited', text: 'composer draft' });
    fireEvent.click(view.part('.queued-text'));
    const editor = view.part<HTMLTextAreaElement>('[aria-label="Queued prompt text"]');
    fireEvent.change(editor, { target: { value: method === 'cancel' ? 'unsaved edit' : ' \n\t' } });
    view.takePosted();
    if (method === 'cancel') { fireEvent.click(view.part('[aria-label="Cancel queued prompt"]')); }
    else { fireEvent.keyDown(editor, { key: 'Enter' }); }
    expect(view.part<HTMLTextAreaElement>('#promptInput').value).toBe('composer draft');
    expect(queued(view).map(([, text]) => text)).toEqual(['third']);
    expect(userMessages(view)).toEqual(['first']);
    expect(view.takePosted()).toEqual([{ type: 'queueChanged', target: view.target(), change: method === 'cancel'
      ? { kind: 'cancelled', id: 1 } : { kind: 'editSaved', id: 1, revision: 3 } }]);
    view.send({ type: 'promptEdited', text: '' });
    fireEvent.keyDown(view.part('#promptInput'), { key: 'ArrowUp' });
    expect(view.part<HTMLTextAreaElement>('#promptInput').value).toBe('first');
    expect(userMessages(view)).toEqual(['first']);
    expect(view.takePosted()).toEqual([]);
  });
});

describe('the jump to the end', () => {
  const jumpToEnd = (view: ReturnType<typeof renderChatView>) => view.container.querySelector<HTMLButtonElement>('#transcript > #jumpToEnd');

  it('is offered while the user reads during a turn, and follows the stream again', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    expect(jumpToEnd(view)).toBeNull();

    act(() => transcriptFollowing.setFollowing(false));
    const button = jumpToEnd(view);
    assert.exists(button);
    expect(button.getAttribute('aria-label')).toBe('Jump to the end');
    transcriptFollowing.follow.mockClear();
    fireEvent.click(button);
    expect(transcriptFollowing.follow).toHaveBeenCalledOnce();

    act(() => transcriptFollowing.setFollowing(true));
    expect(jumpToEnd(view)).toBeNull();
  });

  it('stays offered after the turn ends until the user is back at the bottom, and not after that', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    act(() => transcriptFollowing.setFollowing(false));

    view.send({ type: 'promptEnd' });
    expect(jumpToEnd(view)).not.toBeNull();

    act(() => transcriptFollowing.setFollowing(true));
    act(() => transcriptFollowing.setFollowing(false));
    expect(jumpToEnd(view)).toBeNull();
  });

  it('is not offered when the user scrolls up with no turn running', () => {
    const view = renderChatView();
    view.connect();

    act(() => transcriptFollowing.setFollowing(false));

    expect(jumpToEnd(view)).toBeNull();
  });
});

describe('the empty state', () => {
  it('points to the Agents view at the top of the transcript until a session connects, with no actions of its own', () => {
    const view = renderChatView();
    const line = view.part('#emptyState');
    expect(view.part('#messages').firstElementChild).toBe(line);
    expect(line.textContent).toBe('Add or pick an agent in the Agents view to start a session.');
    expect(line.querySelector('button, a')).toBeNull();
    expect(line.style.display).toBe('');

    view.connect();

    expect(line.style.display).toBe('none');
  });
});

describe('transcript entries', () => {
  it('copies a user message directly without offering Markdown options', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const view = renderChatView(true);
    view.connect();
    view.send({ type: 'promptEdited', text: 'user message' }, { type: 'promptSent' });

    const message = view.part('.message.user');
    expect(message.querySelector('[aria-label="Copy options"]')).toBeNull();
    expect(message.querySelector('[aria-label="Copy message"]')).not.toBeNull();
    expect(message.querySelector('[role="group"]')).toBeNull();

    const copyButton = message.querySelector<HTMLButtonElement>('[aria-label="Copy message"]');
    assert.exists(copyButton);
    const feedback = copyButton.firstElementChild;
    assert.exists(feedback);
    expect(feedback.classList.contains('transition-transform')).toBe(true);
    expect(feedback.classList.contains('scale-90')).toBe(true);
    expect(feedback.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    await act(async () => fireEvent.click(copyButton));
    expect(writeText).toHaveBeenCalledWith('user message');
    expect(copyButton.firstElementChild).toBe(feedback);
    expect(feedback.classList.contains('scale-100')).toBe(true);
  });

  it('keeps agent copy options while using an unboxed icon button', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    view.answer('agent response');

    const message = view.part('.message.agent');
    const trigger = message.querySelector<HTMLButtonElement>('[aria-label="Copy options"]');
    assert.exists(trigger);
    expect(trigger.className).toContain('bg-transparent');
    expect(trigger.className).not.toContain('shadow-');
    fireEvent.click(trigger);
    expect(message.querySelector('[role="group"]')?.textContent).toContain('Copy Markdown');
  });

  it.each([
    ['succeeds', () => Promise.resolve(), 'Copied link', 'lucide-check'],
    ['fails', () => Promise.reject(new Error('denied')), 'Could not copy link', 'lucide-copy'],
  ])('announces whether copying a link %s, as copying a message does', async (_, result, announcement, icon) => {
    const writeText = vi.fn(result);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    view.answer('See [the site](https://example.com/).');

    const copy = screen.getByRole('button', { name: 'Copy link' });
    await act(async () => fireEvent.click(copy));

    expect(writeText).toHaveBeenCalledWith('https://example.com/');
    const status = screen.getByText(announcement);
    expect(status.getAttribute('role')).toBe('status');
    // Copy message reads the message's text, which must not pick up the announcement.
    expect(view.part('.message.agent').contains(status)).toBe(false);
    expect(copy.querySelector('svg')?.classList.contains(icon)).toBe(true);
  });

  it('gives every disclosure row the same pointer feedback', () => {
    const record = renderChatView();
    record.connect();
    record.send({ type: 'contentSnapshot', queue: [], composer: { text: '', revision: 0 },
      target: { configuredName: 'Fake', sessionId: SESSION_ID, generation: 1, projection: 1 }, revision: 0,
      currentTurn: null, nextId: 2, usage: null, terminals: [], entries: [{ kind: 'question', id: 1, open: false, record: {
        interactionId: 'q1', sessionId: SESSION_ID, agentName: 'Agent', title: null, message: 'Proceed?', description: null,
        fields: [], response: { action: 'cancel' },
      } }] });
    const recordRows = record.all('summary');
    cleanup();
    const view = renderChatView();
    view.connect();
    view.send({ type: 'compactionUpdate', compactionId: 'c1', status: 'failed', summary: { present: true, value: [{ type: 'text', text: 'Summary' }] }, error: { present: true, value: 'boom' } });
    view.send({ type: 'promptStart' });
    view.thought('hmm');
    view.toolCall({ toolCallId: 't1', title: 'Read' });

    const rows = [...recordRows, ...view.all('summary')];
    expect(rows.map((row) => row.closest('details')?.classList[0])).toEqual(['question-record', 'compaction-block', 'compaction-error', 'thought-block', 'tool-call-inline']);
    for (const row of rows) {
      expect([...row.classList]).toEqual(expect.arrayContaining(['cursor-pointer', 'select-none', 'hover:text-foreground']));
    }
  });

  it('draws prompts, turns and errors in order, with their classes, and a plan inside its turn', () => {
    const view = renderChatView(true);
    view.connect();
    view.send({ type: 'promptEdited', text: 'question' }, { type: 'promptSent' }, { type: 'promptStart' });
    view.answer('answer');
    view.send({
      type: 'plan',
      steps: [
        { text: 'done', status: 'completed' },
        { text: '<b>next</b>', status: 'pending' },
      ],
    });
    view.send({ type: 'error', message: 'boom' });

    const entries = [...view.part('#messages').children].filter((child) => child.id !== 'emptyState');
    expect(entries.map((entry) => {
      const text = entry.cloneNode(true) as HTMLElement;
      text.querySelectorAll('.message-copy, [role="group"], [role="status"]').forEach((control) => control.remove());
      return `${hookClasses(entry)}: ${text.textContent}`;
    })).toEqual([
      'message user: question',
      'turn: answerPlanCompleted: donePending: <b>next</b>',
      'message error: boom',
    ]);
    expect(view.container.querySelector('.turn > .plan')).not.toBeNull();
    expect(view.container.querySelector('.plan ul')).not.toBeNull();
    const planEntries = view.all('.plan-entry');
    expect(planEntries.map((entry) => entry.tagName)).toEqual(['LI', 'LI']);
    expect(planEntries.map((entry) => hookClasses(entry))).toEqual(['plan-entry completed', 'plan-entry']);
    expect(planEntries[0]?.classList.contains('line-through')).toBe(true);
    expect(planEntries[1]?.classList.contains('text-muted-foreground')).toBe(false);
    expect(planEntries[1]?.querySelector('.plan-icon')?.classList.contains('text-muted-foreground')).toBe(true);
    for (const entry of planEntries) {
      expect(entry.classList.contains('items-start')).toBe(true);
      const icon = entry.querySelector('.plan-icon');
      expect(icon?.classList.contains('mt-0.5')).toBe(true);
      expect(icon?.getAttribute('aria-hidden')).toBe('true');
      const svg = icon?.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(Array.from(svg?.classList ?? [])).not.toContain('animate-pulse');
      expect(Array.from(svg?.classList ?? [])).not.toContain('animate-spin');
    }
    expect(new Set(planEntries.map((entry) => entry.querySelector('.plan-icon svg')?.innerHTML)).size).toBe(2);
    expect(view.container.querySelector('.plan b')).toBeNull();
  });

  it('draws no turn for whitespace before the answer', () => {
    const view = renderChatView();
    view.connect();

    view.answer('\n ');

    expect(view.all('.turn')).toEqual([]);
  });
});

describe('a turn', () => {
  it('shows its parts in the order they arrived', () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 't1', title: 'Read' });
    view.answer('answer');
    view.thought('hmm');

    expect([...view.part('.turn').children].map((child) => hookClasses(child))).toEqual([
      'turn-tools',
      'message agent',
      'thought-block streaming',
    ]);
  });

  it('renders the answer as markdown while it streams', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    view.answer('*x* and ');
    view.answer('**y**');

    const message = view.part('.message.agent');
    expect(hookClasses(message)).toBe('message agent');
    expect([message.querySelector('em')?.textContent, message.querySelector('[data-streamdown="strong"]')?.textContent]).toEqual(['x', 'y']);
  });
});

describe('a compaction', () => {
  type Report = Extract<ContentReport, { type: 'compactionUpdate' }>;
  const report = (status = 'in_progress', fields: Partial<Pick<Report, 'summary' | 'error'>> = {}, compactionId = 'opaque/id'): Report => ({
    type: 'compactionUpdate', compactionId, status, summary: { present: false }, error: { present: false }, ...fields,
  });
  const chunk = (text: string): FixtureAction => ({ type: 'compactionSummaryChunk', compactionId: 'opaque/id', content: { type: 'text', text } });
  const summary = { present: true, value: [{ type: 'text', text: '**Summary**' }] } as const;
  const withSummary = (status = 'in_progress') => report(status, { summary: { present: true, value: [...summary.value] } });

  it('renders standalone and active-turn compactions at their first position, outside tool-call groups', () => {
    const view = renderChatView();
    view.connect();
    view.send(report('completed', {}, 'before'), { type: 'promptStart' });
    view.answer('Before');
    view.toolCall({ toolCallId: 't1' });
    view.send(withSummary());
    view.toolCall({ toolCallId: 't2' });
    view.answer('After');
    view.send(report('completed'));
    expect(view.all('#messages > .compaction-block')).toHaveLength(1);
    expect(view.all('.turn > *').map((element) => element.classList[0])).toEqual(['message', 'turn-tools', 'compaction-block', 'turn-tools', 'message']);
    expect(view.all('.turn-tools-summary').map((element) => element.textContent)).toEqual(['1 tool call', '1 tool call']);
    expect(view.all('.compaction-header').map((element) => element.textContent)).toEqual(['Compaction completed', 'Compaction completed']);
  });

  it('starts expanded with Markdown and a progress indicator, respecting manual collapse during chunks', async () => {
    const view = renderChatView();
    view.send(withSummary());
    const details = view.part<HTMLDetailsElement>('.compaction-block');
    expect(details.open).toBe(true);
    expect(view.part('.compaction-header').textContent).toBe('Compacting…');
    const indicator = view.part('.compaction-indicator');
    expect(indicator.getAttribute('aria-hidden')).toBe('true');
    expect(Array.from(indicator.classList)).toEqual(expect.arrayContaining([
      'animate-pulse',
      'motion-reduce:animate-none',
      'forced-colors:border',
      'forced-colors:border-current',
    ]));
    expect(view.part('.compaction-content [data-streamdown="strong"]').textContent).toBe('Summary');
    await toggle(details);
    view.send(chunk(' more'));
    expect(details.open).toBe(false);
    expect(view.takePosted()).toEqual([]);
  });

  it('collapses on completion once, allows reopening, and retains that choice on same-status patches', async () => {
    const view = renderChatView();
    view.send(withSummary(), report('completed'));
    const details = view.part<HTMLDetailsElement>('.compaction-block');
    expect(details.open).toBe(false);
    expect(view.all('.compaction-indicator')).toHaveLength(0);
    await toggle(details);
    view.send(report('completed'), chunk(' tail'));
    expect(details.open).toBe(true);
  });

  it.each(['failed', 'cancelled'])('opens on transition to %s, then respects manual collapse', async (status) => {
    const view = renderChatView();
    view.send(withSummary('completed'));
    const details = view.part<HTMLDetailsElement>('.compaction-block');
    view.send(report(status));
    expect(details.open).toBe(true);
    expect(view.part('.compaction-header').textContent).toBe(`Compaction ${status}`);
    expect(view.all('.compaction-indicator')).toHaveLength(0);
    await toggle(details);
    view.send(report(status), chunk(' partial'));
    expect(details.open).toBe(false);
  });

  it('shows an unknown status neutrally without a progress indicator or inferred outcome', () => {
    const view = renderChatView();
    view.send(withSummary('future_status'));
    expect(view.part('.compaction-header').textContent).toBe('Compaction — unknown status: future_status');
    expect(view.all('.compaction-indicator')).toHaveLength(0);
    expect(view.part('.compaction-header').className).not.toMatch(/text-(success|failure|progress)/);
  });

  it.each([{ value: undefined }, { value: null }, { value: [] }, { value: [{ type: 'text', text: '' }] }])('shows only the header for absent or empty summary $value', ({ value }) => {
    const view = renderChatView();
    view.send(report('completed', value === undefined ? {} : { summary: { present: true, value } }));
    expect(view.part('.compaction-header').textContent).toBe('Compaction completed');
    expect(view.all('.compaction-content, .compaction-block summary')).toHaveLength(0);
  });

  it('removes a cleared summary without removing independently expandable structured error details', async () => {
    const view = renderChatView();
    const error = '{"code":42,"data":{"retry":false,"values":[null,3]},"message":"Reported"}';
    view.send(withSummary(), report('failed', { summary: { present: true, value: null }, error: { present: true, value: error } }));
    expect(view.all('.compaction-content')).toHaveLength(0);
    const details = view.part<HTMLDetailsElement>('.compaction-error');
    expect(details.open).toBe(false);
    await toggle(details);
    expect(JSON.parse(view.part('.compaction-error pre').textContent)).toEqual({ code: 42, data: { retry: false, values: [null, 3] }, message: 'Reported' });
    view.send(report('failed', { error: { present: true, value: null } }));
    expect(view.all('.compaction-error, .compaction-block summary')).toHaveLength(0);
  });

  it('renders plain errors without requiring a particular error shape', () => {
    const view = renderChatView();
    view.send(report('failed', { error: { present: true, value: 'Plain failure' } }));
    expect(view.part('.compaction-error pre').textContent).toBe('Plain failure');
  });

  it('keeps reported error details accessible independently of a collapsed summary', () => {
    const view = renderChatView();
    view.send(withSummary('completed'), report('completed', { error: { present: true, value: '["reported",null,42]' } }));
    const error = view.part('.compaction-error');
    expect(error.parentElement?.closest('details')).toBeNull();
    expect(JSON.parse(view.part('.compaction-error pre').textContent)).toEqual(['reported', null, 42]);
  });

  it('preserves structured error text exactly, including numbers that cannot be represented as JavaScript numbers', () => {
    const view = renderChatView();
    const error = '{"identifier":9007199254740993,"data":{"arbitrary":true}}';
    view.send(report('failed', { error: { present: true, value: error } }));
    expect(view.part('.compaction-error pre').textContent).toBe(error);
  });

  it('toggles the compaction error disclosure chevron when opened and closed', async () => {
    const view = renderChatView();
    view.send(report('failed', { error: { present: true, value: 'boom' } }));
    const details = view.part<HTMLDetailsElement>('.compaction-error');
    const summary = view.part('.compaction-error summary');
    const closedPath = summary.querySelector('svg path')?.getAttribute('d');
    expect(details.open).toBe(false);
    expect(closedPath).toBeTruthy();

    await toggle(details);
    expect(details.open).toBe(true);
    const openPath = summary.querySelector('svg path')?.getAttribute('d');
    expect(openPath).toBeTruthy();
    expect(openPath).not.toBe(closedPath);
  });

  it('joins adjacent streamed text into continuous Markdown and replaces it with the final summary', async () => {
    const view = renderChatView();
    view.send(chunk('**Con'));
    for (const text of ['tin', 'uous', '**\n\n', '- first\n', '- second']) { view.send(chunk(text)); }
    expect(view.all('.compaction-content [data-streamdown="strong"]').map((element) => element.textContent)).toEqual(['Continuous']);
    expect(view.all('.compaction-content li').map((element) => element.textContent)).toEqual(['first', 'second']);
    view.send(report('completed', { summary: { present: true, value: [{ type: 'text', text: '**Final**' }] } }));
    await toggle(view.part<HTMLDetailsElement>('.compaction-block'));
    expect(view.all('.compaction-content [data-streamdown="strong"]').map((element) => element.textContent)).toEqual(['Final']);
    expect(view.part('.compaction-content').textContent).not.toContain('Continuous');
  });

  it('preserves non-text order and uses type-specific placeholders for unsupported content', () => {
    const view = renderChatView();
    view.send(report('failed', { summary: { present: true, value: [
      { type: 'text', text: '**Before**' },
      { type: 'image', mimeType: 'image/png', data: 'AA==' },
      { type: 'text', text: '**After**' },
      { type: 'audio', mimeType: 'audio/wav', data: 'AA==' },
      { type: 'resource_link', uri: 'file:///summary', name: 'summary' },
      { type: 'resource', resource: { uri: 'file:///data', blob: 'AA==', mimeType: 'application/octet-stream' } },
    ] } }));
    expect(view.all('.compaction-content > *').map((element) => element.textContent)).toEqual([
      'Before', 'Unsupported image content', 'After', 'Unsupported audio content', 'Unsupported resource_link content', 'Unsupported resource content',
    ]);
  });

  it('measures live duration from the first in-progress report to the first terminal report, not subsequent patches', () => {
    const view = renderChatView();
    view.at(1000);
    view.send(withSummary());
    view.at(20_000);
    view.send(report(), chunk(' more'));
    view.at(55_432);
    view.send(report('completed'));
    expect(view.part('.compaction-header').textContent).toBe('Compaction completed in 54s');
    view.at(90_000);
    view.send(report('completed'), report('failed'));
    expect(view.part('.compaction-header').textContent).toBe('Compaction failed in 54s');
  });

  it.each(['failed', 'cancelled'])('times implicit first-chunk progress until %s', (status) => {
    const view = renderChatView();
    view.at(3000);
    view.send(chunk('Partial'));
    view.at(4600);
    view.send(report(status));
    expect(view.part('.compaction-header').textContent).toBe(`Compaction ${status} in 2s`);
  });

  it('omits zero-second and completed-snapshot durations', () => {
    const view = renderChatView();
    view.at(1000);
    view.send(report());
    view.at(1400);
    view.send(report('completed'), report('completed', {}, 'snapshot'));
    expect(view.all('.compaction-header').map((element) => element.textContent)).toEqual(['Compaction completed', 'Compaction completed']);
  });

  it('excludes replay progress and completion from duration, including a terminal report after load ends', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'loadSessionStart' }, withSummary(), report('in_progress', {}, 'pending'));
    view.at(54_000);
    view.send(report('completed'), { type: 'loadSessionEnd', ok: true });
    expect(view.part<HTMLDetailsElement>('.compaction-block').open).toBe(false);
    view.at(90_000);
    view.send(report('completed', {}, 'pending'));
    expect(view.all('.compaction-header').map((element) => element.textContent)).toEqual(['Compaction completed', 'Compaction completed']);
  });

  it('does not use unknown statuses or turn/session end as timing endpoints', () => {
    const view = renderChatView();
    view.connect();
    view.send(report('future'));
    view.at(10_000);
    view.send(report('completed'));
    expect(view.part('.compaction-header').textContent).toBe('Compaction completed');
    view.send({ type: 'clearTranscript' });
    view.connect();
    view.at(20_000);
    view.send({ type: 'promptStart' }, withSummary());
    view.at(25_000);
    view.send(report('future'), { type: 'promptEnd' }, { type: 'sessionEnded', message: 'Exited' });
    expect(view.part('.compaction-header').textContent).toBe('Compaction — unknown status: future');
    view.at(30_000);
    view.send(report('cancelled'));
    expect(view.part('.compaction-header').textContent).toBe('Compaction cancelled in 10s');
  });

  it('mounts compaction summary content only while its disclosure is open', async () => {
    const view = renderChatView();
    view.send(withSummary('completed'));
    const details = view.part<HTMLDetailsElement>('.compaction-block');
    expect(details.open).toBe(false);
    expect(details.querySelector('.compaction-content')).toBeNull();

    await toggle(details);
    expect(details.querySelector('.compaction-content [data-streamdown="strong"]')?.textContent).toBe('Summary');

    await toggle(details);
    expect(details.querySelector('.compaction-content')).toBeNull();
  });
});

describe('a thought', () => {
  it('is open with an indicator while the agent thinks, and closes with its duration when the answer starts', () => {
    const view = renderChatView();
    view.connect();
    view.at(1_000);
    view.thought('let me think');
    const thought = view.part<HTMLDetailsElement>('.thought-block');
    expect(hookClasses(thought)).toBe('thought-block streaming');
    expect(thought.open).toBe(true);
    const indicator = thought.querySelector('summary .thought-indicator');
    expect(indicator).not.toBeNull();
    expect(indicator?.getAttribute('aria-hidden')).toBe('true');
    expect(Array.from(indicator?.classList ?? [])).toEqual(expect.arrayContaining([
      'animate-pulse',
      'motion-reduce:animate-none',
      'forced-colors:border',
      'forced-colors:border-current',
    ]));
    expect(thought.querySelector('summary')?.textContent).toBe(' Thinking…');
    expect(thought.querySelector('.thought-content')?.textContent).toBe('let me think');

    view.at(3_000);
    view.answer('answer');

    expect(hookClasses(thought)).toBe('thought-block');
    expect(thought.open).toBe(false);
    expect(thought.querySelector('summary')?.textContent).toBe('Thought for 2s');
  });

  it('tells the store when the user opens or closes it', async () => {
    const view = renderChatView();
    view.connect();
    view.thought('hmm');
    const thought = view.part<HTMLDetailsElement>('.thought-block');

    await toggle(thought);

    expect(thought.open).toBe(false);
    expect(view.store.getSnapshot().transcript.entries[0]).toMatchObject({ parts: [{ kind: 'thought', open: false }] });
  });

  it('mounts thought content only while its disclosure is open', async () => {
    const view = renderChatView();
    view.connect();
    view.thought('**secret reasoning**');
    view.answer('answer');
    const thought = view.part<HTMLDetailsElement>('.thought-block');
    expect(thought.open).toBe(false);
    expect(thought.querySelector('.thought-content')).toBeNull();

    await toggle(thought);
    expect(thought.querySelector('.thought-content [data-streamdown="strong"]')?.textContent).toBe('secret reasoning');

    await toggle(thought);
    expect(thought.querySelector('.thought-content')).toBeNull();
  });
});

describe('tool calls', () => {
  it('gives an open tool output its own controller without the spring, on its scroll pane and content, until it closes', async () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 'run', title: 'npm test', status: 'running', content: [{ kind: 'text', text: 'Running' }] });
    const call = view.part<HTMLDetailsElement>('#tc-run');
    expect(toolOutputFollowing()).toEqual([]);

    await toggle(call);
    const [output, ...others] = toolOutputFollowing();
    assert.exists(output);
    expect(others).toEqual([]);
    expect(output.pane).toBe(call.querySelector('.tc-body > .tc-body-content'));
    expect(output.content).toBe(call.querySelector('.tc-body-content > .tc-body-inner'));

    await toggle(call);
    expect(toolOutputFollowing()).toEqual([]);
  });

  it('leaves the transcript Following while the user reads a tool output', async () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    view.toolCall({ toolCallId: 'run', title: 'npm test', status: 'running', content: [{ kind: 'text', text: 'Running' }] });
    await toggle(view.part<HTMLDetailsElement>('#tc-run'));
    const [output] = toolOutputFollowing();
    assert.exists(output);
    followingPanes.follow.mockClear();

    act(() => output.setFollowing(false));

    expect(view.part('#transcriptScroll').dataset['following']).toBe('true');
    expect(view.container.querySelector('#jumpToEnd')).toBeNull();
    expect(followingPanes.follow).not.toHaveBeenCalled();
  });

  it('reveals a running command in the header before output arrives and keeps it expanded through completion', async () => {
    const view = renderChatView();
    view.connect();
    const command = `python --input ${'long-path/'.repeat(30)}data.json\n  --format json`;
    view.toolCall({ toolCallId: 'long-command', title: command, status: 'running', content: [] });
    const details = view.part<HTMLDetailsElement>('#tc-long-command');
    const header = view.part('.tc-title');
    expect(details.open).toBe(false);
    expect(header.textContent).toBe(command);
    expect(header.classList.contains('truncate')).toBe(true);
    expect(view.container.querySelector('.tc-body')).toBeNull();

    await toggle(details);
    expect(details.open).toBe(true);
    expect(header.classList.contains('truncate')).toBe(false);
    expect(Array.from(header.classList)).toEqual(expect.arrayContaining(['min-w-0', 'whitespace-pre-wrap', 'wrap-anywhere']));
    expect(header.textContent).toBe(command);
    expect(view.part('.tc-body').style.display).toBe('none');

    view.toolCall({ toolCallId: 'long-command', content: [{ kind: 'commandOutput', text: 'Working…', truncated: false }] });
    expect(details.open).toBe(true);
    expect(view.part('.tc-command-text').textContent).toBe('Working…');
    expect(view.part('.tc-body').textContent).not.toContain(command);
    view.toolCall({ toolCallId: 'long-command', status: 'completed' });
    expect(details.open).toBe(true);
    expect(header.classList.contains('truncate')).toBe(false);

    await toggle(details);
    expect(details.open).toBe(false);
    expect(header.classList.contains('truncate')).toBe(true);
    expect(header.textContent).toBe(command);
  });

  it('shows a distinct non-spinning icon, accessible status, title, and text content for each tool call', async () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 't1', title: 'Run', status: 'running', content: [{ kind: 'text', text: 'one' }, { kind: 'text', text: 'two' }] });
    view.toolCall({ toolCallId: 't2' });
    view.toolCall({ toolCallId: 't3', title: 'Done', status: 'completed' });
    view.toolCall({ toolCallId: 't4', title: 'Fail', status: 'failed' });

    const [run, untitled, done, fail] = view.all('.tool-call-inline');
    assert.exists(run);
    assert.exists(untitled);
    assert.exists(done);
    assert.exists(fail);
    expect(run.id).toBe('tc-t1');
    expect(hookClasses(run.querySelector('.tc-icon'))).toBe('tc-icon running');
    expect(run.querySelector('.tc-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(run.querySelector('.tc-icon')?.textContent).toBe('');
    expect(Array.from(run.querySelector('.tc-summary')?.classList ?? [])).toEqual(expect.arrayContaining([
      'focus-visible:outline-1',
      'focus-visible:outline-ring',
    ]));
    expect(run.querySelector('.tc-summary .sr-only')?.textContent).toBe('Running: ');
    expect(run.querySelector('.tc-title')?.textContent).toBe('Run');
    await toggle(run as HTMLDetailsElement);
    expect([...run.querySelectorAll('.tc-body-block')].map((block) => block.textContent)).toEqual(['one', 'two']);
    expect(run.querySelector<HTMLElement>('.tc-body')?.style.display).toBe('');
    expect(run.querySelector('.tc-body-truncated')).toBeNull();
    expect(untitled.querySelector('.tc-title')?.textContent).toBe('Tool Call');
    expect(untitled.querySelector('.tc-summary .sr-only')?.textContent).toBe('Pending: ');
    await toggle(untitled as HTMLDetailsElement);
    expect(untitled.querySelector<HTMLElement>('.tc-body')?.style.display).toBe('none');
    expect(done.querySelector('.tc-summary .sr-only')?.textContent).toBe('Completed: ');
    expect(fail.querySelector('.tc-summary .sr-only')?.textContent).toBe('Failed: ');

    const svgs = [untitled, run, done, fail].map((el) => el.querySelector('.tc-icon svg'));
    for (const svg of svgs) {
      expect(svg).not.toBeNull();
      expect(Array.from(svg?.classList ?? [])).not.toContain('animate-spin');
    }
    expect(new Set(svgs.map((svg) => svg?.innerHTML)).size).toBe(4);
    expect(Array.from(svgs[1]?.classList ?? [])).toEqual(expect.arrayContaining(['animate-pulse', 'motion-reduce:animate-none']));
    expect(Array.from(svgs[0]?.classList ?? [])).not.toContain('animate-pulse');
  });

  it('draws no diffs while a tool call is closed, and once the user opens it draws each where it was reported among the texts', async () => {
    const view = renderChatView();
    view.connect();
    const edit: ToolCallContent = { kind: 'diff', files: [diffFile({
      operation: 'modify',
      path: 'src/a.ts',
      added: 1,
      removed: 1,
      hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' a', '-b', '+B', ' c'] }],
      opens: 'fileAndChanges',
    })] };
    view.toolCall({ toolCallId: 't1', title: 'Edit', status: 'completed', content: [{ kind: 'text', text: 'before' }, edit, { kind: 'text', text: 'after' }] });
    view.toolCall({ toolCallId: 't2', title: 'Edit', status: 'completed', content: [edit] });
    const [call, onlyDiffs] = view.all('.tool-call-inline');
    assert.exists(call);
    assert.exists(onlyDiffs);
    expect(call.querySelector('.tc-diff')).toBeNull();

    await toggle(call as HTMLDetailsElement);
    await toggle(onlyDiffs as HTMLDetailsElement);

    expect([...call.querySelectorAll('.tc-body-inner > *')].map((block) => block.className.split(' ')[0])).toEqual(['tc-body-block', 'tc-diff', 'tc-body-block']);
    expect(onlyDiffs.querySelector<HTMLElement>('.tc-body')?.style.display).toBe('');
    const header = call.querySelector('.tc-diff-header');
    expect([...(header?.children ?? [])].map((part) => part.textContent)).toEqual(['Modified', 'src/a.ts', '+1', '−1']);
    const lineType = (cell: Element) => /diff-(?:gutter|code)-(\w+)/.exec(cell.className)?.[1] ?? '';
    expect(
      [...call.querySelectorAll('.tc-diff tr.diff-line')].map((row) => [...row.querySelectorAll('td')].map((cell) => `${lineType(cell)}:${cell.textContent}`)),
    ).toEqual([
      ['normal:1', 'normal:1', 'normal:a'],
      ['delete:2', 'delete:', 'delete:b'],
      ['insert:', 'insert:2', 'insert:B'],
      ['normal:3', 'normal:3', 'normal:c'],
    ]);
  });

  it('keeps an open tool call and does not jump to the end when recovery replaces its turn', async () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 'read', title: 'Read file', status: 'running', content: [{ kind: 'text', text: 'Partial result' }] });
    const call = view.part<HTMLDetailsElement>('.tool-call-inline');
    await toggle(call);
    expect(call.open).toBe(true);
    const { projection, entries, nextId } = view.store.getSnapshot().transcript;
    const turn = entries[0];
    assert.exists(projection);
    assert(turn?.kind === 'turn');
    const scroll = view.part('#transcriptScroll');
    act(() => transcriptFollowing.setFollowing(false));
    transcriptFollowing.follow.mockClear();

    view.send({ type: 'contentPatch', target: projection.target, base: projection.revision, revision: projection.revision + 10,
      currentTurn: null, nextId, usage: null, running: false, versions: { entries: [[turn.id, projection.revision + 10]], terminals: [] },
      patches: [{ kind: 'replace', id: turn.id, entry: { kind: 'turn', id: turn.id, parts: [{ kind: 'toolCalls', collapsed: false,
        toolCalls: [{ toolCallId: 'read', title: 'Read file', status: 'completed', open: false, content: [{ kind: 'text', text: 'Complete result' }] }],
      }] } }],
    });

    expect(view.part('#transcriptScroll')).toBe(scroll);
    expect(transcriptFollowing.follow).not.toHaveBeenCalled();
    expect(view.part<HTMLDetailsElement>('.tool-call-inline')).toBe(call);
    expect(call.open).toBe(true);
    expect(call.textContent).toContain('Complete result');
  });

  it("heads each file with its operation and paths, and notes why a file shows no lines", async () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 't1', title: 'Apply patch', status: 'failed', content: [
      { kind: 'diff', files: [
        diffFile({ operation: 'move', path: 'src/math.ts', oldPath: 'src/util.ts', note: 'noPatch' }),
        diffFile({ operation: 'delete', path: '/elsewhere/logo.png', note: 'noPatch' }),
      ] },
      { kind: 'diff', files: [diffFile({ operation: 'modify', path: 'src/left-out.ts', note: 'noLines' })] },
    ] });

    expect(view.all('.tc-diff-file').map((file) => [file.querySelector('.tc-diff-header')?.textContent, file.querySelector('.tc-diff-note')?.textContent])).toEqual([
      ['Movedsrc/util.ts → src/math.ts', 'No patch reported'],
      ['Deleted/elsewhere/logo.png', 'No patch reported'],
      ['Modifiedsrc/left-out.ts', "No lines in the agent's patch"],
    ]);
    expect(view.container.querySelector('.tc-diff table')).toBeNull();
  });

  it("makes each file's path a link that opens it, with the context VS Code's menu reads; a move's source and a directory are not links", () => {
    const view = renderChatView();
    view.connect();
    const target = { configuredName: 'configured-fake', sessionId: SESSION_ID, generation: 3, projection: 7 };
    view.send({ type: 'contentSnapshot', queue: [], composer: { text: '', revision: 0 }, target, revision: 0, entries: [], currentTurn: null, nextId: 1, usage: null, terminals: [] });
    view.toolCall({ toolCallId: 't1', title: 'Edit', status: 'failed', content: [
      { kind: 'diff', files: [diffFile({
        operation: 'modify',
        path: 'a.ts',
        added: 1,
        removed: 1,
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
        opens: 'fileAndChanges',
      })] },
      { kind: 'diff', files: [
        diffFile({ operation: 'move', path: 'src/math.ts', oldPath: 'src/util.ts', note: 'noPatch' }),
        diffFile({ operation: 'add', path: 'dist', note: 'noPatch', opens: null }),
      ] },
    ] });
    view.takePosted();

    const links = view.all('.tc-diff-link');
    expect(links.map((link): unknown[] => [link.textContent, JSON.parse(link.dataset['vscodeContext'] ?? 'null') as unknown])).toEqual([
      ['a.ts', { webviewSection: 'toolCallDiffFile', yourTurnTarget: target, yourTurnToolCallId: 't1', yourTurnDiffFile: 0, yourTurnDiffFileHasLines: true, preventDefaultContextMenuItems: true }],
      ['src/math.ts', { webviewSection: 'toolCallDiffFile', yourTurnTarget: target, yourTurnToolCallId: 't1', yourTurnDiffFile: 1, yourTurnDiffFileHasLines: false, preventDefaultContextMenuItems: true }],
    ]);
    expect(view.all('.tc-diff-path').map((path) => path.textContent)).toEqual(['a.ts', 'src/util.ts → src/math.ts', 'dist']);

    fireEvent.click(view.part('.tc-diff-file:nth-child(1) .tc-diff-link'));
    expect(view.takePosted()).toEqual([{ type: 'openFile', target, toolCallId: 't1', file: 0 }]);
  });

  it("gives a command's output and its tool call's title the context Open in Terminal reads: its session, the title, and its terminal or the tool call itself", async () => {
    const view = renderChatView();
    view.connect();
    const target = { configuredName: 'configured-fake', sessionId: SESSION_ID, generation: 3, projection: 7 };
    view.send({ type: 'contentSnapshot', queue: [], composer: { text: '', revision: 0 }, target, revision: 0,
      entries: [], currentTurn: null, nextId: 1, usage: null, terminals: [] });
    view.send({ type: 'terminal', terminalId: 'term', text: 'ok', truncated: false, exitStatus: null });
    view.toolCall({ toolCallId: 'c1', title: 'npm test', content: [{ kind: 'terminal', terminalId: 'term' }] });
    view.toolCall({ toolCallId: 'c2', title: '', content: [{ kind: 'commandOutput', text: 'a.ts', truncated: false }] });
    view.toolCall({ toolCallId: 'c3', title: 'Read a.ts', content: [{ kind: 'text', text: 'a' }] });
    const contexts = (selector: string) => view.all(selector).map((element) => JSON.parse(element.dataset['vscodeContext'] ?? 'null') as unknown);

    const expected = [
      { webviewSection: 'commandOutput', yourTurnTarget: target, yourTurnTitle: 'npm test', yourTurnTerminalId: 'term' },
      { webviewSection: 'commandOutput', yourTurnTarget: target, yourTurnTitle: 'Tool Call', yourTurnToolCallId: 'c2' },
    ];
    expect(contexts('.tc-summary')).toEqual([...expected, null]);
    await toggle(view.part<HTMLDetailsElement>('#tc-c1'));
    await toggle(view.part<HTMLDetailsElement>('#tc-c2'));
    expect(contexts('.tc-command')).toEqual(expected);
  });

  it("shows a command's terminal in its tool call as it updates and ends without a summary spinner", async () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 't1', title: 'npm test', status: 'completed', content: [{ kind: 'terminal', terminalId: 'term' }] });
    await toggle(view.part<HTMLDetailsElement>('#tc-t1'));
    expect(view.container.querySelector('.tc-body .tc-command')).toBeNull();

    view.send({ type: 'terminal', terminalId: 'term', text: 'running tests', truncated: false, exitStatus: null });
    expect(view.container.querySelector('.tc-running')).toBeNull();
    expect(view.part('.tc-command-text').textContent).toBe('running tests');

    view.send({ type: 'terminal', terminalId: 'term', text: 'all passed', truncated: false, exitStatus: { exitCode: 0, signal: null } });
    expect(view.container.querySelector('.tc-running')).toBeNull();
    expect(view.part('.tc-command').textContent).toBe('all passed');
  });

  it("notes a command's earlier output not shown above its text, and how it failed below", async () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'terminal', terminalId: 'term', text: 'Error: 3 tests failed', truncated: true, exitStatus: { exitCode: 1, signal: null } });
    view.toolCall({ toolCallId: 't1', title: 'npm test', content: [{ kind: 'terminal', terminalId: 'term' }] });
    await toggle(view.part<HTMLDetailsElement>('#tc-t1'));

    expect([...view.part('.tc-command').children].map((part) => [part.className.split(' ')[0], part.textContent])).toEqual([
      ['tc-command-cut', 'Earlier output not shown'],
      ['tc-command-text', 'Error: 3 tests failed'],
      ['tc-command-failure', 'Exit code 1'],
    ]);
    expect(view.container.querySelector('.tc-body-truncated')).toBeNull();
  });

  it("shows a command's text sent as text the same way", async () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 't1', title: 'ls', status: 'running', content: [{ kind: 'commandOutput', text: 'a.ts\nb.ts', truncated: true }] });
    await toggle(view.part<HTMLDetailsElement>('#tc-t1'));

    expect(view.part('.tc-command-cut').textContent).toBe('Earlier output not shown');
    expect(view.part('.tc-command-text').textContent).toBe('a.ts\nb.ts');
    expect(view.container.querySelector('.tc-running')).toBeNull();
  });

  it('says the agent disconnected before a command still running finished, once its session ends', async () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'terminal', terminalId: 'term', text: 'watching', truncated: false, exitStatus: null });
    view.toolCall({ toolCallId: 't1', title: 'npm run watch', content: [{ kind: 'terminal', terminalId: 'term' }] });

    view.send({ type: 'sessionEnded', message: 'Fake exited unexpectedly (code 1).' });
    await toggle(view.part<HTMLDetailsElement>('#tc-t1'));

    expect(view.container.querySelector('.tc-running')).toBeNull();
    expect(view.part('.tc-command-disconnected').textContent).toBe('The agent disconnected before the command finished.');
  });

  it('notes content cut off at the limit', async () => {
    const view = renderChatView();
    view.connect();

    view.toolCall({ toolCallId: 't1', title: 'Run', content: [{ kind: 'text', text: 'x'.repeat(25_000) }] });
    await toggle(view.part<HTMLDetailsElement>('#tc-t1'));

    expect(view.part('.tc-body-block').textContent).toHaveLength(20_000);
    expect(view.part('.tc-body-truncated').textContent).toBe('... (output truncated)');
  });

  it('opens a failed tool call, and tells the store when the user closes it', async () => {
    const view = renderChatView();
    view.connect();
    view.toolCall({ toolCallId: 't1', title: 'Run', status: 'failed' });
    const call = view.part<HTMLDetailsElement>('#tc-t1');
    expect(call.open).toBe(true);

    await toggle(call);

    expect(call.open).toBe(false);
    expect(view.store.getSnapshot().transcript.entries[0]).toMatchObject({ parts: [{ kind: 'toolCalls', toolCalls: [{ open: false }] }] });
  });

  it('counts the tool calls and collapses or expands the list on a click of the count', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    view.toolCall({ toolCallId: 't1', title: 'Read' });
    const summary = view.part('.turn-tools-summary');
    const list = view.part('.turn-tools-list');
    expect(summary.textContent).toBe('1 tool call');

    for (const id of ['t2', 't3', 't4']) {
      view.toolCall({ toolCallId: id, title: 'Read' });
    }
    view.send({ type: 'promptEnd' });
    expect(summary.textContent).toBe('4 tool calls');
    expect(hookClasses(list)).toBe('turn-tools-list collapsed');

    fireEvent.click(summary);
    expect(summary.textContent).toBe('4 tool calls');
    expect(hookClasses(list)).toBe('turn-tools-list');
  });

  it('mounts tool call items in a collapsed group only once expanded', () => {
    const view = renderChatView();
    view.connect();
    view.send({ type: 'promptStart' });
    for (const id of ['t1', 't2', 't3', 't4']) {
      view.toolCall({ toolCallId: id, title: `Read ${id}`, status: 'completed' });
    }
    view.send({ type: 'promptEnd' });
    const summary = view.part('.turn-tools-summary');
    const list = view.part('.turn-tools-list');
    expect(hookClasses(list)).toBe('turn-tools-list collapsed');
    expect(list.querySelectorAll('.tool-call-inline')).toHaveLength(0);

    fireEvent.click(summary);
    expect(list.querySelectorAll('.tool-call-inline')).toHaveLength(4);

    fireEvent.click(summary);
    expect(list.querySelectorAll('.tool-call-inline')).toHaveLength(0);
  });

  it('mounts a tool call body and resolves its Markdown images only while open, keeping command summary context while closed', async () => {
    const view = renderChatView();
    view.connect();
    const target = { configuredName: 'configured-fake', sessionId: SESSION_ID, generation: 1, projection: 1 };
    view.send({ type: 'contentSnapshot', queue: [], composer: { text: '', revision: 0 }, target, revision: 0,
      entries: [], currentTurn: null, nextId: 1, usage: null, terminals: [] });
    view.takePosted();
    view.toolCall({ toolCallId: 't1', title: 'Run check', status: 'completed', content: [
      { kind: 'commandOutput', text: 'ok', truncated: false },
      { kind: 'text', text: '![Chart](https://images.example/chart.png)' },
    ] });
    const call = view.part<HTMLDetailsElement>('#tc-t1');
    expect(call.open).toBe(false);
    expect(call.querySelector('.tc-body')).toBeNull();
    expect(view.takePosted()).toEqual([]);
    expect(JSON.parse(call.querySelector<HTMLElement>('.tc-summary')?.dataset['vscodeContext'] ?? 'null')).toEqual({
      webviewSection: 'commandOutput',
      yourTurnTarget: target,
      yourTurnTitle: 'Run check',
      yourTurnToolCallId: 't1',
    });

    await toggle(call);
    expect(call.querySelector('.tc-command-text')?.textContent).toBe('ok');
    expect(view.takePosted()).toEqual([{ type: 'markdownImageContext', target }]);

    await toggle(call);
    expect(call.querySelector('.tc-body')).toBeNull();
  });
});
