const { join } = require('node:path');
const { test: base, expect } = require('@playwright/test');
const { fixtures } = require('./rs-stub/playwright.cjs');

const serveStubPage = page => page.route('**/open-write/__compiled/ui-behaviour.js', route => route.fulfill({ path: join(__dirname, '.stub/ui-behaviour.js') }));

const test = base.extend(fixtures).extend({
  page: async ({ page }, use) => {
    await serveStubPage(page);
    await use(page);
  },
  newDevice: async ({ newDevice }, use) => {
    await use(async options => {
      const page = await newDevice(options);
      await serveStubPage(page);
      return page;
    });
  },
});

const shared = '/documents/notes/';
const own = '/wikiavec/kvc_notes/';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

async function open(page) {
  await page.goto('/write');
  await ready(page);
}
/** The app moves the focus here when it has started. */
const ready = page => expect(page.getByPlaceholder('Filter or create')).toBeFocused();
const editor = page => page.locator('.CodeMirror');
const listItem = (page, text) => page.locator('.OLSKCollectionItem').filter({ hasText: text });
const status = page => page.locator('.OLSKAppToolbarCloudStatus');
const bodies = (storage, folder) => storage.paths(folder).map(path => storage.json(path).content);

async function writeNote(page, text) {
  // The app marks the list and its buttons as hidden for screen readers while a note is open.
  await page.getByTitle('Create', { exact: true }).click();
  await expect(page.locator('.CodeMirror-focused')).toBeVisible();
  await page.keyboard.type(text);
}

/** Waits until the app has saved a note in the browser. It then adds a version to this list. */
const savedHere = (page, text) => expect.poll(() => page.evaluate(() => localStorage.getItem('KVC_VERSION_MAP'))).toContain(text);

async function launch(page, name) {
  await page.getByRole('button', { name: 'Launcher', exact: true }).click();
  await page.locator('.LCHLauncherFilterInput').fill(name);
  await page.locator('.OLSKResultsListItem').filter({ hasText: name }).click();
}

/** A note as Litewrite saves it. */
const litewriteNote = (id, content, lastEdited = Date.now()) => ({ id, title: content.split('\n')[0], content, lastEdited });

test('a note is saved for the other apps, edited and discarded', async ({ page, storage }) => {
  await open(page);
  await writeNote(page, 'Shopping\nBread');
  await expect.poll(() => bodies(storage, shared)).toEqual(['Shopping\nBread']);
  const [path] = storage.paths(shared);
  expect(path).toMatch(new RegExp(`^${shared}${uuid}$`));
  expect(storage.contentType(path)).toContain('application/json');
  const saved = storage.json(path);
  expect(saved).toMatchObject({ id: path.slice(shared.length), title: 'Shopping', mimeType: 'text/markdown' });

  await page.keyboard.type(' and butter');
  await expect.poll(() => storage.json(path).content).toBe('Shopping\nBread and butter');
  expect(storage.json(path)).toMatchObject({ id: saved.id, created: saved.created });
  expect(storage.json(path).lastEdited).toBeGreaterThan(saved.lastEdited);
  await page.reload();
  await listItem(page, 'Shopping').click();
  await expect(editor(page)).toContainText('Bread and butter');

  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(listItem(page, 'Shopping')).toHaveCount(0);
  await expect.poll(() => storage.paths()).toEqual([]);
});

test('notes from another device and another app show up while the app is open', async ({ page, storage, newDevice }) => {
  await open(page);
  const other = await newDevice();
  await open(other);
  await writeNote(other, 'From my phone');
  await expect(listItem(page, 'From my phone')).toBeVisible();

  await storage.write(shared + 'litewrite-1', { ...litewriteNote('litewrite-1', 'Trip\nTake the train', 1), cursorPos: 4 });
  await listItem(page, 'Trip').click();
  await expect(editor(page)).toContainText('Take the train');
  await storage.write(shared + 'litewrite-1', { ...litewriteNote('litewrite-1', 'Trip\nTake the bus', 2), cursorPos: 4 });
  await expect(editor(page)).toContainText('Take the bus');

  // What only the other app knows about the note is still there after an edit here.
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' at nine');
  await expect.poll(() => storage.json(shared + 'litewrite-1')).toMatchObject({ content: 'Trip\nTake the bus at nine', cursorPos: 4 });
  await expect(listItem(other, 'at nine')).toBeVisible();

  await storage.remove(shared + 'litewrite-1');
  await expect(listItem(page, 'Trip')).toHaveCount(0);
  await expect(listItem(page, 'From my phone')).toBeVisible();
});

test('a note made offline is sent later, and the newest version of a note wins', async ({ page, storage }) => {
  await open(page);
  await storage.write(shared + 'edited-here', litewriteNote('edited-here', 'Edited here', 1000));
  await storage.write(shared + 'edited-there', litewriteNote('edited-there', 'Edited there', 1000));
  await listItem(page, 'Edited here').click();
  await expect(editor(page)).toContainText('Edited here');

  storage.offline = true;
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' last');
  await expect(listItem(page, 'Edited here last')).toBeVisible();
  await expect(status(page)).toHaveText('Offline');
  await listItem(page, 'Edited there').click();
  await expect(editor(page)).toContainText('Edited there');
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' first');
  await expect(listItem(page, 'Edited there first')).toBeVisible();
  await writeNote(page, 'On the plane');
  await savedHere(page, 'On the plane');
  await page.reload();
  await expect(listItem(page, 'On the plane')).toBeVisible();

  await storage.write(shared + 'edited-here', litewriteNote('edited-here', 'Old edit elsewhere', 2000));
  await storage.write(shared + 'edited-there', litewriteNote('edited-there', 'Edited there last', Date.now() + 60_000));
  expect(bodies(storage, shared)).not.toContain('On the plane');

  storage.offline = false;
  await storage.notify();
  await expect.poll(() => bodies(storage, shared).sort()).toEqual(['Edited here last', 'Edited there last', 'On the plane']);
  await expect(listItem(page, 'Edited here last')).toBeVisible();
  await expect(listItem(page, 'Edited there last')).toBeVisible();
  await expect(status(page)).toHaveText('Online');
});

test('a note is published as a page, changed there and taken offline again', async ({ page, storage }) => {
  await open(page);
  await writeNote(page, 'Recipe\nAdd *salt*');
  await expect.poll(() => bodies(storage, shared)).toEqual(['Recipe\nAdd *salt*']);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const link = page.getByRole('link', { name: 'Public', exact: true });
  await expect(link).toBeVisible();
  const url = await link.getAttribute('href');
  await expect.poll(() => storage.paths('/public/wikiavec/')).toHaveLength(1);
  const [path] = storage.paths('/public/wikiavec/');
  expect(url).toBe(storage.href + path);
  expect(storage.contentType(path)).toBe('text/html');
  expect(await page.evaluate(async url => (await fetch(url)).text(), url)).toContain('<em>salt</em>');

  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' and pepper');
  await expect.poll(() => storage.read(path)).toContain('and pepper');

  await page.reload();
  await listItem(page, 'Recipe').click();
  await expect(link).toHaveAttribute('href', url);
  await page.getByRole('button', { name: 'Retract', exact: true }).click();
  await expect(link).toHaveCount(0);
  await expect.poll(() => storage.paths('/public/')).toEqual([]);
  expect(bodies(storage, shared)).toEqual(['Recipe\nAdd *salt* and pepper']);
});

test('an archived note is hidden on every device until the archive is opened', async ({ page, storage, newDevice }) => {
  const other = await newDevice();
  await open(page);
  await open(other);
  await storage.write(shared + 'old', litewriteNote('old', 'Old plans'));
  await storage.write(shared + 'new', litewriteNote('new', 'New plans'));
  await listItem(page, 'Old plans').click();
  await launch(page, 'Archive');
  await expect.poll(() => storage.json('/wikiavec/kvc_shared/old')).toEqual({ KVCNoteIsArchived: true });
  // The other apps do not know about the archive.
  expect(Object.keys(storage.json(shared + 'old'))).not.toContain('KVCNoteIsArchived');

  await open(other);
  await expect(listItem(other, 'New plans')).toBeVisible();
  await expect(listItem(other, 'Old plans')).toHaveCount(0);
  await other.getByRole('button', { name: 'Reveal archive', exact: true }).click();
  await listItem(other, 'Old plans').click();
  await launch(other, 'Unarchive');
  await expect.poll(() => storage.paths('/wikiavec/')).toEqual([]);
});

test('a login from before shared notes keeps its own folder until the notes are moved', async ({ page, storage }) => {
  await page.goto('/robots.txt');
  await page.evaluate(() => {
    localStorage.setItem('remotestorage:backend', 'remotestorage');
    localStorage.setItem('remotestorage:wireclient', JSON.stringify({ token: 'old-token' }));
  });
  await open(page);
  const id = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const path = `${own}2024-05-01/${id}/main`;
  const date = '2024-05-01T10:00:00.000Z';
  await storage.write(path, { KVCNoteID: id, KVCNoteBody: 'My own note', KVCNoteCreationDate: date, KVCNoteModificationDate: date });
  await storage.write(shared + 'litewrite-1', litewriteNote('litewrite-1', 'From Litewrite'));
  await expect(listItem(page, 'My own note')).toBeVisible();
  await expect(listItem(page, 'From Litewrite')).toHaveCount(0);

  await launch(page, 'Open and share notes with other apps');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('KVC_SHARED_NOTES'))).toBe('true');
  await storage.notify();
  // The real login leaves the page and comes back to it.
  await open(page);
  await expect(listItem(page, 'From Litewrite')).toBeVisible();
  expect(storage.paths(own)).toEqual([path]);

  page.once('dialog', dialog => dialog.accept());
  await launch(page, 'Move my notes');
  await expect.poll(() => storage.paths(own)).toEqual([]);
  expect(bodies(storage, shared).sort()).toEqual(['From Litewrite', 'My own note']);
  const moved = storage.paths(shared).map(path => storage.json(path)).find(note => note.content === 'My own note');
  expect(moved).toMatchObject({ created: date, lastEdited: Date.parse(date) });
  await expect(listItem(page, 'My own note')).toHaveCount(1);
});

test.describe('without a connection', () => {
  test.use({ connected: false });

  test('notes stay in the browser and are sent after connecting', async ({ page, storage }) => {
    await open(page);
    await writeNote(page, 'Before connecting');
    await savedHere(page, 'Before connecting');
    await page.reload();
    await listItem(page, 'Before connecting').click();

    // Publishing needs a storage, so it opens the choice of storages.
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await page.locator('button.rs-choose-rs').click();
    const address = page.locator('input[name=rs-user-address]');
    await address.fill('someone@else.test');
    await page.locator('button.rs-connect').click();
    await expect(page.locator('.rs-box-sign-in')).toContainText('not found');
    expect(storage.paths()).toEqual([]);

    await address.fill(storage.userAddress);
    await page.locator('button.rs-connect').click();
    await expect(page.locator('.rs-widget')).toHaveClass(/rs-state-connected/);
    await expect.poll(() => bodies(storage, shared)).toEqual(['Before connecting']);
  });

  // Styles of the toolbar undo its `hidden` attribute. In a low window the storages then cover the notes.
  test.fixme('the storages are only shown after clicking the cloud', async ({ page }) => {
    await open(page);
    const storages = page.getByRole('button', { name: 'RemoteStorage', exact: true });
    await expect(storages).toBeHidden();
    await page.getByRole('button', { name: 'Cloud', exact: true }).click();
    await expect(storages).toBeVisible();
  });
});
