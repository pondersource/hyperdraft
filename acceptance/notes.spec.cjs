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

const notice = page => page.locator('.KVCWriteConflict');

/** Types at the end of a note, and waits until the app has saved it. */
async function addTo(page, text) {
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
  await savedHere(page, text.trim());
}

test('a note that another device changed later shows that version and offers the one from here', async ({ page, storage, newDevice }) => {
  await open(page);
  const other = await newDevice();
  await open(other);
  await storage.write(shared + 'trip', { ...litewriteNote('trip', 'Trip\nTake the train', 1000), cursorPos: 4 });
  await storage.write(shared + 'list', litewriteNote('list', 'List\nBread', 1000));
  await storage.write(shared + 'gone', litewriteNote('gone', 'Gone elsewhere', 1000));

  storage.offline = true;
  await listItem(page, 'List').click();
  await expect(editor(page)).toContainText('Bread');
  await addTo(page, ' and butter');
  await listItem(page, 'Gone').click();
  await expect(editor(page)).toContainText('Gone elsewhere');
  await addTo(page, ' but not here');
  await listItem(page, 'Trip').click();
  await expect(editor(page)).toContainText('Take the train');
  await addTo(page, ' at nine');
  const later = Date.now() + 60_000;
  await storage.write(shared + 'trip', { ...litewriteNote('trip', 'Trip\nTake the bus', later), cursorPos: 7 });
  await storage.write(shared + 'list', litewriteNote('list', 'List\nMilk', later));
  await storage.remove(shared + 'gone');
  storage.offline = false;
  await storage.notify();

  await expect(editor(page)).toContainText('Take the bus');
  await expect(listItem(page, 'Trip')).toContainText('Take the bus');
  await expect(listItem(page, 'List')).toContainText('Milk');
  // Nobody else has this one any more, so it is stored again without asking.
  await expect.poll(() => bodies(storage, shared).sort()).toEqual(['Gone elsewhere but not here', 'List\nMilk', 'Trip\nTake the bus']);
  await expect(listItem(page, 'Gone')).toBeVisible();

  await expect(notice(page)).toHaveCount(1);
  const first = await notice(page).textContent();
  const mine = first.includes('Trip') ? 'Trip' : 'List';
  expect(first).toContain(`“${mine}” was also changed on another device. That version is shown now.`);
  if (mine === 'List') await notice(page).getByRole('button', { name: 'OK', exact: true }).click();
  await expect(notice(page)).toContainText('“Trip”');
  await notice(page).getByRole('button', { name: 'Use my version', exact: true }).click();
  await expect(editor(page)).toContainText('Take the train at nine');
  await expect.poll(() => storage.json(shared + 'trip')).toMatchObject({ content: 'Trip\nTake the train at nine', cursorPos: 7 });
  await expect(listItem(other, 'Trip')).toContainText('Take the train at nine');
  if (mine === 'Trip') {
    await expect(notice(page)).toContainText('“List”');
    await notice(page).getByRole('button', { name: 'OK', exact: true }).click();
  }
  await expect(notice(page)).toHaveCount(0);
  expect(storage.json(shared + 'list').content).toBe('List\nMilk');

  // What is typed next goes on top of the version that is shown.
  await addTo(page, ' sharp');
  await expect.poll(() => storage.json(shared + 'trip').content).toBe('Trip\nTake the train at nine sharp');
  await expect(notice(other)).toHaveCount(0);
});

test('a note that was discarded here and changed elsewhere comes back', async ({ page, storage }) => {
  await open(page);
  await storage.write(shared + 'plans', litewriteNote('plans', 'Plans', 1000));
  await listItem(page, 'Plans').click();
  storage.offline = true;
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(listItem(page, 'Plans')).toHaveCount(0);
  await storage.write(shared + 'plans', litewriteNote('plans', 'Plans for two', 2000));
  storage.offline = false;
  await storage.notify();
  await expect(listItem(page, 'Plans for two')).toHaveCount(1);
  await expect(notice(page)).toHaveCount(0);
  await page.reload();
  await expect(listItem(page, 'Plans for two')).toHaveCount(1);
});

test('a note in the own folder follows a conflict too', async ({ page, storage }) => {
  await open(page);
  const day = '2024-05-01T10:00:00.000Z';
  const write = (id, body, date) => storage.write(`${own}2024-05-01/${id}/main`, { KVCNoteID: id, KVCNoteBody: body, KVCNoteCreationDate: day, KVCNoteModificationDate: date });
  const read = id => storage.json(`${own}2024-05-01/${id}/main`).KVCNoteBody;
  await write('open', 'Open here', day);
  await write('back', 'Discarded here', day);
  await write('gone', 'Gone elsewhere', day);
  await write('last', 'Last here', day);

  await listItem(page, 'Discarded here').click();
  storage.offline = true;
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(listItem(page, 'Discarded here')).toHaveCount(0);
  for (const text of ['Gone elsewhere', 'Last here', 'Open here']) {
    await listItem(page, text).click();
    await expect(editor(page)).toContainText(text);
    await addTo(page, `, ${text.split(' ')[0].toLowerCase()}`);
    await expect(listItem(page, `${text}, `)).toBeVisible();
  }
  const later = new Date(Date.now() + 60_000).toISOString();
  await write('open', 'Open there', later);
  await write('back', 'Changed there', later);
  await write('last', 'Older there', day);
  await storage.remove(`${own}2024-05-01/gone/main`);
  storage.offline = false;
  await storage.notify();

  await expect(editor(page)).toContainText('Open there');
  await expect(listItem(page, 'Changed there')).toHaveCount(1);
  await expect(listItem(page, 'Last here, last')).toBeVisible();
  await expect(listItem(page, 'Gone elsewhere, gone')).toBeVisible();
  await expect.poll(() => storage.paths(own).length && read('gone')).toBe('Gone elsewhere, gone');
  await expect.poll(() => read('last')).toBe('Last here, last');
  await expect(notice(page)).toContainText('“Open there” was also changed on another device.');
  expect(read('open')).toBe('Open there');
  await notice(page).getByRole('button', { name: 'Use my version', exact: true }).click();
  await expect(editor(page)).toContainText('Open here, open');
  await expect.poll(() => read('open')).toBe('Open here, open');
  await expect(notice(page)).toHaveCount(0);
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

test('an archive that was undone on another device meanwhile is quietly undone here', async ({ page, storage }) => {
  const path = '/wikiavec/kvc_shared/old';
  await open(page);
  await storage.write(shared + 'old', litewriteNote('old', 'Old plans'));
  await storage.write(path, { KVCNoteIsPublic: true });
  await listItem(page, 'Old plans').click();
  storage.offline = true;
  await launch(page, 'Archive');
  // The buttons are in the page, but only the launcher shows them.
  await expect(page.getByTitle('Unarchive', { exact: true })).toHaveCount(1);
  await savedHere(page, 'KVCNoteIsArchived');
  await storage.write(path, { KVCNotePublicID: 'page' });
  storage.offline = false;
  await storage.notify();
  await expect(page.getByTitle('Archive', { exact: true })).toHaveCount(1);
  await expect(notice(page)).toHaveCount(0);
  expect(storage.json(path)).toEqual({ KVCNotePublicID: 'page' });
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
    await expect(page.locator('.rs-widget')).toBeHidden();
    await expect.poll(() => bodies(storage, shared)).toEqual(['Before connecting']);
  });

  test('the storages are only shown after clicking the cloud', async ({ page }) => {
    await open(page);
    const storages = page.getByRole('button', { name: 'RemoteStorage', exact: true });
    await expect(storages).toBeHidden();
    await writeNote(page, 'Still here');
    await page.getByRole('button', { name: 'Cloud', exact: true }).click();
    await expect(storages).toBeVisible();
    // The notes can still be used, also with little room.
    await page.setViewportSize({ width: 1280, height: 600 });
    await expect(page.locator('.rs-box.rs-selected').getByText('Connect your storage')).toBeInViewport({ ratio: 1 });
    const create = page.getByTitle('Create', { exact: true });
    await page.locator('.rs-widget').evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(e => e.finished)));
    expect(await create.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })).toBe(true);
    await expect(page.getByRole('button', { name: 'Cloud', exact: true })).toBeInViewport({ ratio: 1 });
  });
});
