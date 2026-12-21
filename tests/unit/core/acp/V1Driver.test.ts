import { describe, expect, it, vi } from 'vitest';
import { methods, RequestError } from '@agentclientprotocol/sdk';
import type * as Acp from '@agentclientprotocol/sdk';
import { PermissionRequests, type PermissionChooser } from '@/core/PermissionRequests';
import {
  AuthRequired,
  UnknownSession,
  type ConfigOption,
  type SessionRoots,
  type SessionUpdate
} from '@/core/acp/AcpDriver';
import { v1InitializeRequest } from '@/core/acp/V1Driver';
import type { ClientHandlers } from '@/core/ClientHandlers';
import { connectedDriver, fakeAgent, work, type AgentScript } from '@tests/unit/core/InProcessAgents';

const SESSION_ID = 'd61830f2-9be4-4d57-82c1-6a7ef04593b8';
const OTHER_SESSION_ID = '7e29b541-c830-46f9-a2d6-3510be8479ac';
const LISTED_SESSION_ID = 'b0a745d9-3f28-41c6-95e2-8d6107ace439';
const OTHER_LISTED_SESSION_ID = '4c95e7a1-862d-4b30-b9f8-12a063de574c';

it.each(['end_turn', 'cancelled'] as const)('preserves the prompt stop reason %s for runtime completion', async (stopReason) => {
  const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.prompt, () => ({ stopReason })));

  expect(await driver.prompt(SESSION_ID, [{ kind: 'text', text: 'go' }])).toEqual({ stopReason });
});

/** The session updates the driver passes up for those an agent sends during a prompt. */
async function translated(...updates: Acp.SessionUpdate[]): Promise<SessionUpdate[]> {
  const { driver, updates: received } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.prompt, async ({ client }) => {
    for (const update of updates) {
      await client.notify(methods.client.session.update, { sessionId: SESSION_ID, update });
    }
    return { stopReason: 'end_turn' };
  }));
  await driver.prompt(SESSION_ID, [{ kind: 'text', text: 'go' }]);
  return received.map(([, update]) => update);
}

/** The config options of a session the agent creates with these. */
async function configOptionsOf(...options: Acp.SessionConfigOption[]): Promise<ConfigOption[] | null> {
  const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.new, () => ({ sessionId: SESSION_ID, configOptions: options })));
  return (await driver.newSession(work)).configOptions;
}

const modelOption: Acp.SessionConfigOption = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: 'a',
  options: [{ value: 'a', name: 'Model A' }, { value: 'b', name: 'Model B', description: 'The big one' }],
};

describe('V1Driver', () => {
  it('preserves embedded resources and references in tool content and excludes private content', async () => {
    const updates = await translated({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Images', content: [
      { type: 'content', content: { type: 'resource', resource: { uri: 'file:///graph.png', mimeType: 'image/png', blob: 'AAAA' } } },
      { type: 'content', content: { type: 'resource_link', uri: 'https://example.com/image', name: 'image', mimeType: 'image/png' } },
      { type: 'content', content: { type: 'text', text: 'hidden', annotations: { audience: ['assistant'] } } },
      { type: 'content', content: { type: 'resource', annotations: { audience: ['assistant'] }, resource: { uri: 'file:///private.png', mimeType: 'image/png', blob: 'hidden' } } },
      { type: 'content', content: { type: 'text', text: 'after' } },
    ] });
    expect(updates.filter((update) => update.kind === 'toolCall')).toEqual([
      { kind: 'toolCall', toolCallId: 'c1', title: 'Images', content: [
        { kind: 'image', data: 'AAAA', mimeType: 'image/png' },
        { kind: 'image', data: '', mimeType: 'image/png', reference: true },
        { kind: 'text', text: 'after' },
      ] },
    ]);
  });

  it('keeps both overlapping requests pending through cancellation until their responses arrive', async () => {
    const replies: (() => void)[] = [];
    let cancelled!: () => void;
    const cancellation = new Promise<void>((resolve) => { cancelled = resolve; });
    const { driver } = await connectedDriver(() => fakeAgent()
      .onRequest(methods.agent.session.prompt, async () => {
        await new Promise<void>((resolve) => replies.push(resolve));
        return { stopReason: 'cancelled' };
      })
      .onRequest(methods.agent.session.list, () => ({ sessions: [] }))
      .onNotification(methods.agent.session.cancel, () => cancelled()), {
      permissions: { requestPermission: vi.fn(), cancelSession: () => {} },
    });
    const completed: string[] = [];
    const first = driver.prompt(SESSION_ID, [{ kind: 'text', text: 'first' }]).then(() => { completed.push('first'); });
    const second = driver.prompt(SESSION_ID, [{ kind: 'text', text: 'steer' }]).then(() => { completed.push('second'); });
    await driver.listSessions({});
    await driver.cancel(SESSION_ID);
    await cancellation;
    expect(completed).toEqual([]);
    for (const reply of replies) { reply(); }
    await Promise.all([first, second]);
    expect(completed).toEqual(['first', 'second']);
  });

  it.each(['first', 'second'] as const)('keeps overlapping prompt completions independent when %s finishes first', async (early) => {
    const replies = new Map<string, () => void>();
    const { driver } = await connectedDriver(() => fakeAgent()
      .onRequest(methods.agent.session.prompt, async ({ params }) => {
        const block = params.prompt[0];
        if (block?.type !== 'text') { throw new Error('expected text'); }
        await new Promise<void>((resolve) => replies.set(block.text, resolve));
        return { stopReason: 'end_turn' };
      })
      .onRequest(methods.agent.session.list, () => ({ sessions: [] })));
    const completed: string[] = [];
    const first = driver.prompt(SESSION_ID, [{ kind: 'text', text: 'first' }]).then(() => { completed.push('first'); });
    const second = driver.prompt(SESSION_ID, [{ kind: 'text', text: 'second' }]).then(() => { completed.push('second'); });
    await driver.listSessions({});
    replies.get(early)?.();
    await (early === 'first' ? first : second);
    expect(completed).toEqual([early]);
    replies.get(early === 'first' ? 'second' : 'first')?.();
    await Promise.all([first, second]);
    expect(completed).toEqual(early === 'first' ? ['first', 'second'] : ['second', 'first']);
  });

  it('advertises support for ID-addressed session compaction', () => {
    expect(v1InitializeRequest('1.2.3').clientCapabilities).toEqual({ elicitation: { form: {}, url: {} }, session: { compaction: {}, configOptions: { boolean: {} } }, subagents: {} });
  });

  describe('the agent', () => {
    it('describes the agent as its initialize response does', async () => {
      const { driver } = await connectedDriver(() => fakeAgent({
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: [{ id: 'token', name: 'Token', description: 'Paste an API token' }, { id: 'browser', name: 'Browser' }],
      }));

      expect(driver.agent).toEqual({
        displayName: 'Fake Agent',
        capabilities: { list: true, load: true, resume: false, additionalDirectories: false },
        authMethods: [
          { id: 'token', name: 'Token', description: 'Paste an API token' },
          { id: 'browser', name: 'Browser', description: null },
        ],
      });
    });

    it('names the agent by its name when it has no title, and not at all when it gives none', async () => {
      const named = await connectedDriver(() => fakeAgent({ agentInfo: { name: 'fake-agent', version: '1' } }));
      const unnamed = await connectedDriver(() => fakeAgent({ agentInfo: null }));

      expect(named.driver.agent.displayName).toBe('fake-agent');
      expect(unnamed.driver.agent.displayName).toBeNull();
    });

    it('supports additional directories when its session capabilities advertise them', async () => {
      const { driver } = await connectedDriver(() => fakeAgent({ agentCapabilities: { sessionCapabilities: { additionalDirectories: {} } } }));

      expect(driver.agent.capabilities.additionalDirectories).toBe(true);
    });
  });

  it('tags every session update it passes up with its schema, v1', async () => {
    const { driver, schemas } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.prompt, async ({ client }) => {
      await client.notify(methods.client.session.update, { sessionId: SESSION_ID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } });
      await client.notify(methods.client.session.update, { sessionId: OTHER_SESSION_ID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } });
      return { stopReason: 'end_turn' };
    }));
    await driver.prompt(SESSION_ID, [{ kind: 'text', text: 'go' }]);
    expect(schemas).toEqual(['v1', 'v1']);
  });

  describe('session updates', () => {
    it('passes user-visible image chunks in their reported order', async () => {
      expect(await translated(
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'AAAA', mimeType: 'image/png' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'BBBB', mimeType: 'image/png', annotations: { audience: ['assistant'] } } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after' } },
      )).toEqual([
        { kind: 'agentText', messageId: null, text: 'before' },
        { kind: 'agentImage', messageId: null, data: 'AAAA', mimeType: 'image/png' },
        { kind: 'agentText', messageId: null, text: 'after' },
      ]);
    });

    it('passes images in thoughts and replayed prompts without showing assistant-only images', async () => {
      expect(await translated(
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'image', data: 'AAAA', mimeType: 'image/png' } },
        { sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'image', data: 'BBBB', mimeType: 'image/png' } },
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'image', data: 'CCCC', mimeType: 'image/png', annotations: { audience: ['assistant'] } } },
      )).toEqual([
        { kind: 'thoughtImage', messageId: null, data: 'AAAA', mimeType: 'image/png' },
        { kind: 'promptImage', messageId: 'u1', data: 'BBBB', mimeType: 'image/png' },
      ]);
    });

    it('preserves image content in tool calls in the reported order', async () => {
      expect(await translated({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Inspect', content: [
        { type: 'content', content: { type: 'text', text: 'before' } },
        { type: 'content', content: { type: 'image', data: 'AAAA', mimeType: 'image/png' } },
        { type: 'content', content: { type: 'text', text: 'after' } },
      ] })).toEqual([{ kind: 'toolCall', toolCallId: 't1', title: 'Inspect', content: [
        { kind: 'text', text: 'before' }, { kind: 'image', data: 'AAAA', mimeType: 'image/png' }, { kind: 'text', text: 'after' },
      ] }]);
    });

    it('passes embedded image resources and image references without dereferencing them', async () => {
      expect(await translated(
        { sessionUpdate: 'agent_message_chunk', content: { type: 'resource', resource: { uri: 'file:///graph.png', mimeType: 'image/png', blob: 'AAAA' } } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'resource_link', uri: 'https://example.com/graph.png', name: 'graph.png', mimeType: 'image/png' } },
      )).toEqual([
        { kind: 'agentImage', messageId: null, data: 'AAAA', mimeType: 'image/png' },
        { kind: 'agentImage', messageId: null, data: '', mimeType: 'image/png', reference: true },
      ]);
    });

    it("passes on the agent's answer, thinking and replayed prompts as text, with their message IDs", async () => {
      expect(await translated(
        { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hi' } },
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hm' } },
        { sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'Fix it' } },
      )).toEqual([
        { kind: 'agentText', messageId: 'm1', text: 'Hi' },
        { kind: 'thoughtText', messageId: null, text: 'Hm' },
        { kind: 'promptText', messageId: 'u1', text: 'Fix it' },
      ]);
    });

    it('drops text meant for the model alone and empty answer text', async () => {
      const forModel: Acp.ContentBlock = { type: 'text', text: 'file contents', annotations: { audience: ['assistant'] } };
      const image: Acp.ContentBlock = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
      const chunks = (['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk'] as const).flatMap((sessionUpdate) => [
        { sessionUpdate, content: forModel },
        { sessionUpdate, content: image },
      ]);

      expect(await translated(
        ...chunks,
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'both', annotations: { audience: ['user', 'assistant'] } } },
      )).toEqual([
        { kind: 'agentImage', messageId: null, data: 'AAAA', mimeType: 'image/png' },
        { kind: 'thoughtImage', messageId: null, data: 'AAAA', mimeType: 'image/png' },
        { kind: 'promptImage', messageId: null, data: 'AAAA', mimeType: 'image/png' },
        { kind: 'agentText', messageId: null, text: 'both' },
      ]);
    });

    it('drops what an agent replays of a file read into the prompt, keeping what the user typed', async () => {
      const forModel = (text: string): Acp.SessionUpdate => (
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text, annotations: { audience: ['assistant'] } } }
      );

      expect(await translated(
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'q1' } },
        forModel('Called the Read tool with the following input: {"filePath":"/work/a.ts"}'),
        forModel('export const a = 1;'),
        { sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: 'file:///work/a.ts', name: 'a.ts' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer to q1' } },
      )).toEqual([
        { kind: 'promptText', messageId: null, text: 'q1' },
        { kind: 'agentText', messageId: null, text: 'answer to q1' },
      ]);
    });

    it('reports a new tool call and its updates alike, with its status, title and content', async () => {
      expect(await translated(
        {
          sessionUpdate: 'tool_call',
          toolCallId: 't1',
          title: 'Run tests',
          status: 'in_progress',
          content: [
            { type: 'content', content: { type: 'text', text: 'ok' } },
            { type: 'diff', path: '/work/a.ts', oldText: 'a', newText: 'b' },
            { type: 'terminal', terminalId: 'term-1' },
            { type: 'content', content: { type: 'text', text: '' } },
          ],
        },
        { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' },
        { sessionUpdate: 'tool_call_update', toolCallId: 't1', title: null, status: 'failed', content: [] },
        { sessionUpdate: 'tool_call_update', toolCallId: 't1', title: '', status: null, content: null },
        { sessionUpdate: 'tool_call', toolCallId: 't2', title: '', status: 'pending' },
      )).toEqual([
        { kind: 'toolCall', toolCallId: 't1', title: 'Run tests', status: 'running', content: [
          { kind: 'text', text: 'ok' },
          { kind: 'diff', diff: { kind: 'wholeFile', path: '/work/a.ts', oldText: 'a', newText: 'b' } },
        ] },
        { kind: 'toolCall', toolCallId: 't1', status: 'completed' },
        { kind: 'toolCall', toolCallId: 't1', status: 'failed', content: [] },
        { kind: 'toolCall', toolCallId: 't1' },
        { kind: 'toolCall', toolCallId: 't2', status: 'pending' },
      ]);
    });

    it("passes on a tool call's kind, and leaves it as it was when an update leaves it out", async () => {
      expect(await translated(
        { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'npm test', kind: 'execute' },
        { sessionUpdate: 'tool_call_update', toolCallId: 't1', kind: 'other' },
        { sessionUpdate: 'tool_call_update', toolCallId: 't1', kind: null },
        { sessionUpdate: 'tool_call_update', toolCallId: 't1' },
      )).toEqual([
        { kind: 'toolCall', toolCallId: 't1', title: 'npm test', toolKind: 'execute' },
        { kind: 'toolCall', toolCallId: 't1', toolKind: 'other' },
        { kind: 'toolCall', toolCallId: 't1' },
        { kind: 'toolCall', toolCallId: 't1' },
      ]);
    });

    it("passes on a tool call's diffs as whole files, in the order reported among its texts, a new file's old text as null", async () => {
      expect(await translated({
        sessionUpdate: 'tool_call_update',
        toolCallId: 't1',
        content: [
          { type: 'diff', path: '/work/new.ts', newText: 'created' },
          { type: 'content', content: { type: 'text', text: 'between' } },
          { type: 'diff', path: '/work/also-new.ts', oldText: null, newText: '' },
          { type: 'diff', path: '/work/emptied.ts', oldText: 'gone', newText: '' },
        ],
      })).toEqual([{ kind: 'toolCall', toolCallId: 't1', content: [
        { kind: 'diff', diff: { kind: 'wholeFile', path: '/work/new.ts', oldText: null, newText: 'created' } },
        { kind: 'text', text: 'between' },
        { kind: 'diff', diff: { kind: 'wholeFile', path: '/work/also-new.ts', oldText: null, newText: '' } },
        { kind: 'diff', diff: { kind: 'wholeFile', path: '/work/emptied.ts', oldText: 'gone', newText: '' } },
      ] }]);
    });

    it('reports the plan as steps', async () => {
      expect(await translated({
        sessionUpdate: 'plan',
        entries: [
          { content: 'Read', priority: 'high', status: 'completed' },
          { content: 'Edit', priority: 'medium', status: 'in_progress' },
          { content: 'Test', priority: 'low', status: 'pending' },
        ],
      })).toEqual([{
        kind: 'plan',
        steps: [{ text: 'Read', status: 'completed' }, { text: 'Edit', status: 'running' }, { text: 'Test', status: 'pending' }],
      }]);
    });

    it('reports slash commands, config options, the mode and session info', async () => {
      expect(await translated(
        { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'init', description: 'Init' }, { name: 'review', description: 'Review', input: { hint: 'what to review' } }] },
        { sessionUpdate: 'config_option_update', configOptions: [modelOption] },
        { sessionUpdate: 'current_mode_update', currentModeId: 'code' },
        { sessionUpdate: 'session_info_update', title: 'Fix the build' },
        { sessionUpdate: 'session_info_update', title: null, updatedAt: '2026-10-20T00:00:00Z' },
        { sessionUpdate: 'session_info_update' },
      )).toEqual([
        { kind: 'commands', commands: [
          { name: 'init', description: 'Init', takesInput: false, hint: null },
          { name: 'review', description: 'Review', takesInput: true, hint: 'what to review' },
        ] },
        { kind: 'configOptions', options: [{
          kind: 'select',
          id: 'model',
          name: 'Model',
          description: null,
          category: 'model',
          current: 'a',
          groups: [{ header: null, values: [{ id: 'a', name: 'Model A', description: null }, { id: 'b', name: 'Model B', description: 'The big one' }] }],
        }] },
        { kind: 'currentMode', modeId: 'code' },
        { kind: 'sessionInfo', title: 'Fix the build' },
        { kind: 'sessionInfo', title: null, updatedAt: '2026-10-20T00:00:00Z' },
        { kind: 'sessionInfo' },
      ]);
    });

    it('passes on reported context usage and cumulative cost without rounding or protocol metadata', async () => {
      expect(await translated({
        sessionUpdate: 'usage_update',
        used: 123456,
        size: 200001,
        cost: { amount: 0.123456789, currency: 'EUR', _meta: { vendor: 'cost metadata' } },
        _meta: { vendor: 'usage metadata' },
      })).toEqual([{ kind: 'usage', used: 123456, size: 200001, cost: { amount: 0.123456789, currency: 'EUR' } }]);
    });

    it('passes on compaction updates and summary chunks while preserving patch-field presence and content', async () => {
      expect(await translated(
        { sessionUpdate: 'compaction_update', compactionId: 'compact-1', status: '_vendor_paused' },
        {
          sessionUpdate: 'compaction_update',
          compactionId: 'compact-1',
          status: 'in_progress',
          summary: [{ type: 'text', text: 'Summary', _meta: { source: 'agent' } }],
          error: 'still working',
        },
        {
          sessionUpdate: 'compaction_summary_chunk',
          compactionId: 'compact-1',
          content: { type: 'resource_link', uri: 'file:///summary', name: 'summary.md', _meta: { source: 'agent' } },
        },
        { sessionUpdate: 'compaction_update', compactionId: 'compact-1', status: 'completed', summary: null, error: null },
        { sessionUpdate: 'compaction_update', compactionId: 'compact-1', status: 'completed', summary: [], error: 'reported error' },
      )).toEqual([
        { kind: 'compactionUpdate', compactionId: 'compact-1', status: '_vendor_paused', summary: { present: false }, error: { present: false } },
        {
          kind: 'compactionUpdate',
          compactionId: 'compact-1',
          status: 'in_progress',
          summary: { present: true, value: [{ type: 'text', text: 'Summary', _meta: { source: 'agent' } }] },
          error: { present: true, value: 'still working' },
        },
        {
          kind: 'compactionSummaryChunk',
          compactionId: 'compact-1',
          content: { type: 'resource_link', uri: 'file:///summary', name: 'summary.md', _meta: { source: 'agent' } },
        },
        {
          kind: 'compactionUpdate',
          compactionId: 'compact-1',
          status: 'completed',
          summary: { present: true, value: null },
          error: { present: true, value: null },
        },
        {
          kind: 'compactionUpdate',
          compactionId: 'compact-1',
          status: 'completed',
          summary: { present: true, value: [] },
          error: { present: true, value: 'reported error' },
        },
      ]);
    });

    it('reports no cost for both absent and null cost', async () => {
      expect(await translated(
        { sessionUpdate: 'usage_update', used: 1000, size: 200000 },
        { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: null },
      )).toEqual([
        { kind: 'usage', used: 1000, size: 200000, cost: null },
        { kind: 'usage', used: 1000, size: 200000, cost: null },
      ]);
    });

    it('preserves zero context and cost values', async () => {
      expect(await translated({ sessionUpdate: 'usage_update', used: 0, size: 0, cost: { amount: 0, currency: 'JPY' } }))
        .toEqual([{ kind: 'usage', used: 0, size: 0, cost: { amount: 0, currency: 'JPY' } }]);
    });

    it('passes on successive snapshots unchanged when context shrinks, the limit changes and cost is no longer reported', async () => {
      expect(await translated(
        { sessionUpdate: 'usage_update', used: 90000, size: 200000, cost: { amount: 1.25, currency: 'USD' } },
        { sessionUpdate: 'usage_update', used: 15000, size: 100000, cost: { amount: 1.5, currency: 'USD' } },
        { sessionUpdate: 'usage_update', used: 16000, size: 100000 },
      )).toEqual([
        { kind: 'usage', used: 90000, size: 200000, cost: { amount: 1.25, currency: 'USD' } },
        { kind: 'usage', used: 15000, size: 100000, cost: { amount: 1.5, currency: 'USD' } },
        { kind: 'usage', used: 16000, size: 100000, cost: null },
      ]);
    });

    it('announces children with their title, cancellability and state, without a description', async () => {
      expect(await translated(
        { sessionUpdate: 'subagent_update', sessionId: 'a17a6174ca801df56', title: 'Sleep then count ACP files', description: 'general-purpose',
          capabilities: { cancel: {} }, state: { state: 'running' } },
        { sessionUpdate: 'subagent_update', sessionId: 'a17a6174ca801df56', state: { state: 'idle', stopReason: 'end_turn' } },
        { sessionUpdate: 'subagent_update', sessionId: 'a17a6174ca801df56', state: { state: 'idle' } },
        { sessionUpdate: 'subagent_update', sessionId: 'a17a6174ca801df56', state: { state: 'requires_action' } },
        { sessionUpdate: 'subagent_update', sessionId: 'a17a6174ca801df56', state: { state: 'unknown' } },
        { sessionUpdate: 'subagent_update', sessionId: 'a17a6174ca801df56', title: null, capabilities: null, state: null },
        { sessionUpdate: 'subagent_update', sessionId: 'a17a6174ca801df56', capabilities: {} },
      )).toEqual([
        { kind: 'childSession', childId: 'a17a6174ca801df56', title: 'Sleep then count ACP files', cancellable: true, activity: { state: 'running' } },
        { kind: 'childSession', childId: 'a17a6174ca801df56', activity: { state: 'idle', stopReason: 'end_turn' } },
        { kind: 'childSession', childId: 'a17a6174ca801df56', activity: { state: 'idle', stopReason: null } },
        { kind: 'childSession', childId: 'a17a6174ca801df56', activity: { state: 'requiresAction' } },
        { kind: 'childSession', childId: 'a17a6174ca801df56', activity: { state: 'unknown' } },
        { kind: 'childSession', childId: 'a17a6174ca801df56', title: null, cancellable: false, activity: null },
        { kind: 'childSession', childId: 'a17a6174ca801df56', cancellable: false },
      ]);
    });

    it('passes on messages between sessions with their participants and user-visible text', async () => {
      expect(await translated(
        { sessionUpdate: 'session_message', messageId: 'toolu_1', senderSessionId: SESSION_ID, recipientSessionId: 'a6cc4ddede6bf9666',
          content: [{ type: 'text', text: 'Read the file Traffic.ts.' }], recipientMessageId: 'toolu_1' },
        { sessionUpdate: 'session_message', messageId: 'toolu_1:reply', senderSessionId: 'a6cc4ddede6bf9666', recipientSessionId: SESSION_ID,
          content: [{ type: 'text', text: 'Hidden. ', annotations: { audience: ['assistant'] } }, { type: 'text', text: 'Summary.' }] },
        { sessionUpdate: 'session_message', messageId: 'toolu_1', senderSessionId: null, recipientSessionId: null, content: null },
        { sessionUpdate: 'session_message', messageId: 'toolu_1' },
        { sessionUpdate: 'session_message_chunk', messageId: 'toolu_2', content: { type: 'text', text: 'Check' } },
        { sessionUpdate: 'session_message_chunk', messageId: 'toolu_2', content: { type: 'text', text: 'Private.', annotations: { audience: ['assistant'] } } },
      )).toEqual([
        { kind: 'sessionMessage', messageId: 'toolu_1', senderId: SESSION_ID, recipientId: 'a6cc4ddede6bf9666', text: 'Read the file Traffic.ts.' },
        { kind: 'sessionMessage', messageId: 'toolu_1:reply', senderId: 'a6cc4ddede6bf9666', recipientId: SESSION_ID, text: 'Summary.' },
        { kind: 'sessionMessage', messageId: 'toolu_1', senderId: null, recipientId: null, text: '' },
        { kind: 'sessionMessage', messageId: 'toolu_1' },
        { kind: 'sessionMessageChunk', messageId: 'toolu_2', text: 'Check' },
      ]);
    });
  });

  describe('config options', () => {
    it('keeps the groups of grouped values, headed by their names', async () => {
      const [option] = await configOptionsOf({
        id: 'model',
        name: 'Model',
        type: 'select',
        currentValue: 'b',
        options: [
          { group: 'fast', name: 'Fast models', options: [{ value: 'a', name: 'A' }] },
          { group: 'slow', name: '', options: [{ value: 'b', name: 'B' }] },
        ],
      }) ?? [];

      expect(option?.kind === 'select' ? option.groups : undefined).toEqual([
        { header: 'Fast models', values: [{ id: 'a', name: 'A', description: null }] },
        { header: 'slow', values: [{ id: 'b', name: 'B', description: null }] },
      ]);
    });

    it('sets a select option by its value alone, and a boolean one with its type', async () => {
      const received: Acp.SetSessionConfigOptionRequest[] = [];
      const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.setConfigOption, ({ params }) => {
        received.push(params);
        return { configOptions: [] };
      }));

      await driver.setConfigOption(SESSION_ID, 'model', 'b');
      await driver.setConfigOption(SESSION_ID, 'fast', true);

      expect(received).toEqual([
        { sessionId: SESSION_ID, configId: 'model', value: 'b' },
        { sessionId: SESSION_ID, configId: 'fast', type: 'boolean', value: true },
      ]);
    });

    it('keeps booleans, which still replace modes', async () => {
      expect(await configOptionsOf({ id: 'fast', name: 'Fast', description: 'Answers sooner', type: 'boolean', currentValue: true })).toEqual([
        { kind: 'boolean', id: 'fast', name: 'Fast', description: 'Answers sooner', category: 'other', current: true },
      ]);
    });

    it.each([
      ['mode', 'mode'],
      ['model', 'model'],
      ['thought_level', 'thought_level'],
      ['model_config', 'model_config'],
      ['speed', 'speed'],
      ['_vendor_budget', 'other'],
      [null, 'other'],
    ] as const)('gives a config option of category %s the category %s', async (category, expected) => {
      const [option] = await configOptionsOf({ ...modelOption, category }) ?? [];
      expect(option?.category).toBe(expected);
    });
  });

  describe('sessions', () => {
    it('reports the modes of a new session, no config options when it has none, and no commands, which only its updates report', async () => {
      const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.new, () => ({
        sessionId: SESSION_ID,
        modes: { availableModes: [{ id: 'ask', name: 'Ask', description: 'Asks first' }, { id: 'code', name: 'Code' }], currentModeId: 'ask' },
      })));

      expect(await driver.newSession(work)).toEqual({
        sessionId: SESSION_ID,
        modes: { current: 'ask', available: [{ id: 'ask', name: 'Ask', description: 'Asks first' }, { id: 'code', name: 'Code', description: null }] },
        configOptions: null,
        commands: null,
      });
    });

    it('lists sessions with their titles and times, null where the agent gives none', async () => {
      const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.list, () => ({
        sessions: [{ sessionId: LISTED_SESSION_ID, cwd: '/work', title: 'Fix the build', updatedAt: '2026-10-20T00:00:00Z' }, { sessionId: OTHER_LISTED_SESSION_ID, cwd: '/work' }],
        nextCursor: 'page2',
      })));

      expect(await driver.listSessions({ cwd: '/work' })).toEqual({
        sessions: [
          { sessionId: LISTED_SESSION_ID, cwd: '/work', title: 'Fix the build', updatedAt: '2026-10-20T00:00:00Z' },
          { sessionId: OTHER_LISTED_SESSION_ID, cwd: '/work', title: null, updatedAt: null },
        ],
        nextCursor: 'page2',
      });
    });

    describe('additional directories', () => {
      const roots = { cwd: '/work', additionalDirectories: ['/more', '/other'] };

      /** The `session/new`, `session/load` and `session/resume` requests a driver for this agent makes with `given`. */
      async function setupRequests(capabilities: Acp.SessionCapabilities, given: SessionRoots = roots): Promise<unknown[]> {
        const received: unknown[] = [];
        const { driver } = await connectedDriver(() => fakeAgent({ agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, ...capabilities } } })
          .onRequest(methods.agent.session.new, ({ params }) => { received.push(params); return { sessionId: SESSION_ID }; })
          .onRequest(methods.agent.session.load, ({ params }) => { received.push(params); return {}; })
          .onRequest(methods.agent.session.resume, ({ params }) => { received.push(params); return {}; }));
        await driver.newSession(given);
        await driver.loadSession(SESSION_ID, given);
        await driver.resumeSession(SESSION_ID, given);
        return received;
      }

      it('gives a session its other directories on creation, load and resume when the agent supports them', async () => {
        expect(await setupRequests({ additionalDirectories: {} })).toEqual([
          { cwd: '/work', additionalDirectories: ['/more', '/other'], mcpServers: [] },
          { sessionId: SESSION_ID, cwd: '/work', additionalDirectories: ['/more', '/other'], mcpServers: [] },
          { sessionId: SESSION_ID, cwd: '/work', additionalDirectories: ['/more', '/other'], mcpServers: [] },
        ]);
      });

      it('sends only the cwd to an agent that does not support them, and when there are none', async () => {
        const onlyCwd = [
          { cwd: '/work', mcpServers: [] },
          { sessionId: SESSION_ID, cwd: '/work', mcpServers: [] },
          { sessionId: SESSION_ID, cwd: '/work', mcpServers: [] },
        ];

        expect(await setupRequests({})).toEqual(onlyCwd);
        expect(await setupRequests({ additionalDirectories: {} }, work)).toEqual(onlyCwd);
      });
    });
  });

  describe('permission requests', () => {
    it("asks with the tool call's title and the options offered, saying nothing of what it is about or why, and answers with the choice", async () => {
      const requestPermission = vi.fn<ClientHandlers['permissions']['requestPermission']>(async () => ({ kind: 'selected', optionId: 'allow' }));
      const answers: Acp.RequestPermissionResponse[] = [];
      const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.prompt, async ({ client }) => {
        for (const title of ['Edit a.ts', undefined]) {
          answers.push(await client.request(methods.client.session.requestPermission, {
            sessionId: SESSION_ID,
            toolCall: { toolCallId: 'c1', ...(title ? { title } : {}) },
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_always' }],
          }));
        }
        return { stopReason: 'end_turn' };
      }), { permissions: { requestPermission, cancelSession: vi.fn() } });

      await driver.prompt(SESSION_ID, [{ kind: 'text', text: 'go' }]);

      const options = [{ id: 'allow', name: 'Allow', kind: 'allow_once' }, { id: 'reject', name: 'Reject', kind: 'reject_always' }];
      expect(requestPermission.mock.calls).toEqual([
        [{ sessionId: SESSION_ID, title: 'Edit a.ts', description: null, subject: null, options }, expect.any(AbortSignal)],
        [{ sessionId: SESSION_ID, title: null, description: null, subject: null, options }, expect.any(AbortSignal)],
      ]);
      expect(answers).toEqual([
        { outcome: { outcome: 'selected', optionId: 'allow' } },
        { outcome: { outcome: 'selected', optionId: 'allow' } },
      ]);
    });

    it('returns the SDK request-cancelled error when permission UI is dismissed without reject-once', async () => {
      const requestPermission = vi.fn<ClientHandlers['permissions']['requestPermission']>(async () => ({ kind: 'requestCancelled' }));
      const answers: unknown[] = [];
      const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.prompt, async ({ client }) => {
        answers.push(await client.request(methods.client.session.requestPermission, {
          sessionId: SESSION_ID,
          toolCall: { toolCallId: 'c1' },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        }).catch((error: unknown) => error));
        return { stopReason: 'end_turn' };
      }), { permissions: { requestPermission, cancelSession: vi.fn() } });

      await driver.prompt(SESSION_ID, [{ kind: 'text', text: 'go' }]);

      expect(answers).toEqual([expect.objectContaining({ code: -32800 })]);
    });

    it('delivers Stop to the agent before the cancelled permission response', async () => {
      const events: string[] = [];
      let permissionStarted!: () => void;
      const started = new Promise<void>((resolve) => { permissionStarted = resolve; });
      const chooser: PermissionChooser = {
        autoApprove: () => 'ask',
        choose: (_prompt, _options, signal) => new Promise((resolve) => {
          permissionStarted();
          signal.addEventListener('abort', () => resolve(undefined), { once: true });
        }),
      };
      const permissions = new PermissionRequests(chooser);
      const handlers: ClientHandlers = {
        permissions: {
          requestPermission: (permission, signal) => permissions.requestPermission(permission, signal),
          cancelSession: (sessionId) => permissions.cancelSession(sessionId),
        },
      };
      const { driver } = await connectedDriver(() => fakeAgent()
        .onRequest(methods.agent.session.prompt, async ({ client }) => {
          const response = await client.request(methods.client.session.requestPermission, {
            sessionId: SESSION_ID,
            toolCall: { toolCallId: 'c1' },
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
          });
          events.push(`permission:${response.outcome.outcome}`);
          return { stopReason: 'cancelled' };
        })
        .onNotification(methods.agent.session.cancel, () => { events.push('session-cancel'); }), handlers);
      const turn = driver.prompt(SESSION_ID, [{ kind: 'text', text: 'go' }]);

      await started;
      await driver.cancel(SESSION_ID);
      await expect(turn).resolves.toEqual({ stopReason: 'cancelled' });

      expect(events).toEqual(['session-cancel', 'permission:cancelled']);
    });

    it("keeps a child's pending permission requests when Stop cancels only the child's work", async () => {
      const cancelSession = vi.fn();
      let notified!: (sessionId: string) => void;
      const cancelled = new Promise<string>((resolve) => { notified = resolve; });
      const { driver } = await connectedDriver(() => fakeAgent()
        .onNotification(methods.agent.session.cancel, ({ params }) => notified(params.sessionId)),
      { permissions: { requestPermission: vi.fn(), cancelSession } });

      await driver.cancel('child', 'child');

      expect(await cancelled).toBe('child');
      expect(cancelSession).not.toHaveBeenCalled();
    });

    it('passes request withdrawal to the permission handler and returns its cancelled-request error', async () => {
      let permissionStarted!: () => void;
      const started = new Promise<void>((resolve) => { permissionStarted = resolve; });
      const permissions = new PermissionRequests({
        autoApprove: () => 'ask',
        choose: (_prompt, _options, signal) => new Promise((resolve) => {
          permissionStarted();
          signal.addEventListener('abort', () => resolve(undefined), { once: true });
        }),
      });
      const cancellation = new AbortController();
      const answers: unknown[] = [];
      const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.prompt, async ({ client }) => {
        const response = client.request(methods.client.session.requestPermission, {
          sessionId: SESSION_ID, toolCall: { toolCallId: 'c1' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        }, { cancellationSignal: cancellation.signal }).catch((error: unknown) => error);
        await started;
        cancellation.abort();
        answers.push(await response);
        return { stopReason: 'end_turn' };
      }), { permissions });

      await driver.prompt(SESSION_ID, [{ kind: 'text', text: 'go' }]);

      expect(answers).toEqual([expect.objectContaining({ code: -32800 })]);
    });
  });

  describe('errors', () => {
    /** An agent refusing every load and resume with what `refusal` makes of the session asked for. */
    const refusing = (refusal: (sessionId: string) => RequestError): AgentScript => () => fakeAgent()
      .onRequest(methods.agent.session.load, ({ params }) => {
        throw refusal(params.sessionId);
      })
      .onRequest(methods.agent.session.resume, ({ params }) => {
        throw refusal(params.sessionId);
      });

    it("reports the agent's refusal until the user authenticates as AuthRequired, with the agent's message", async () => {
      const { driver } = await connectedDriver(() => fakeAgent().onRequest(methods.agent.session.new, () => {
        throw RequestError.authRequired();
      }));

      const error = await driver.newSession(work).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AuthRequired);
      expect(error).toHaveProperty('message', expect.stringContaining('Authentication required'));
    });

    it("reports a load or resume of a session the agent does not know, as ACP reports it, as UnknownSession with the agent's message", async () => {
      const { driver } = await connectedDriver(refusing((sessionId) => new RequestError(-32002, 'Resource not found', { sessionId })));

      const loaded = await driver.loadSession('gone', work).catch((e: unknown) => e);
      const resumed = await driver.resumeSession('gone', work).catch((e: unknown) => e);

      expect(loaded).toBeInstanceOf(UnknownSession);
      expect(loaded).toHaveProperty('message', expect.stringContaining('Resource not found'));
      expect(resumed).toBeInstanceOf(UnknownSession);
    });

    it.each<[string, (sessionId: string) => RequestError]>([
      ['a missing resource naming another session', () => new RequestError(-32002, 'Resource not found', { sessionId: 'other' })],
      ['a missing resource naming no session', () => RequestError.resourceNotFound('file:///work/missing')],
      ['a missing resource without data', () => new RequestError(-32002, 'Resource not found')],
      ['invalid params whose message says the session was not found', (sessionId) => RequestError.invalidParams(undefined, `Session not found: ${sessionId}`)],
      ['the session being in use by another client', () => RequestError.invalidRequest(undefined, 'This session is in use by another client')],
      ['an internal error', () => RequestError.internalError(undefined, 'disk full')],
    ])('reports a refusal with %s as it is, not as UnknownSession', async (_, refusal) => {
      const { driver } = await connectedDriver(refusing(refusal));

      const loaded = await driver.loadSession('gone', work).catch((e: unknown) => e);
      const resumed = await driver.resumeSession('gone', work).catch((e: unknown) => e);

      expect(loaded).toBeInstanceOf(RequestError);
      expect(loaded).toHaveProperty('message', refusal('gone').message);
      expect(resumed).toBeInstanceOf(RequestError);
    });
  });
});
