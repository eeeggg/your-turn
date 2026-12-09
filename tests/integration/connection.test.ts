import * as assert from 'assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { suite, suiteSetup, suiteTeardown, test } from 'mocha';
import { tmpdir } from 'node:os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { AcpDriver } from '@/core/acp/AcpDriver';
import { ConnectionManager } from '@/core/acp/ConnectionManager';
import { AgentManager, type AgentProcess } from '@/core/AgentManager';
import { SessionUpdateHandler } from '@/core/sessions/UpdateHandler';
import { clearTraffic, getTrafficJsonl, setTrafficCaptureEnabled, type TrafficDirection } from '@/core/Traffic';
import { setLogSink } from '@/core/Log';
import { PermissionRequests } from '@/core/PermissionRequests';
import { permissionQuickPick } from '@/adapters/PermissionQuickPick';

/** The value at `path` in a JSON value, or undefined. */
function at(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>(
    (v, key) => (typeof v === 'object' && v !== null && key in v ? (v as Record<string, unknown>)[key] : undefined),
    value,
  );
}

const CLIENT_VERSION = '0.0.0-test';

for (const version of [1, 2]) {
  suite(`ConnectionManager Test Suite, ACP v${version}`, () => {
    let originalAutoApprove: string | undefined;
    let agent: AgentProcess | undefined;
    let manager: ConnectionManager;
    let driver: AcpDriver;
    let updates: SessionUpdateHandler | undefined;
    let exited: Promise<void> | undefined;
    const exits: (number | null)[] = [];
    const texts: string[] = [];
    const textSessionIds: string[] = [];
    const textWaiters: { text: string; resolve: () => void }[] = [];
    const exitWaiters: (() => void)[] = [];
    const logs: string[] = [];
    const infos: { message: string; context?: Readonly<Record<string, unknown>> }[] = [];
    const trafficRecords = () => getTrafficJsonl().trimEnd().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { timestamp: string; direction: TrafficDirection; message: unknown });

    suiteSetup(async () => {
      clearTraffic();
      setTrafficCaptureEnabled(true);
      const config = vscode.workspace.getConfiguration('your-turn');
      originalAutoApprove = config.get<string>('autoApprovePermissions');
      await config.update('autoApprovePermissions', 'allowAll', vscode.ConfigurationTarget.Global);

      setLogSink({
        trace: (message) => logs.push(message),
        debug() {},
        info: (message, context) => infos.push({ message, ...(context === undefined ? {} : { context }) }),
        warn() {},
        error() {},
      });

      updates = new SessionUpdateHandler();
      updates.addListener(({ input: { origin: { identity: { sessionId } }, update } }) => {
        if (update.kind === 'agentText') {
          texts.push(update.text);
          textSessionIds.push(sessionId);
          for (const waiter of textWaiters.splice(0)) {
            if (texts.includes(waiter.text)) {
              waiter.resolve();
            } else {
              textWaiters.push(waiter);
            }
          }
        }
      });
      manager = new ConnectionManager(CLIENT_VERSION, () => ({ permissions: new PermissionRequests(permissionQuickPick) }));

      // Inside the test host, process.execPath is the Electron binary.
      let finishExit: () => void = () => {};
      exited = new Promise<void>((resolve) => { finishExit = resolve; });
      agent = new AgentManager().launch('fake-agent', {
        command: process.execPath,
        args: [path.join(__dirname, 'fixtures', `fakeAgent-v${version}.js`)],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }, __dirname, {
        error: () => {},
        exit: (code) => {
          exits.push(code);
          finishExit();
          for (const resolve of exitWaiters.splice(0)) { resolve(); }
        },
      });
      const sourceId = agent.id;
      driver = await manager.connect('fake-agent', agent, sourceId, {
        handleUpdate: (sessionId, update, schema) => updates?.handleUpdate({ input: {
          origin: { identity: { configuredName: 'fake-agent', sessionId }, sourceId }, update, schema,
        }, registration: undefined }),
      });
    });

    const nextText = (text: string) => texts.includes(text)
      ? Promise.resolve()
      : new Promise<void>((resolve) => textWaiters.push({ text, resolve }));
    const nextExit = () => new Promise<void>((resolve) => exitWaiters.push(resolve));

    suiteTeardown(async () => {
      try {
        if (agent) { agent.kill(); await exited; }
      } finally {
        updates?.dispose();
        setLogSink(undefined);
        clearTraffic();
        setTrafficCaptureEnabled(false);
        const config = vscode.workspace.getConfiguration('your-turn');
        await config.update('autoApprovePermissions', originalAutoApprove, vscode.ConfigurationTarget.Global);
      }
    });

    test('Initializes the connection', () => {
      assert.strictEqual(driver.agent.displayName, 'FakeAgent');
    });

    test(`Negotiates ACP v${version}`, () => {
      assert.ok(infos.some(({ message, context }) => {
        const fields = context ?? {};
        return message === 'Negotiated ACP protocol' && fields['version'] === version && fields['agentName'] === 'fake-agent';
      }), `infos: ${JSON.stringify(infos)}`);
    });

    test(version === 1
      ? 'Asks for v2, then initializes v1 with the client version and capabilities'
      : 'Sends one v2 initialize with the client version', () => {
      const initializes = trafficRecords().filter(t => t.direction === 'send' && at(t.message, 'method') === 'initialize');
      assert.deepStrictEqual(initializes.map(t => at(t.message, 'params')), [
        {
          protocolVersion: 2,
          info: { name: 'vscode-your-turn', version: CLIENT_VERSION },
          capabilities: { elicitation: { form: {}, url: {} } },
        },
        ...(version === 1 ? [{
          protocolVersion: 1,
          clientInfo: { name: 'vscode-your-turn', version: CLIENT_VERSION },
          clientCapabilities: { elicitation: { form: {}, url: {} }, session: { compaction: {}, configOptions: { boolean: {} } }, subagents: {} },
        }] : []),
      ]);
    });

    test('Creates a session and sets a config option', async () => {
      const created = await driver.newSession({ cwd: __dirname, additionalDirectories: [] });
      assert.match(created.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.strictEqual(created.configOptions?.[0]?.category, 'model');

      const updated = await driver.setConfigOption(created.sessionId, 'model', 'model-b');
      assert.strictEqual(updated?.[0]?.current, 'model-b');
    });

    test('Creates distinct sessions on the same connection', async () => {
      const first = await driver.newSession({ cwd: __dirname, additionalDirectories: [] });
      const second = await driver.newSession({ cwd: __dirname, additionalDirectories: [] });
      assert.notStrictEqual(second.sessionId, first.sessionId);
      const updated = await driver.setConfigOption(second.sessionId, 'model', 'model-b');
      assert.strictEqual(updated?.[0]?.current, 'model-b');
    });

    test('Routes session updates and answers permission requests during a prompt', async () => {
      const created = await driver.newSession({ cwd: __dirname, additionalDirectories: [] });
      await driver.prompt(created.sessionId, [{ kind: 'text', text: 'hi' }]);
      assert.ok(texts.includes('hello'), `updates: ${JSON.stringify(texts)}`);
      assert.ok(texts.includes('perm:allow'), `updates: ${JSON.stringify(texts)}`);
      assert.deepStrictEqual(textSessionIds, [created.sessionId, created.sessionId]);
    });

    if (version === 1) {
      test('Routes a sibling turn over stdio while the first prompt response is held', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'acp-sibling-'));
        const trigger = path.join(directory, 'background-review.trigger');
        let held: ReturnType<AcpDriver['prompt']> | undefined;
        try {
          await writeFile(path.join(directory, 'm.ts'), 'l1\nl2\n');
          const first = await driver.newSession({ cwd: __dirname, additionalDirectories: [] });
          const second = await driver.newSession({ cwd: __dirname, additionalDirectories: [] });
          const recordsBefore = trafficRecords().length;
          const armed = nextText('Background review armed.');
          held = driver.prompt(first.sessionId, [{ kind: 'text', text: `review-after-trigger ${directory}` }]);
          const early = await Promise.race([armed.then(() => 'armed'), held.then(() => 'settled')]);
          assert.strictEqual(early, 'armed');
          assert.strictEqual(textSessionIds.at(-1), first.sessionId);

          const sibling = await driver.prompt(second.sessionId, [{ kind: 'text', text: 'hi' }]);
          assert.strictEqual(sibling.stopReason, 'end_turn');
          assert.deepStrictEqual(textSessionIds.slice(-2), [second.sessionId, second.sessionId]);
          const requests = trafficRecords().slice(recordsBefore).filter(({ direction, message }) => direction === 'send' && at(message, 'method') === 'session/prompt');
          assert.deepStrictEqual(requests.map(({ message }) => at(message, 'params', 'sessionId')), [first.sessionId, second.sessionId]);
          const firstRequestId = at(requests[0]?.message, 'id');
          assert.notStrictEqual(firstRequestId, undefined);
          assert.ok(!trafficRecords().slice(recordsBefore).some(({ direction, message }) => direction === 'recv' && at(message, 'id') === firstRequestId && at(message, 'method') === undefined));

          await writeFile(trigger, 'complete');
          assert.strictEqual((await held).stopReason, 'end_turn');
          held = undefined;
        } finally {
          try {
            if (held) {
              await writeFile(trigger, 'complete');
              await Promise.allSettled([held]);
            }
          } finally { await rm(directory, { recursive: true, force: true }); }
        }
      });
    }

    test('Sends cancel as a notification', async () => {
      const created = await driver.newSession({ cwd: __dirname, additionalDirectories: [] });
      const acknowledged = nextText('cancel-ack');
      await driver.cancel(created.sessionId);
      await acknowledged;
      assert.strictEqual(textSessionIds.at(-1), created.sessionId);
    });

    test('Traffic tap records both directions', () => {
      const records = trafficRecords();
      const sentMethods = records.filter(t => t.direction === 'send').map(t => at(t.message, 'method'));
      const receivedMethods = records.filter(t => t.direction === 'recv').map(t => at(t.message, 'method'));
      assert.ok(sentMethods.includes('initialize'), `sent: ${JSON.stringify(sentMethods)}`);
      assert.ok(receivedMethods.includes('session/update'), `received: ${JSON.stringify(receivedMethods)}`);
      assert.ok(records.every(({ timestamp, direction, message }) =>
        Number.isFinite(Date.parse(timestamp)) && ['send', 'recv'].includes(direction) && typeof message === 'object' && message !== null),
      `records: ${JSON.stringify(records)}`);
    });

    test('Reports the agent exiting after it is killed', async () => {
      assert.ok(agent);
      const exited = nextExit();
      agent.kill();
      await exited;
      assert.strictEqual(exits.length, 1);
    });
  });
}
