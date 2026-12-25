/**
 * Drives the built app in a real browser against a fake Claude.
 * Run `npx vite build` first. Needs Playwright with Chromium.
 */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {callTools, say, startFakeClaude} from '../testing/fakeClaude.ts';

const {chromium} = createRequire(import.meta.url)('playwright');
// Set CHROMIUM_PATH when Playwright has not downloaded its own browser.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
let stopServer = async () => {};
const root = fileURLToPath(new URL('..', import.meta.url));
const shots = join(root, 'screenshots');
const dir = await mkdtemp(join(tmpdir(), 'jarvis-smoke-'));
await mkdir(shots, {recursive: true});

const toolResults = request => {
  const last = request.messages.at(-1).content;
  return Array.isArray(last) && last[0].type === 'tool_result' ? last : null;
};
const fake = await startFakeClaude(request => {
  const results = toolResults(request);
  if (results) {
    const result = results[0].content;
    if (result.startsWith('[')) {
      const note = JSON.parse(result).find(item => item.kind === 'note');
      return callTools({name: 'delete_item', input: {id: note.id}});
    }
    return say(results[0].is_error ? '残しておきます。' : '承知しました。');
  }
  const text = request.messages.at(-1).content.at(-1).text;
  if (text.includes('覚えて')) {
    return callTools(
      {name: 'add_item', input: {kind: 'memory', text: 'コーヒーはブラック'}},
      {name: 'add_item', input: {kind: 'note', text: '牛乳を買う'}},
      {name: 'add_item', input: {kind: 'todo', text: '歯医者に電話'}},
    );
  }
  if (text.includes('消して')) {
    return callTools({name: 'list_items', input: {}});
  }
  return say('こんばんは。', '今夜は冷えますので、温かいものをどうぞ。');
});

async function startServer() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
    cwd: root,
    env: {
      ...process.env,
      ANTHROPIC_API_KEY: 'fake',
      ANTHROPIC_BASE_URL: fake.url,
      JARVIS_DATA_FILE: join(dir, 'store.json'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', code => reject(new Error(`server exited: ${code}`)));
  });
  return () =>
    new Promise(resolve => {
      child.removeAllListeners('exit');
      child.once('exit', resolve);
      child.kill();
    });
}

try {
  stopServer = await startServer();
  const page = await browser.newPage({viewport: {width: 1280, height: 800}});
  page.setDefaultTimeout(10_000);
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') {
      problems.push(message.text());
    }
  });
  const ask = async text => {
    await page.getByRole('textbox').fill(text);
    await page.keyboard.press('Enter');
  };
  const panel = page.getByRole('complementary', {name: '記録'});
  const note = panel.getByText('牛乳を買う', {exact: true});

  await page.goto('http://localhost:4310');
  await page.getByText('お帰りなさいませ。').waitFor();
  await page.screenshot({path: join(shots, '1-start.png')});

  await ask('こんばんは');
  await page.getByText('今夜は冷えますので').waitFor();
  await ask('3つ覚えて');
  await note.waitFor();
  await page.getByText('承知しました。').waitFor();
  await page.screenshot({path: join(shots, '2-chat.png')});

  await ask('メモを消して');
  const dialog = page.getByRole('alertdialog');
  await dialog.getByText('メモ「牛乳を買う」を削除しますか？').waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({path: join(shots, '3-confirm.png')});
  await dialog.getByRole('button', {name: 'いいえ'}).click();
  await page.getByText('残しておきます。').waitFor();
  assert.equal(await note.count(), 1);

  await ask('やっぱり消して');
  await dialog.getByText('メモ「牛乳を買う」を削除しますか？').waitFor();
  await page.waitForTimeout(800);
  await dialog.getByRole('button', {name: 'はい'}).click();
  await note.waitFor({state: 'detached'});

  await stopServer();
  stopServer = await startServer();
  await page.setViewportSize({width: 390, height: 844});
  await page.reload();
  await page.getByText('お帰りなさいませ。').waitFor();
  await ask('こんばんは');
  await page.getByText('今夜は冷えますので').waitFor();
  assert.match(
    JSON.stringify(fake.requests.at(-1).messages),
    /コーヒーはブラック/,
  );
  await page.waitForTimeout(400);
  await page.screenshot({path: join(shots, '4-phone.png')});
  await page.getByRole('button', {name: '記録'}).click();
  await page
    .getByRole('dialog')
    .getByText('コーヒーはブラック', {exact: true})
    .waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({path: join(shots, '5-phone-panel.png')});

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - innerWidth,
  );
  assert.ok(overflow <= 0, `横に${overflow}pxはみ出しています`);
  assert.deepEqual(problems, []);
  console.log('SMOKE OK');
} finally {
  await browser.close();
  await stopServer();
  await fake.close();
  await rm(dir, {recursive: true});
}
