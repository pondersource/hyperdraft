const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require(process.env.HYPERDRAFT_TEST_PLAYWRIGHT || 'playwright');

const folder = path.join(__dirname, '..', 'atomic');
const compiled = fs.readFileSync(path.join(folder, 'hyperdraft-0.2.0.js'));
assert.ok(compiled.length < 4 * 1024 * 1024, 'the Atomic bundle exceeds the module limit');
const nonce = 'hyperdraft-test';
const prefix = 'https://atomicdata.dev/properties/';
const table = 'http://atomic.test/notes';
const rowClass = 'http://atomic.test/classes/note';
const original = {
  [prefix + 'parent']: table,
  [prefix + 'isA']: [rowClass],
  [prefix + 'name']: 'Legacy note',
  [prefix + 'description']: 'hyperdraft-note/v1:{"body":"Existing note text"}',
};

const mock = `
const prefix = ${JSON.stringify(prefix)};
const table = ${JSON.stringify(table)};
const rowClass = ${JSON.stringify(rowClass)};
const rows = new Map(JSON.parse(document.getElementById('rows').textContent));
function changed() { parent.postMessage({ kind: 'rows', value: Array.from(rows) }, '*'); }
function resource(subject) {
  return { subject, get: key => rows.get(subject)?.[key], set(key, val) { rows.get(subject)[key] = val; },
    async save() { changed(); }, async destroy() { rows.delete(subject); changed(); } };
}
const store = {
  async getData() { return { table, rowClass }; },
  async query({ page, pageSize }) { return [...rows.keys()].slice(page * pageSize, (page + 1) * pageSize); },
  async getMany(identifiers) { return identifiers.map(resource); },
  async getResource(subject) { return resource(subject); },
  async newResource({ parent, isA, propVals }) {
    const subject = crypto.randomUUID();
    rows.set(subject, { ...propVals, [prefix + 'parent']: parent, [prefix + 'isA']: isA });
    changed();
    return resource(subject);
  },
  ui: { async confirm() { return true; }, async getPreferences() { return { language: 'en' }; }, async toast() {} },
};
await view({ root: document.getElementById('root'), store });
`;

async function run() {
  let saved = [['existing', original]];
  const server = http.createServer((request, response) => {
    if (request.url === '/app.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' }).end(compiled);
      return;
    }
    if (request.url === '/app') {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': `sandbox allow-scripts allow-modals; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' 'self'; img-src 'self' data: blob:; connect-src 'none'; font-src 'self' data:; base-uri 'none'; object-src 'none'`,
      }).end(`<!doctype html><meta charset="UTF-8"><style>html,body,#root{height:100%;margin:0}</style>
      <main id="root"></main><script type="application/json" id="rows">${JSON.stringify(saved).replaceAll('<', '\\u003c')}</script>
      <script type="module" nonce="${nonce}">import { view } from '/app.js'; ${mock}</script>`);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
      <iframe sandbox="allow-scripts allow-modals" style="width:100%;height:90vh" src="/app"></iframe>
      <script>window.addEventListener('message', event => { if (event.data.kind === 'rows') window.saved = event.data.value; });</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  let page;
  const errors = [];
  try {
    browser = await chromium.launch();
    const probe = await browser.newPage();
    const userAgent = await probe.evaluate(() => navigator.userAgent);
    await probe.close();
    // OLSKSpec selects a debug textarea for HeadlessChrome. Use the normal
    // browser identity here so this check exercises the production editor.
    page = await browser.newPage({
      userAgent: userAgent.replace('HeadlessChrome', 'Chrome'),
      viewport: { width: 1200, height: 800 },
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const frame = page.frameLocator('iframe');
    const create = frame.locator('.KVCWriteCreateButton');
    await frame.locator('.KVCWrite:not(.OLSKIsLoading)').waitFor();
    const first = frame.locator('.OLSKCollectionItem').filter({ hasText: 'Legacy note' });
    await first.click({ timeout: 20_000 });
    const editor = frame.locator('.CodeMirror');
    await editor.waitFor({ timeout: 10_000 });
    assert.match(await editor.evaluate(el => el.CodeMirror.getValue()), /Existing note text/);
    assert.equal(await frame.locator('#hyperdraft-storage-widget,.OLSKAppToolbarCloudButton').count(), 0);
    await create.click();
    await editor.evaluate(el => el.CodeMirror.replaceRange('A second note\n\n[[Legacy note]]', { line: 0, ch: 0 }));
    await page.waitForFunction(() => window.saved?.some(([, row]) => row['https://atomicdata.dev/properties/name'] === 'A second note'));
    saved = await page.evaluate(() => window.saved);
    await page.reload();
    await frame.getByText('A second note', { exact: true }).click();
    assert.match(await editor.evaluate(el => el.CodeMirror.getValue()), /\[\[Legacy note\]\]/);
    assert.deepEqual(errors, [], errors.join('\n'));
    await page.screenshot({ path: path.join(folder, 'hyperdraft-atomic-editor.png') });
  } catch (error) {
    if (page) {
      const details = await page.frameLocator('iframe').locator('body').evaluate(body => ({
        screen: body.ownerDocument.defaultView.innerWidth,
        rows: [...body.querySelectorAll('.OLSKCollectionItem')].map(element => ({
          label: element.textContent.trim(),
          classes: element.className,
        })),
        detail: [...body.querySelectorAll('.OLSKCatalogDetail,.KVCWriteDetail,.KVCWriteInput,.CodeMirror,textarea')].map(element => ({
          tag: element.tagName,
          classes: element.className,
          height: element.getBoundingClientRect().height,
          width: element.getBoundingClientRect().width,
          display: body.ownerDocument.defaultView.getComputedStyle(element).display,
          visibility: body.ownerDocument.defaultView.getComputedStyle(element).visibility,
        })),
        alerts: [...body.querySelectorAll('[role=alert]')].map(element => element.textContent),
      })).catch(() => undefined);
      console.error(JSON.stringify({ errors, details }, null, 2));
      await page.screenshot({ path: path.join(folder, 'hyperdraft-atomic-editor.png') }).catch(() => {});
    }
    throw error;
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
