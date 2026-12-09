import { chatTheme, chatTranscript, chooseAgentAction, promptInput, quickInput, quickInputRow, yourTurnContainerControl } from '@tests/ui/workbench';
import { expect, test } from '@tests/ui/window';

test.use({ agentVersion: 'v1' });

test('renders a completed Mermaid fence as an inline diagram', async ({ window }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v1', 'New Session');
  const prompt = promptInput(window);
  await expect(prompt).toBeEnabled();
  await prompt.fill('mermaid');
  await prompt.press('Enter');

  const transcript = chatTranscript(window);
  await expect(transcript).toContainText('Finish');
  const diagram = transcript.getByRole('img', { name: 'Mermaid chart' });
  await expect(diagram.locator('svg')).toBeVisible();
  await expect(diagram).toContainText('Start');
  await expect(diagram).toContainText('Finish');
});

test('updates diagram typography and palette without replacing the transcript', async ({ window }) => {
  await yourTurnContainerControl(window).click();
  await chooseAgentAction(window, 'fake-v1', 'New Session');
  const prompt = promptInput(window);
  await expect(prompt).toBeEnabled();
  await prompt.fill('mermaid');
  await prompt.press('Enter');

  const label = chatTranscript(window).getByRole('img', { name: 'Mermaid chart' }).getByText('Start', { exact: true });
  const body = chatTheme(window);
  await expect(label).toBeVisible();
  await expect(label).toHaveCSS('font-family', await body.evaluate((element) => getComputedStyle(element).fontFamily));
  await body.evaluate((element) => element.ownerDocument.documentElement.style.setProperty('--vscode-font-size', '19px'));
  await expect(label).toHaveCSS('font-size', '19px');

  const selectTheme = async (theme: string) => {
    await window.keyboard.press('F1');
    await quickInput(window).fill('>Preferences: Color Theme');
    await quickInputRow(window, 'Preferences: Color Theme').click();
    await quickInput(window).fill(theme);
    await quickInputRow(window, theme).click();
    await expect(quickInput(window)).toBeHidden();
  };
  await selectTheme('Light Modern');
  await expect(body).toHaveClass(/\bvscode-light\b/);
  const lightColor = await label.evaluate((element) => getComputedStyle(element).color);
  await selectTheme('Dark Modern');
  await expect(body).toHaveClass(/\bvscode-dark\b/);
  await expect(label).not.toHaveCSS('color', lightColor);
});
