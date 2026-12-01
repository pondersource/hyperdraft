const core = 'https://atomicdata.dev/properties/';
const nameProperty = core + 'name';
const descriptionProperty = core + 'description';
const notePrefix = 'hyperdraft-note/v1:';
const settingPrefix = 'hyperdraft-setting/v1:';
const historyPrefix = 'hyperdraft-history/v1:';
const legacyDate = new Date('1970-01-01T00:00:00Z');

// Atomic's 0.1.0 view stores a title separately from the body. The hosted
// editor uses the first line as the title, so keep both on the first read.
function originalNote(row, entry) {
  const { body, note } = entry.data;
  if (typeof body !== 'string') throw new Error('Invalid Hyperdraft note');
  if (note?.KVCNoteID) {
    return {
      ...note,
      KVCNoteBody: body,
      KVCNoteCreationDate: new Date(note.KVCNoteCreationDate),
      KVCNoteModificationDate: new Date(note.KVCNoteModificationDate),
      ...(note.KVCNotePublishDate && { KVCNotePublishDate: new Date(note.KVCNotePublishDate) }),
    };
  }
  const title = row.get(nameProperty);
  return {
    KVCNoteID: `legacy-${encodeURIComponent(row.subject)}`,
    KVCNoteBody: !title || body.split('\n')[0] === title ? body : `${title}\n\n${body}`,
    KVCNoteCreationDate: new Date(legacyDate),
    KVCNoteModificationDate: new Date(legacyDate),
  };
}

export async function driveStorage(store, models) {
  const { table, rowClass } = (await store.getData()) ?? {};
  if (!table || !rowClass) throw new Error('Hyperdraft needs a note table.');

  const notes = new Map();
  const settings = new Map();
  const histories = new Map();

  function parse(row) {
    if (row.error) throw new Error(`Could not read Hyperdraft row ${row.subject}.`);
    if (row.get(core + 'parent') !== table || !row.get(core + 'isA')?.includes(rowClass)) return;
    const description = row.get(descriptionProperty);
    if (typeof description !== 'string') return;
    const prefix = [notePrefix, settingPrefix, historyPrefix].find(value => description.startsWith(value));
    if (!prefix) return;
    return { prefix, subject: row.subject, data: JSON.parse(description.slice(prefix.length)) };
  }

  const pageSize = 100;
  for (let page = 0; page < 200; page++) {
    const subjects = await store.query({ property: core + 'parent', value: table, page, pageSize });
    if (!subjects.length) break;
    const rows = await store.getMany(subjects);
    for (const row of rows) {
      const entry = parse(row);
      if (!entry) continue;
      if (entry.prefix === notePrefix) {
        const value = originalNote(row, entry);
        notes.set(value.KVCNoteID, { ...entry, value });
      } else {
        (entry.prefix === settingPrefix ? settings : histories).set(entry.data.key, entry);
      }
    }
    if (subjects.length < pageSize) break;
    if (page === 199) throw new Error('Hyperdraft can read at most 20,000 rows.');
  }

  const pending = new Map();
  function serialized(key, operation) {
    const previous = pending.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    pending.set(key, next);
    return next.finally(() => {
      if (pending.get(key) === next) pending.delete(key);
    });
  }

  async function write(entry, name, data, prefix) {
    const props = { [nameProperty]: name, [descriptionProperty]: prefix + JSON.stringify(data) };
    if (!entry) {
      const row = await store.newResource({ parent: table, isA: [rowClass], propVals: props });
      return { prefix, data, subject: row.subject };
    }
    const row = await store.getResource(entry.subject);
    if (parse(row)?.prefix !== prefix) throw new Error('This Hyperdraft record is no longer available.');
    for (const [property, value] of Object.entries(props)) row.set(property, value);
    await row.save();
    return { ...entry, data };
  }

  async function remove(map, key, prefix) {
    const entry = map.get(key);
    if (!entry) return;
    const row = await store.getResource(entry.subject);
    if (parse(row)?.prefix !== prefix) throw new Error('This Hyperdraft record is no longer available.');
    await row.destroy();
    map.delete(key);
  }

  const recorded = {
    App: {
      KVCNote: {
        async KVCNoteList() {
          return Array.from(notes.values(), ({ value }) => ({ ...value }));
        },
        async ZDRModelWriteObject(input) {
          if (models.KVCNote.KVCNoteErrors?.(input)) throw new Error('Invalid Hyperdraft note');
          const { KVCNoteBody: body, ...note } = input;
          const key = note.KVCNoteID;
          const value = { ...input };
          return serialized(notePrefix + key, async () => {
            const previous = notes.get(key);
            const entry = await write(previous, models.title(body) || 'Untitled', { ...previous?.data, body, note }, notePrefix);
            notes.set(key, { ...entry, value });
            return value;
          });
        },
        async KVCNoteDelete(input) {
          const key = input.KVCNoteID;
          await serialized(notePrefix + key, () => remove(notes, key, notePrefix));
          await serialized(historyPrefix + key, () => remove(histories, key, historyPrefix));
          return input;
        },
      },
      KVCSetting: {
        async ZDRModelListObjects() {
          return Object.fromEntries(Array.from(settings, ([key, { data }]) => [key, data.value]));
        },
        async ZDRModelWriteObject(input) {
          if (models.KVCSetting.KVCSettingErrors?.(input)) throw new Error('Invalid Hyperdraft setting');
          const key = input.KVCSettingKey;
          return serialized(settingPrefix + key, async () => {
            settings.set(key, await write(settings.get(key), `Hyperdraft setting · ${key}`, { key, value: input }, settingPrefix));
            return input;
          });
        },
        ZDRModelDeleteObject(input) {
          return serialized(settingPrefix + input.KVCSettingKey, () => remove(settings, input.KVCSettingKey, settingPrefix));
        },
      },
      KVCTransport: {},
    },
    ZDRStorageClient: () => ({ backend: 'atomic-drive' }),
    getVersions() {
      return Object.fromEntries(Array.from(histories, ([key, { data }]) => [key, data.value]));
    },
    saveVersions(key, value) {
      if (!value?.length) return;
      return serialized(historyPrefix + key, async () => {
        if (!notes.has(key)) return;
        const data = { key, value };
        histories.set(key, await write(histories.get(key), `Hyperdraft history · ${notes.get(key).value.KVCNoteBody.split('\n')[0]}`, data, historyPrefix));
      });
    },
  };

  for (const [key, model] of Object.entries(models)) {
    for (const [name, method] of Object.entries(model.ZDRSchemaMethods ?? {})) {
      recorded.App[key][name] ??= method.bind(recorded);
    }
  }
  return recorded;
}
