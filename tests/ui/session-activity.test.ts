import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  activeChildSessions,
  yourTurnContainerControl,
  chooseAgentAction,
  chatBackgroundWork,
  chatStop,
  chatTranscript,
  chatTranscriptScroll,
  chatUserMessages,
  chatViewTitle,
  childTranscript,
  composerResizeHandle,
  jumpToEnd,
  promptInput,
  queuedPrompts,
  sessionTabs,
  toolOutput
} from '@tests/ui/workbench';
import { expect, test } from '@tests/ui/window';

test.use({ agentVersion: 'v2' });

test('follows four background suites and their successive root replies without a new prompt', async ({ window, workspace }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await prompt.fill(`background-suites ${workspace}`);
  await prompt.press('Enter');
  const scroll = chatTranscriptScroll(window);
  const transcript = chatTranscript(window);
  const bottom = async () => scroll.evaluate((pane) => ({ following: pane.dataset['following'],
    distance: Math.round(pane.scrollHeight - pane.clientHeight - pane.scrollTop) }));
  await expect(transcript.getByText('Ready to launch suites.', { exact: true })).toBeInViewport();
  await expect.poll(() => bottom().then(({ distance }) => distance)).toBeLessThanOrEqual(2);
  await expect(scroll).toHaveAttribute('data-following', 'true');
  await writeFile(join(workspace, 'suites-start.trigger'), 'start');
  const lastCall = transcript.getByText('Desktop suite', { exact: true });
  await expect(lastCall).toBeInViewport();
  await scroll.evaluate((pane) => { pane.scrollTop -= 400; });
  await expect(scroll).toHaveAttribute('data-following', 'false');
  await jumpToEnd(window).click();
  await expect.poll(async () => (await bottom()).distance).toBeLessThanOrEqual(1);
  await writeFile(join(workspace, 'suites-detach.trigger'), 'detach');
  const background = chatBackgroundWork(window);
  await expect(background).toContainText('4 terminals');
  await expect(transcript.getByRole('button', { name: '4 tool calls' })).toHaveAttribute('aria-expanded', 'true');
  await expect.soft.poll(async () => (await bottom()).distance, { message: 'Bottom before the launch reply' }).toBeLessThanOrEqual(2);
  await writeFile(join(workspace, 'suites-reply.trigger'), 'reply');
  await expect(transcript.getByText('All four test suites are running in the background now.', { exact: true })).toBeInViewport();
  await expect(chatStop(window)).toBeDisabled();
  await expect.poll(async () => (await bottom()).distance, { message: 'Bottom after starting the four suites' }).toBeLessThanOrEqual(2);
  await expect(scroll).toHaveAttribute('data-following', 'true');

  for (const [index, suite] of ['Unit suite', 'Webview suite', 'Integration suite', 'Desktop suite'].entries()) {
    await writeFile(join(workspace, `suite-${index}.trigger`), 'finish');
    const reply = transcript.getByText(`${suite} passed.`, { exact: true });
    await expect(reply).toBeVisible();
    await expect(chatStop(window)).toBeDisabled();
    if (index === 3) {
      await expect(background).toHaveCount(0);
      await expect(transcript.getByRole('button', { name: '4 tool calls' })).toHaveAttribute('aria-expanded', 'false');
    }
    await expect(scroll).toHaveAttribute('data-following', 'true');
    await expect.poll(async () => (await bottom()).distance, { message: `Bottom after ${suite} replied` }).toBeLessThanOrEqual(2);
    await expect(reply).toBeInViewport();
  }
});

test('keeps the root Reading position as background work appears and ends', async ({ window, workspace }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await prompt.fill(`background-suites ${workspace}`);
  await prompt.press('Enter');
  const scroll = chatTranscriptScroll(window);
  const transcript = chatTranscript(window);
  const background = chatBackgroundWork(window);
  await expect(transcript.getByText('Ready to launch suites.', { exact: true })).toBeInViewport();
  await writeFile(join(workspace, 'suites-start.trigger'), 'start');
  await expect(transcript.getByText('Desktop suite', { exact: true })).toBeInViewport();

  await scroll.hover();
  await window.mouse.wheel(0, -600);
  await expect(scroll).toHaveAttribute('data-following', 'false');
  // The text in view must stay where it is on screen; scrollTop changes as the panel above moves the pane's top edge.
  const readText = await scroll.evaluate((pane) => {
    const leaves = [...pane.querySelectorAll('#messages *')].filter((element) => element.childElementCount === 0 && element.textContent.trim());
    const view = pane.getBoundingClientRect();
    const unique = leaves.find((element) => {
      const { top } = element.getBoundingClientRect();
      return top >= view.top && top < view.bottom && leaves.filter((other) => other.textContent === element.textContent).length === 1;
    });
    if (!unique) { throw new Error('No unique text in view'); }
    return unique.textContent;
  });
  const reference = transcript.getByText(readText, { exact: true });
  await expect(reference).toHaveCount(1);
  const onScreen = async () => (await reference.boundingBox())?.y;
  const readingPosition = await onScreen();
  expect(readingPosition).toBeDefined();
  await writeFile(join(workspace, 'suites-detach.trigger'), 'detach');
  await expect(background).toContainText('4 terminals');
  await writeFile(join(workspace, 'suites-reply.trigger'), 'reply');
  await expect(transcript.getByText('All four test suites are running in the background now.', { exact: true })).toBeVisible();
  expect(await onScreen()).toBe(readingPosition);

  for (const [index, suite] of ['Unit suite', 'Webview suite', 'Integration suite', 'Desktop suite'].entries()) {
    await writeFile(join(workspace, `suite-${index}.trigger`), 'finish');
    await expect(transcript.getByText(`${suite} passed.`, { exact: true })).toBeVisible();
  }
  await expect(background).toHaveCount(0);
  await expect(transcript.getByRole('button', { name: '4 tool calls' })).toHaveAttribute('aria-expanded', 'false');
  await expect(scroll).toHaveAttribute('data-following', 'false');
  expect(await onScreen()).toBe(readingPosition);
});

test('keeps Following at the bottom while the user drags the composer taller and back', async ({ window, workspace }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await prompt.fill(`background-suites ${workspace}`);
  await prompt.press('Enter');
  const scroll = chatTranscriptScroll(window);
  const transcript = chatTranscript(window);
  await expect(transcript.getByText('Ready to launch suites.', { exact: true })).toBeInViewport();
  await writeFile(join(workspace, 'suites-start.trigger'), 'start');
  const lastCall = transcript.getByText('Desktop suite', { exact: true });
  await expect(lastCall).toBeInViewport();
  const distance = () => scroll.evaluate((pane) => Math.round(pane.scrollHeight - pane.clientHeight - pane.scrollTop));
  await expect.poll(distance).toBeLessThanOrEqual(1);
  await expect(scroll).toHaveAttribute('data-following', 'true');
  // Record every value data-following takes during the drag, so a brief switch to Reading cannot go unseen.
  await scroll.evaluate((pane) => {
    const seen: (string | undefined)[] = [];
    new MutationObserver(() => seen.push(pane.dataset['following'])).observe(pane, { attributeFilter: ['data-following'] });
    Object.assign(pane, { followingSeen: seen });
  });

  const handle = composerResizeHandle(window);
  const box = await handle.boundingBox();
  if (!box) { throw new Error('The composer resize handle has no rendered bounds'); }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await window.mouse.move(x, y);
  await window.mouse.down();
  await window.mouse.move(x, y - 200, { steps: 10 });
  await window.mouse.move(x, y, { steps: 10 });
  await window.mouse.up();

  await expect.poll(distance).toBeLessThanOrEqual(1);
  await expect(scroll).toHaveAttribute('data-following', 'true');
  expect(await scroll.evaluate((pane) => (pane as HTMLElement & { followingSeen: unknown[] }).followingSeen)).toEqual([]);
  await expect(lastCall).toBeInViewport();
});

test('a text selection made while Following starts Reading and keeps the selected text still as content arrives', async ({ window, workspace }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await prompt.fill(`background-suites ${workspace}`);
  await prompt.press('Enter');
  const scroll = chatTranscriptScroll(window);
  const transcript = chatTranscript(window);
  const ready = transcript.getByText('Ready to launch suites.', { exact: true });
  await expect(ready).toBeInViewport();
  await expect(scroll).toHaveAttribute('data-following', 'true');
  await expect.poll(() => scroll.evaluate((pane) => Math.round(pane.scrollHeight - pane.clientHeight - pane.scrollTop))).toBeLessThanOrEqual(1);

  // A scroll up would start Reading by itself, so the selection must be made without one.
  await scroll.evaluate((pane) => {
    const scrolls: number[] = [];
    pane.addEventListener('scroll', () => scrolls.push(pane.scrollTop));
    Object.assign(pane, { scrollsSeen: scrolls });
  });
  await ready.click({ clickCount: 3 });
  const selected = () => scroll.evaluate((pane) => pane.ownerDocument.getSelection()?.toString() ?? '');
  await expect.poll(selected).toContain('Ready to launch');
  await expect(scroll).toHaveAttribute('data-following', 'false');
  expect(await scroll.evaluate((pane) => (pane as HTMLElement & { scrollsSeen: number[] }).scrollsSeen)).toEqual([]);
  const selectedAt = (await ready.boundingBox())?.y;
  expect(selectedAt).toBeDefined();

  await writeFile(join(workspace, 'suites-start.trigger'), 'start');
  await expect(transcript.getByText('Desktop suite', { exact: true })).toBeVisible();
  expect((await ready.boundingBox())?.y).toBe(selectedAt);
  expect(await selected()).toContain('Ready to launch');
  await expect(scroll).toHaveAttribute('data-following', 'false');
});

test('a streaming tool output follows its new lines, and holds still while the user reads it, without the transcript', async ({ window, workspace }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await prompt.fill(`stream-output ${workspace}`);
  await prompt.press('Enter');
  const scroll = chatTranscriptScroll(window);
  const transcript = chatTranscript(window);
  await expect(transcript.getByText('Starting the command.', { exact: true })).toBeInViewport();
  const distance = (pane: typeof scroll) => pane.evaluate((element) => Math.round(element.scrollHeight - element.clientHeight - element.scrollTop));
  await expect.poll(() => distance(scroll)).toBeLessThanOrEqual(1);
  await transcript.getByText('Stream output', { exact: true }).click();
  const output = toolOutput(window, 'stream');
  await expect(output).toContainText('Output line 40');
  await expect.poll(() => output.evaluate((pane) => pane.scrollHeight > pane.clientHeight)).toBe(true);
  await expect.poll(() => distance(output)).toBeLessThanOrEqual(1);
  await expect.poll(() => distance(scroll)).toBeLessThanOrEqual(1);

  await writeFile(join(workspace, 'output-1.trigger'), 'more');
  await expect(output).toContainText('Output line 80');
  await expect.poll(() => distance(output), { message: 'Tool output at its newest line' }).toBeLessThanOrEqual(1);

  // The tool output is taller than this window's transcript, so a hover would scroll the transcript to reveal it.
  await output.evaluate((pane) => { pane.scrollTop -= 200; });
  await expect.poll(() => distance(output)).toBeGreaterThan(100);
  await expect(scroll).toHaveAttribute('data-following', 'true');
  const reading = await output.evaluate((pane) => pane.scrollTop);
  await writeFile(join(workspace, 'output-2.trigger'), 'more');
  await expect(output).toContainText('Output line 120');
  expect(await output.evaluate((pane) => pane.scrollTop)).toBe(reading);
  await expect(scroll).toHaveAttribute('data-following', 'true');
  await expect.poll(() => distance(scroll)).toBeLessThanOrEqual(1);
});

test('subagent row variants align their icons, titles, and Open buttons', async ({ window }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await prompt.fill('compare delegation chevrons');
  await prompt.press('Enter');
  const transcript = chatTranscript(window);
  const group = transcript.getByRole('button', { name: '1 tool call', exact: true });
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  const layout = (label: string, scope = transcript) => scope.getByText(label, { exact: true }).evaluate((title) => {
    const icon = title.previousElementSibling;
    const open = title.closest('.child-row, div.border-l-2')?.querySelector('button[data-child-entry]');
    if (!icon || !open) { throw new Error('Missing row icon or Open button'); }
    let opacity = 1;
    for (let node: Element | null = title; node; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity);
    }
    return { iconX: icon.getBoundingClientRect().left, titleX: title.getBoundingClientRect().left,
      openX: open.getBoundingClientRect().left, font: getComputedStyle(title).font, opacity };
  });
  const toolX = await group.locator('svg').evaluate((icon) => icon.getBoundingClientRect().left);
  const held = await layout('Inspect fixtures', activeChildSessions(window));
  expect(held.iconX).toBe(toolX);
  expect(held.titleX - held.iconX).toBe(20);
  expect(held.opacity).toBe(1);
  for (const label of ['Inspect logs — Announced', 'Inspect fixtures — Assigned', 'Inspect logs — Finished']) {
    expect(await layout(label), label).toEqual(held);
  }
});

test('Back from child inspection restores the parent reading position and keyboard focus', async ({ window }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await prompt.fill('inspect child');
  await prompt.press('Enter');
  const transcript = chatTranscript(window);
  await expect(transcript).toContainText('Parent transcript ends here.');
  await expect(chatStop(window)).toBeDisabled();
  const scroll = chatTranscriptScroll(window);
  await expect(transcript.getByText('Parent transcript ends here.', { exact: true })).toBeInViewport();
  await scroll.hover();
  await window.mouse.wheel(0, -700);
  await expect(transcript.getByText('Parent transcript ends here.', { exact: true })).not.toBeInViewport();
  await expect(transcript.getByText('Review fixtures — Announced', { exact: true })).toBeVisible();
  const opener = transcript.getByRole('button', { name: 'Open child transcript' });
  await opener.evaluate((button) => button.focus({ preventScroll: true }));
  const position = await scroll.evaluate((pane) => pane.scrollTop);
  expect(position).toBeGreaterThan(0);
  await opener.press('Enter');
  const child = childTranscript(window);
  await expect(child).toContainText('Child transcript detail.');
  const back = child.getByRole('button', { name: 'Back' });
  await expect(back).toBeFocused();
  await back.press('Enter');
  await expect(child).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(scroll).toHaveJSProperty('scrollTop', position);

  const completion = transcript.getByRole('button', { name: 'Review fixtures — Cancelled' });
  await completion.focus();
  await expect(completion).toBeInViewport();
  const completionPosition = await scroll.evaluate((pane) => pane.scrollTop);
  await completion.press('Enter');
  await expect(child).toContainText('Child transcript detail.');
  await back.press('Enter');
  await expect(completion).toBeFocused();
  await expect(scroll).toHaveJSProperty('scrollTop', completionPosition);
});

test('Stop returns for autonomous foreground work and cancels the active session', async ({ window, workspace }, testInfo) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  await expect(prompt).toBeEnabled();
  const tabs = sessionTabs(window);
  await expect(tabs.getByRole('tab')).toHaveCount(1);
  await expect(chatViewTitle(window)).toHaveText('Chat FakeAgent');
  await prompt.fill(`autonomous ${workspace}`);
  await prompt.press('Enter');
  await expect(chatTranscript(window)).toContainText('Initial foreground complete.');
  await expect(chatStop(window)).toBeDisabled();
  await expect(tabs.locator('.activity-dot')).toHaveCount(0);
  await writeFile(join(workspace, 'foreground.trigger'), 'start');
  await expect(chatTranscript(window)).toContainText('Autonomous foreground running.');
  await prompt.hover();
  await expect(chatStop(window)).toBeEnabled();
  await expect(tabs.getByLabel('Actively working')).toBeVisible();
  await prompt.fill('steer-check');
  await prompt.press('Enter');
  await prompt.fill('switch model-b');
  await prompt.press('Enter');
  const queue = queuedPrompts(window);
  const rows = queue.locator('.queued-prompt');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole('button', { name: 'Steer now', exact: true })).toBeVisible();
  await expect(rows.nth(0).getByRole('button', { name: 'Stop and send now', exact: true })).toBeVisible();
  const queuedText = rows.nth(0).getByRole('button', { name: 'Edit queued prompt', exact: true });
  await queuedText.focus();
  await queuedText.press('Enter');
  const editor = rows.nth(0).getByRole('textbox', { name: 'Queued prompt text', exact: true });
  await expect(editor).toBeFocused();
  const rowBounds = await rows.nth(0).boundingBox();
  const editorBounds = await editor.boundingBox();
  expect(rowBounds).not.toBeNull();
  expect(editorBounds).not.toBeNull();
  if (!rowBounds || !editorBounds) { throw new Error('Queued prompt editor has no rendered bounds'); }
  expect(editorBounds.width).toBeGreaterThan(rowBounds.width - 35);
  await window.screenshot({ path: testInfo.outputPath('queued-prompt-editor.png') });
  await editor.press('Escape');
  await expect(queuedText).toBeFocused();
  await queuedText.press('Space');
  await expect(editor).toBeFocused();
  await editor.press('Escape');
  await expect(rows.nth(1).getByRole('button', { name: 'Steer now', exact: true })).toHaveCount(0);
  await rows.nth(0).getByRole('button', { name: 'Steer now', exact: true }).click();
  await expect(chatTranscript(window)).toContainText('Steering received without cancellation.');
  await expect(rows).toHaveCount(1);
  await expect(chatUserMessages(window)).toHaveCount(2);
  await expect(chatStop(window)).toBeEnabled();
  await expect(tabs.getByLabel('Actively working')).toBeVisible();
  await window.screenshot({ path: testInfo.outputPath('autonomous-stop.png') });
  await rows.nth(0).getByRole('button', { name: 'Stop and send now', exact: true }).click();
  await expect(chatTranscript(window)).toContainText('cancel-ack');
  await expect(chatUserMessages(window)).toHaveCount(3);
  await expect(queue).toHaveCount(0);
  await expect(chatStop(window)).toBeDisabled();
});

test('picker-row cancel supports keyboard activation during autonomous work without a hover tooltip', async ({ window, workspace }, testInfo) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v2', 'New Session');
  const prompt = promptInput(window);
  const stop = chatStop(window);
  await expect(prompt).toBeEnabled();
  await expect(stop).toBeVisible();
  await expect(stop).toBeDisabled();
  await expect(stop).not.toHaveAttribute('title');
  await prompt.fill(`autonomous ${workspace}`);
  await prompt.press('Enter');
  await expect(chatTranscript(window)).toContainText('Initial foreground complete.');
  await expect(stop).toBeDisabled();
  await writeFile(join(workspace, 'foreground.trigger'), 'start');
  await expect(chatTranscript(window)).toContainText('Autonomous foreground running.');
  await expect(stop).toBeEnabled();
  const stopBounds = await stop.boundingBox();
  const promptBounds = await prompt.boundingBox();
  expect(stopBounds).not.toBeNull();
  expect(promptBounds).not.toBeNull();
  if (!stopBounds || !promptBounds) { throw new Error('Cancel or prompt has no rendered bounds'); }
  expect(stopBounds.y + stopBounds.height).toBeLessThanOrEqual(promptBounds.y);
  expect(Math.abs(stopBounds.x + stopBounds.width - promptBounds.x - promptBounds.width)).toBeLessThanOrEqual(2);
  await stop.focus();
  await expect(stop).toBeFocused();
  await window.screenshot({ path: testInfo.outputPath('picker-row-cancel.png') });
  await stop.press('Enter');
  await expect(chatTranscript(window)).toContainText('cancel-ack');
  await expect(stop).toBeDisabled();
});
