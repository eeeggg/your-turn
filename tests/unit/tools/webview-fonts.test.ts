import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

it('ships only the WOFF2 KaTeX fonts, each one linked by the webview stylesheet', async () => {
  const root = await mkdtemp(join(tmpdir(), 'webview-fonts-'));
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }); });
  await mkdir(join(root, 'tools'));
  await mkdir(join(root, 'src/webview/views'), { recursive: true });
  await cp(resolve('esbuild.mjs'), join(root, 'esbuild.mjs'));
  await cp(resolve('tools/icons.mjs'), join(root, 'tools/icons.mjs'));
  await cp(resolve('src/webview/views/katex.scss'), join(root, 'src/webview/views/katex.scss'));
  await symlink(resolve('node_modules'), join(root, 'node_modules'));
  await writeFile(join(root, 'package.json'), await readFile(resolve('package.json'), 'utf8'));
  await writeFile(join(root, 'src/extension.ts'), 'export {};');
  await writeFile(join(root, 'src/webview/Main.tsx'), "import './views/katex.scss';");
  await writeFile(join(root, 'src/webview/chat.css'), 'body { color: black; }');

  const child = spawn(process.execPath, ['esbuild.mjs', '--production'], { cwd: root });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { output += text; });
  child.stderr.setEncoding('utf8').on('data', (text: string) => { output += text; });
  const code = await new Promise<number | null>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('close', resolveExit);
  });
  expect(code, output).toBe(0);

  const fonts = await readdir(join(root, 'dist/webview/fonts'));
  const css = await readFile(join(root, 'dist/webview/bundle.css'), 'utf8');
  const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((match) => match[1] ?? '');
  const byName = (left: string, right: string) => left.localeCompare(right);
  expect(fonts).toHaveLength(20);
  expect(fonts.filter((font) => !font.endsWith('.woff2'))).toEqual([]);
  expect(urls.sort(byName)).toEqual(fonts.map((font) => `./fonts/${font}`).sort(byName));
});
