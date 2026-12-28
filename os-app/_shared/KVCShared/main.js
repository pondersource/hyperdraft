import { Notes } from '@pondersource/notes-module';
import KVCNote from '../KVCNote/main.js';

// Notes in the folder that Litewrite and Notes Together use as well. Such a note
// has `KVCNoteIsShared` in memory. What only Hyperdraft knows about it is stored
// in Hyperdraft's own folder, because other apps may drop fields they don't know.

const kFlag = 'KVC_SHARED_NOTES';
const kOwnFields = ['KVCNoteIsArchived', 'KVCNoteIsPublic', 'KVCNotePublishDate', 'KVCNotePublicID'];
const kAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const uDate = function (...values) {
	return values.map(function (e) {
		return new Date(e);
	}).find(function (e) {
		return !Number.isNaN(e.getTime());
	}) || new Date(0);
};

const uOwnFields = function (inputData) {
	return Object.fromEntries(kOwnFields.filter(function (e) {
		return inputData[e];
	}).map(function (e) {
		return [e, inputData[e]];
	}));
};

const mod = {

	KVCSharedOwnPath (inputData) {
		return `kvc_shared/${ inputData }`;
	},

	// Notes Together only accepts UUIDs. The same note always gets the same one, so
	// that moving notes can be repeated after an interruption.
	KVCSharedID (inputData) {
		if (!/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(inputData)) {
			return undefined;
		}

		const hex = inputData.split('').reduce(function (coll, item) {
			return coll * 32n + BigInt(kAlphabet.indexOf(item));
		}, 0n).toString(16).padStart(32, '0');
		const variant = (parseInt(hex[16], 16) & 3 | 8).toString(16);

		return [hex.slice(0, 8), hex.slice(8, 12), `8${ hex.slice(13, 16) }`, variant + hex.slice(17, 20), hex.slice(20)].join('-');
	},

	KVCSharedNote (param1, param2) {
		return Object.assign({
			KVCNoteID: param1.id,
			KVCNoteBody: param1.content,
			KVCNoteCreationDate: uDate(param1.created, param1.date, param1.lastEdited),
			KVCNoteModificationDate: uDate(param1.lastEdited),
		}, uOwnFields(param2 || {}), {
			KVCNoteIsShared: true,
		});
	},

	// A connection from before shared notes existed has no permission for them, and
	// asking for them would fail. It stays as it is until the person turns them on.
	KVCSharedIsEnabled (storage, hash = '') {
		// A login link carries the permission of the session it was copied from.
		if (/\bremotestorage=/.test(hash) && /\baccess_token=/.test(hash)) {
			storage.removeItem(kFlag);

			return false;
		}

		if (storage.getItem(kFlag)) {
			return true;
		}

		if (storage.getItem('remotestorage:backend') === 'remotestorage' && JSON.parse(storage.getItem('remotestorage:wireclient') || '{}').token) {
			return false;
		}

		mod.KVCSharedEnable(storage);

		return true;
	},

	KVCSharedEnable (storage) {
		storage.setItem(kFlag, 'true');
	},

	KVCSharedClaim (inputData) {
		inputData.addModule(Notes);
		inputData.access.claim('documents', 'rw');
		inputData.caching.enable('/documents/notes/');
	},

	// Let the note methods of the app work on both folders.
	KVCSharedAttach (wrap, notes) {
		const own = Object.assign({}, wrap.App.KVCNote);

		const readFields = function (inputData) {
			return wrap.App.ZDRStorageReadObject(mod.KVCSharedOwnPath(inputData));
		};

		const writeFields = async function (inputData) {
			const path = mod.KVCSharedOwnPath(inputData.KVCNoteID);
			const fields = uOwnFields(inputData);
			const existing = await wrap.App.ZDRStorageReadObject(path);

			if (JSON.stringify(uOwnFields(existing || {})) === JSON.stringify(fields)) {
				return;
			}

			return Object.keys(fields).length ? wrap.App.ZDRStorageWriteObject(path, fields) : wrap.App.ZDRStorageDeleteFile(path);
		};

		const save = async function (inputData) {
			const content = inputData.KVCNoteBody;
			const existing = inputData.KVCNoteID && await notes.get(inputData.KVCNoteID, false);

			if (!existing) {
				return notes.create({
					id: inputData.KVCNoteID,
					content,
					mimeType: 'text/markdown',
					created: uDate(inputData.KVCNoteCreationDate, Date.now()).toISOString(),
					lastEdited: uDate(inputData.KVCNoteModificationDate, Date.now()).getTime(),
				});
			}

			return existing.content === content ? existing : notes.update(inputData.KVCNoteID, { content });
		};

		const methods = {

			async KVCNoteCreate (inputData) {
				if (typeof inputData !== 'object' || inputData === null) {
					throw new Error('KVCErrorInputNotValid');
				}

				// A restored backup goes back to where the note was.
				if (inputData.KVCNoteID && !inputData.KVCNoteIsShared) {
					return own.KVCNoteCreate(inputData);
				}

				if (typeof inputData.KVCNoteBody !== 'string') {
					throw new Error('KVCErrorInputNotValid');
				}

				const saved = await save(inputData);
				const outputData = Object.assign(inputData, mod.KVCSharedNote(saved, inputData));
				await writeFields(outputData);
				return outputData;
			},

			async KVCNoteUpdate (inputData) {
				if (typeof inputData !== 'object' || inputData === null) {
					throw new Error('KVCErrorInputNotValid');
				}

				if (!inputData.KVCNoteIsShared) {
					return own.KVCNoteUpdate(inputData);
				}

				if (KVCNote.KVCNoteErrors(inputData)) {
					throw new Error('KVCErrorInputNotValid');
				}

				const saved = await save(inputData);
				await writeFields(inputData);
				return Object.assign(inputData, {
					KVCNoteModificationDate: uDate(saved.lastEdited),
				});
			},

			async KVCNoteDelete (inputData) {
				if (!inputData || !inputData.KVCNoteIsShared) {
					return own.KVCNoteDelete(inputData);
				}

				if (inputData.KVCNotePublicID) {
					await wrap.Public.ZDRStorageDeleteFile(KVCNote.KVCNotePublicChildPagePath(inputData));
				}

				await notes.remove(inputData.KVCNoteID);

				if (await readFields(inputData.KVCNoteID)) {
					await wrap.App.ZDRStorageDeleteFile(mod.KVCSharedOwnPath(inputData.KVCNoteID));
				}

				return inputData;
			},

			async KVCNoteList () {
				const shared = await Promise.all(Object.values(await notes.getAll(false)).map(async function (e) {
					return mod.KVCSharedNote(e, await readFields(e.id));
				}));

				return (await own.KVCNoteList()).map(function (e) {
					delete e.KVCNoteIsShared;
					return e;
				}).concat(shared);
			},

		};

		Object.assign(wrap.App.KVCNote, methods);

		return {

			// Report what other devices and apps change.
			KVCSharedListen (client, params) {
				const read = async function (inputData) {
					return mod.KVCSharedNote(inputData, await readFields(inputData.id));
				};

				const resolve = async function (event) {
					// rs.js has kept the remote version. Put the local one back if it is newer, or
					// if the note was removed elsewhere while it was edited here.
					if (event.oldValue && (!event.newValue || event.oldValue.lastEdited > event.newValue.lastEdited)) {
						return params.ParamUpdate(await read(await notes.set(event.id, event.oldValue)));
					}

					if (event.newValue) {
						return params[event.oldValue ? 'ParamUpdate' : 'ParamCreate'](await read(event.newValue));
					}
				};

				notes.on('change', async function (event) {
					if (event.origin === 'conflict') {
						// rs.js finishes its own handling first.
						return setTimeout(function () {
							resolve(event).catch(params.ParamError);
						}, 500);
					}

					if (event.origin !== 'remote') {
						return;
					}

					try {
						if (!event.newValue) {
							return params.ParamDelete(mod.KVCSharedNote(event.oldValue));
						}

						params[event.oldValue ? 'ParamUpdate' : 'ParamCreate'](await read(event.newValue));
					} catch (error) {
						params.ParamError(error);
					}
				});

				client.on('change', async function (event) {
					const id = event.relativePath.replace(mod.KVCSharedOwnPath(''), '');

					if (event.origin !== 'remote' || id === event.relativePath) {
						return;
					}

					const note = await notes.get(id, false);

					if (note) {
						params.ParamUpdate(await read(note));
					}
				});
			},

			// Returns the new id of each note that moved. A note stays where it was unless
			// its copy was stored in full.
			async KVCSharedMove () {
				const outputData = {};

				for (const item of await own.KVCNoteList()) {
					const id = mod.KVCSharedID(item.KVCNoteID);
					const copy = (id && await notes.get(id, false)) || await methods.KVCNoteCreate(Object.assign({}, item, {
						KVCNoteID: id,
						KVCNoteIsShared: true,
					})).then(function (e) {
						return notes.get(e.KVCNoteID, false);
					});

					if (!copy || copy.content !== item.KVCNoteBody) {
						continue;
					}

					// The page of a published note stays online.
					await wrap.App.ZDRStorageDeleteFolderRecursive(KVCNote.KVCNoteFolderPath(item));

					outputData[item.KVCNoteID] = copy.id;
				}

				return outputData;
			},

		};
	},

};

export default mod;
