import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { driveStorage } from '../atomic/drive-storage.mjs';

const core = 'https://atomicdata.dev/properties/';
const table = 'https://drive.example/app/notes';
const rowClass = 'https://drive.example/classes/hyperdraft-note';

function memoryStore(initial = []) {
  const rows = new Map(initial.map((row, i) => [`note-${i}`, row]));
  const queries = [];
  let next = initial.length;
  const wrap = subject => ({
    subject,
    get: key => rows.get(subject)?.[key],
    set: (key, value) => { rows.get(subject)[key] = value; },
    async save() {},
    async destroy() { rows.delete(subject); },
  });
  return {
    rows,
    queries,
    async getData() { return { table, rowClass }; },
    async query({ page, pageSize }) {
      queries.push(page);
      return [...rows.keys()].slice(page * pageSize, (page + 1) * pageSize);
    },
    async getMany(subjects) { return subjects.map(wrap); },
    async getResource(subject) { return wrap(subject); },
    async newResource(data) {
      const subject = `note-${next++}`;
      rows.set(subject, { ...data.propVals, [core + 'parent']: data.parent, [core + 'isA']: data.isA });
      return wrap(subject);
    },
  };
}

const model = { KVCNote: {}, KVCSetting: {}, KVCTransport: {}, title: text => text.split('\n')[0] };
const legacy = (title, body, parent = table) => ({
  [core + 'parent']: parent,
  [core + 'isA']: [rowClass],
  [core + 'name']: title,
  [core + 'description']: `hyperdraft-note/v1:${JSON.stringify({ body })}`,
});

test('loads all legacy pages without writing and preserves titles and raw note content', async () => {
  const store = memoryStore([...Array.from({ length: 109 }, (_, i) => legacy(`Old ${i}`, `Link to [[Old ${i + 1}]]`)), legacy('Foreign', 'ignore', 'other')]);
  const original = JSON.stringify([...store.rows]);
  const drive = await driveStorage(store, model);
  const notes = await drive.App.KVCNote.KVCNoteList();
  assert.equal(notes.length, 109);
  assert.deepEqual(store.queries, [0, 1]);
  assert.equal(notes[0].KVCNoteBody, 'Old 0\n\nLink to [[Old 1]]');
  assert.equal(notes[108].KVCNoteBody, 'Old 108\n\nLink to [[Old 109]]');
  assert.equal(JSON.stringify([...store.rows]), original);
});

test('updates a legacy row in place, reloads archive/settings/history, then removes only the note', async () => {
  const store = memoryStore([legacy('First', 'original body'), legacy('Neighbor', 'keep')]);
  const drive = await driveStorage(store, model);
  const [note] = await drive.App.KVCNote.KVCNoteList();
  await Promise.all([
    drive.App.KVCNote.ZDRModelWriteObject({ ...note, KVCNoteBody: 'New title\n\nfirst' }),
    drive.App.KVCNote.ZDRModelWriteObject({ ...note, KVCNoteBody: 'New title\n\nlatest', KVCNoteIsArchived: true }),
  ]);
  await drive.App.KVCSetting.ZDRModelWriteObject({ KVCSettingKey: 'example', KVCSettingValue: 'value' });
  await drive.saveVersions(note.KVCNoteID, [note]);
  assert.equal(store.rows.get('note-0')[core + 'name'], 'New title');
  const reloaded = await driveStorage(store, model);
  const [updated] = await reloaded.App.KVCNote.KVCNoteList();
  assert.equal(updated.KVCNoteBody, 'New title\n\nlatest');
  assert.equal(updated.KVCNoteIsArchived, true);
  assert.ok(updated.KVCNoteCreationDate instanceof Date);
  assert.equal(reloaded.getVersions()[note.KVCNoteID][0].KVCNoteBody, note.KVCNoteBody);
  assert.equal((await reloaded.App.KVCSetting.ZDRModelListObjects()).example.KVCSettingValue, 'value');
  await reloaded.App.KVCNote.KVCNoteDelete(updated);
  assert.equal(store.rows.has('note-0'), false);
  assert.equal(store.rows.has('note-1'), true);
  assert.equal(reloaded.getVersions()[note.KVCNoteID], undefined);
});
