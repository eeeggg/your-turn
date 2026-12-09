import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished } from 'vitest';
import { JSDOM, VirtualConsole, type DOMWindow } from 'jsdom';
import type { WebviewApi } from 'vscode-webview';
import { renderChatHtml } from '@/adapters/ChatHtml';
import type { ExtensionToWebviewMessage, PlanStep, PresentationTarget, SessionSnapshot, ToolCallContent, WebviewToExtensionMessage } from '@/shared/WebviewMessages';
import { setup as retainedSession, sessionInfo } from '@tests/unit/core/ChatViewControllerTestSupport';
import { ContentProjection, isContentReport, type ContentReport, type FixtureMessage } from '@tests/ContentProjection';
import { initialState, update } from '@/webview/state/RootState';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const bundlePath = join(repoRoot, 'dist', 'webview', 'bundle.js');
const sourceDir = join(repoRoot, 'src', 'webview');
const nonce = 'test-nonce';
const scriptUri = 'bundle.js';
export const DEFAULT_SESSION_ID = 'ad95961b-770b-4c48-bde9-5869ab4086bd';
const DEFAULT_TAB_ID = 'tab-primary';

export interface ChatPage {
  readonly window: DOMWindow;
  readonly document: Document;
  /** Errors raised by the page's script, including uncaught exceptions in event handlers, and what it logs as errors or warnings. */
  readonly errors: string[];
  /** Messages posted to the extension since the last call. */
  takePosted(): WebviewToExtensionMessage[];
  takeComposerEdits(): Extract<WebviewToExtensionMessage, { type: 'composerEdited' }>[];
  /** The value most recently passed to `setState`. */
  savedState(): unknown;
  target(): PresentationTarget;
  /** Deliver a message from the extension. */
  send(message: FixtureMessage): void;
  byId<T extends HTMLElement = HTMLElement>(id: string): T;
  typePrompt(text: string): void;
  /** Press a key in the prompt box; false when the page prevented what the textarea itself would do. */
  pressKey(key: string, init?: KeyboardEventInit): boolean;
  close(): void;
}

let bundle: string | undefined;

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** The compiled webview script, refusing to run against a build older than its sources. */
function readBundle(): string {
  if (bundle !== undefined) {
    return bundle;
  }
  const builtAt = statSync(bundlePath, { throwIfNoEntry: false })?.mtimeMs;
  if (builtAt === undefined) {
    throw new Error(`${bundlePath} is missing; run \`npm run compile\` first.`);
  }
  for (const file of readdirSync(sourceDir, { recursive: true, encoding: 'utf8' })) {
    if (statSync(join(sourceDir, file)).mtimeMs > builtAt) {
      throw new Error(`${bundlePath} is older than src/webview/${file}; run \`npm run compile\` first.`);
    }
  }
  bundle = readFileSync(bundlePath, 'utf8');
  return bundle;
}

/**
 * Load the chat webview into a fresh jsdom window: the production HTML from
 * `renderChatHtml`, with the compiled bundle inlined where the webview would
 * load it, and a fake `acquireVsCodeApi`.
 */
export function loadChatPage(options: { savedState?: unknown; retained?: boolean } = {}): ChatPage {
  const runtime = options.retained ? retainedSession(undefined, (sessions) => { for (const prompt of sessions.prompts.splice(0)) { prompt.reply.resolve(undefined); } }) : undefined;
  const submissions: WebviewToExtensionMessage[] = [];
  const content = new ContentProjection();
  let projection = initialState;
  const scriptTag = `<script nonce="${nonce}" src="${scriptUri}"></script>`;
  const html = renderChatHtml({ cspSource: 'test-csp', nonce, styleUris: ['bundle.css', 'chat.css'], scriptUri });
  if (!html.includes(scriptTag)) {
    throw new Error('renderChatHtml no longer emits the expected script tag');
  }
  // A replacer function inserts the bundle verbatim; a replacement string would expand `$&`-style patterns in it.
  const inlined = html.replace(scriptTag, () => `<script nonce="${nonce}">${readBundle()}</script>`);

  // VS Code serializes everything crossing the webview boundary; cloning keeps
  // the page and the test from sharing objects.
  let posted: WebviewToExtensionMessage[] = [];
  const composerEdits: Extract<WebviewToExtensionMessage, { type: 'composerEdited' }>[] = [];
  let state = structuredClone(options.savedState);
  const api: WebviewApi<unknown> = {
    postMessage: (message) => {
      const input = structuredClone(message as WebviewToExtensionMessage);
      if (input.type === 'composerEdited') {
        composerEdits.push(input);
        if (runtime) { runtime.sessions.editComposer(input.target, input.target.generation, input.revision, input.text); }
        return;
      }
      posted.push(input);
      if (input.type === 'sendPrompt' || input.type === 'queueChanged') { submissions.push(input); }
    },
    getState: () => structuredClone(state),
    setState: (next) => {
      state = structuredClone(next);
      return next;
    },
  };
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(error.stack ?? error.message));
  // React's development build reports misuse, such as a list without keys, on the console.
  for (const level of ['error', 'warn'] as const) {
    virtualConsole.on(level, (...args: unknown[]) => errors.push(`console.${level}: ${args.map(String).join(' ')}`));
  }

  const dom = new JSDOM(inlined, {
    runScripts: 'dangerously',
    // Gives the window `requestAnimationFrame`, as a webview has.
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      onTestFinished(() => {
        try {
          expect(errors).toEqual([]);
        } finally {
          window.close();
        }
      });
      // jsdom does not implement scrolling, or the layout that would resize anything.
      window.Element.prototype.scrollIntoView = () => undefined;
      Object.assign(window, { acquireVsCodeApi: () => api, ResizeObserver: NoResizeObserver });
    },
  });
  const { window } = dom;
  const { document } = window;

  const deliver = (message: ExtensionToWebviewMessage): void => {
    projection = update(projection, message, Date.now()).state;
    window.dispatchEvent(new window.MessageEvent('message', { data: structuredClone(message) }));
  };
  if (runtime) {
    const post = runtime.environment.post.bind(runtime.environment);
    runtime.environment.post = (message) => {
      post(message);
      if (message.type === 'viewSnapshot' || message.type === 'contentSnapshot' || message.type === 'contentPatch') { deliver(message); }
    };
  }
  const accept = () => {
    if (!runtime?.sessions.session) { return; }
    for (const message of submissions.splice(0)) {
      void runtime.controller.handleMessage(message);
    }
  };
  let target: PresentationTarget | undefined;
  const send = (message: FixtureMessage) => {
    if (message.type === 'contentSnapshot') { target = message.target; }
    if (message.type === 'viewSnapshot' && message.content) { target = message.content.target; }
    if (runtime) {
      if (message.type === 'state' && message.session) {
        runtime.sessions.activeId = message.session.sessionId;
        runtime.sessions.session = sessionInfo({ sessionId: message.session.sessionId, agentName: message.session.agentName, availableCommands: message.session.commands });
        runtime.sessions.retained.attach(runtime.sessions.session);
      }
      if (message.type === 'loadSessionStart') { runtime.controller.notifyLoadSessionStart(runtime.sessions.activeId ?? ''); }
      if (message.type === 'loadSessionEnd') { runtime.controller.notifyLoadSessionEnd(message.ok); }
      if (message.type === 'promptStart') { runtime.sessions.applyForegroundState(runtime.sessions.activeId ?? '', 'running'); }
      if (message.type === 'promptEnd' && runtime.sessions.session) { runtime.sessions.finishProjectedTurn(Date.now()); }
      if (message.type === 'promptMessage') {
        runtime.controller.handleSessionUpdate(runtime.sessions.activeId ?? '', { kind: 'promptMessage', messageId: message.messageId, text: message.text });
        return;
      }
      if (message.type === 'agentText' || message.type === 'promptText') {
        runtime.controller.handleSessionUpdate(runtime.sessions.activeId ?? '', { kind: message.type, messageId: message.messageId, text: message.text });
        runtime.controller.notifyActiveSessionChanged();
        return;
      }
    }
    const projected = !runtime ? content.project(message, projection.transcript, window.Date.now(), projection.activeSession?.turnRunning, projection.activeSession?.loading) : undefined;
    if (projected) { deliver(projected); }
    if (!isContentReport(message)) { deliver(message); }
    if (runtime && message.type === 'state' && message.session) {
      runtime.controller.notifyActiveSessionChanged();
      target = runtime.environment.transcript().projection?.target;
    }
    accept();
  };

  const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = document.getElementById(id);
    if (!el) {
      throw new Error(`#${id} not found`);
    }
    return el as T;
  };

  return {
    window,
    document,
    errors,
    takePosted() {
      accept();
      const taken = posted;
      posted = [];
      return taken;
    },
    takeComposerEdits: () => composerEdits.splice(0),
    savedState: () => state,
    target: () => {
      const issued = runtime?.environment.transcript().projection?.target ?? target;
      if (!issued) { throw new Error('Missing issued projection'); }
      return issued;
    },
    send,
    byId,
    typePrompt(text) {
      const input = byId<HTMLTextAreaElement>('promptInput');
      // Typing changes the value without the element's own `value` setter, which React
      // intercepts to tell its own updates from the user's; setting it there would hide the edit.
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set?.call(input, text);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    pressKey(key, init = {}) {
      const unhandled = byId('promptInput').dispatchEvent(
        new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );
      accept();
      return unhandled;
    },
    close: () => window.close(),
  };
}

function sessionSnapshot(session: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    sessionId: DEFAULT_SESSION_ID,
    agentName: 'Fake Agent',
    cwd: '/work/project',
    pickers: [],
    commands: [],
    ...session,
  };
}

/** Send a `state` message describing the active session, as the extension does on connect. */
export function connect(page: ChatPage, session: Partial<SessionSnapshot> = {}, tabId = DEFAULT_TAB_ID): void {
  const full = sessionSnapshot(session);
  page.send({ type: 'state', activeSessionId: full.sessionId, session: full });
  page.send({ type: 'sessionTabs', selectedTabId: tabId, tabs: [{
    tabId, title: full.title ?? null, agentName: full.agentName, cwd: full.cwd, additionalDirectories: [], status: 'quiet',
    review: { modified: false, created: false, deleted: false },
  }] });
}

export function answer(page: ChatPage, text: string, messageId: string | null = null): void {
  page.send({ type: 'agentText', messageId, text });
}

export function thought(page: ChatPage, text: string, messageId: string | null = null): void {
  page.send({ type: 'thoughtText', messageId, text });
}

/** A prompt the agent replays while a session loads. */
export function replayed(page: ChatPage, text: string, messageId: string | null = null): void {
  page.send({ type: 'promptText', messageId, text });
}

export function toolCall(page: ChatPage, report: Omit<Extract<ContentReport, { type: 'toolCall' }>, 'type'>): void {
  page.send({ type: 'toolCall', ...report });
}

/** A tool call's content of text blocks only. */
export function texts(...items: string[]): ToolCallContent[] {
  return items.map((text) => ({ kind: 'text', text }));
}

export function plan(page: ChatPage, ...steps: PlanStep[]): void {
  page.send({ type: 'plan', steps });
}

/** The text an element shows; for a message, its content without the labels of its copy controls. */
export function shownText(element: Element): string {
  return (element.querySelector(':scope > .message-content') ?? element).textContent;
}

/** Click the summary, as the user does, and wait for the `toggle` event the browser queues. */
export async function toggle(details: HTMLDetailsElement | null): Promise<void> {
  if (!details) {
    throw new Error('no details element to toggle');
  }
  const toggled = new Promise((resolve) => details.addEventListener('toggle', resolve, { once: true }));
  details.querySelector('summary')?.click();
  await toggled;
}
