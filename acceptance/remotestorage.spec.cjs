// The only test here with the real rs.js and a real storage server.
const { test, expect } = require('@playwright/test');
const { connect, signUp } = require('./rs-stub/real.cjs');

test('a note made before connecting reaches the storage and a fresh browser', async ({ browser, request }) => {
  const account = await signUp(request, 'http://localhost:8281');
  const open = async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto('/write');
    // The app moves the focus here when it has started.
    await expect(page.getByPlaceholder('Filter or create')).toBeFocused();
    return page;
  };
  const logIn = async page => {
    await page.getByRole('button', { name: 'Cloud', exact: true }).click();
    await connect(page, account);
    await expect(page.locator('.OLSKAppToolbarCloudStatus')).toHaveText('Online');
  };

  const page = await open();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('.CodeMirror-focused')).toBeVisible();
  await page.keyboard.type('Hello from Hyperdraft');
  // The app keeps a history of versions in the browser, after it saved the note.
  await expect.poll(() => page.evaluate(() => localStorage.getItem('KVC_VERSION_MAP'))).toContain('Hello from Hyperdraft');
  await logIn(page);

  const { token, href } = await page.evaluate(() => JSON.parse(localStorage.getItem('remotestorage:wireclient')));
  const read = async path => {
    const response = await request.get(href + path, { headers: { authorization: `Bearer ${token}` } });
    return response.ok() ? response.json() : {};
  };
  await expect.poll(async () => Object.keys((await read('/documents/notes/')).items || {})).toHaveLength(1);
  const [id] = Object.keys((await read('/documents/notes/')).items);
  expect(await read('/documents/notes/' + id)).toMatchObject({ id, content: 'Hello from Hyperdraft' });

  const fresh = await open();
  await logIn(fresh);
  await fresh.locator('.OLSKCollectionItem').click();
  await expect(fresh.locator('.CodeMirror')).toContainText('Hello from Hyperdraft');
  await page.context().close();
  await fresh.context().close();
});
