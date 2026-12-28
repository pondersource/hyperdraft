import { Notes } from '@pondersource/notes-module';
import KVCNote from '../KVCNote/main.js';
import KVCNative from '../KVCNative/main.js';

// Notes in the folder that Litewrite and Notes Together use as well. Such a note
// has `KVCNoteIsShared` in memory. What only Hyperdraft knows about it is stored
// in Hyperdraft's own folder, because other apps may drop fields they don't know.
//
// A storage that has a format of its own for notes gets new notes in that format,
// see KVCNative. Notes in either folder stay there until the person moves them.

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

// The fields of a note in the own folder, apart from what KVCNative stores itself.
const kNoteFields = kOwnFields.concat(['KVCNoteID', 'KVCNoteBody', 'KVCNoteCreationDate', 'KVCNoteModificationDate', 'KVCNoteIsShared', 'KVCNoteIsNative']);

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

	// What another app stored about a note, as a record to move. `cursorPos` is the
	// place where Litewrite left the cursor, which is not worth leaving a note behind.
	KVCSharedRecord (inputData) {
		const { id, cursorPos, date, ...outputData } = inputData;

		outputData.created = uDate(outputData.created, date, outputData.lastEdited).toISOString();

		if (date !== undefined && uDate(date).toISOString() !== outputData.created && uDate(date).getTime() !== outputData.lastEdited) {
			outputData.date = date;
		}

		// Litewrite has an empty value for a note that is not public.
		if (!outputData.public) {
			delete outputData.public;
		}

		// The library adds its own type to what it stores in the folder.
		if (/^http:\/\/remotestorage\.io\/spec\/modules\//.test(outputData['@context'])) {
			delete outputData['@context'];
		}

		return outputData;
	},

	// Let the note methods of the app work on both folders, and on the notes in the
	// format of the storage if `openSession` is given, see KVCNativeSession.
	KVCSharedAttach (wrap, notes, openSession) {
		const own = Object.assign({}, wrap.App.KVCNote);
		const native = openSession && KVCNative.KVCNativeAttach(wrap, openSession);
		const moved = new Map();
		const isNative = function () {
			return !!native && native.KVCNativeIsOpen();
		};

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

		// A backup or an open note of a storage with a format of its own, while there is
		// no such storage now. The same note always gets the same id.
		const leaveNative = function (inputData) {
			if (!inputData.KVCNoteIsNative) {
				return;
			}

			delete inputData.KVCNoteIsNative;
			inputData.KVCNoteIsShared = true;

			if (/^[0-9a-f]{32}$/.test(inputData.KVCNoteID)) {
				const hex = inputData.KVCNoteID;
				inputData.KVCNoteID = [hex.slice(0, 8), hex.slice(8, 12), `8${ hex.slice(13, 16) }`, `8${ hex.slice(17, 20) }`, hex.slice(20)].join('-');
			}
		};

		// Move everything to the format of the storage. This needs a connection.
		const moveNative = async function (dispatchStayed) {
			const outputData = {};

			const move = async function (item, record, isSame, remove) {
				try {
					if (!record) {
						throw new Error('KVCErrorNoteHasOtherFields');
					}

					const id = await native.KVCNativeAdopt(item, record);

					// Another device or this one may have changed it in the meantime.
					if (!await isSame()) {
						throw new Error('KVCErrorNoteChanged');
					}

					moved.set(item.KVCNoteID, id);
					await remove();
					outputData[item.KVCNoteID] = id;
				} catch (error) {
					dispatchStayed && dispatchStayed(item, error);
				}
			};

			for (const item of await own.KVCNoteList()) {
				const isComplete = Object.keys(item).every(function (e) {
					return kNoteFields.includes(e);
				});

				// The page of a published note stays online.
				await move(item, isComplete && KVCNative.KVCNativeRecord(item), async function () {
					const current = await wrap.App.ZDRStorageReadObject(KVCNote.KVCNoteObjectPath(item));
					return JSON.stringify(current) === JSON.stringify(item);
				}, function () {
					return wrap.App.ZDRStorageDeleteFolderRecursive(KVCNote.KVCNoteFolderPath(item));
				});
			}

			for (const note of Object.values(await notes.getAll(false))) {
				const fields = await readFields(note.id);

				await move(mod.KVCSharedNote(note, fields), mod.KVCSharedRecord(note), async function () {
					return JSON.stringify(await notes.get(note.id, false)) === JSON.stringify(note);
				}, async function () {
					await notes.remove(note.id);

					if (fields) {
						await wrap.App.ZDRStorageDeleteFile(mod.KVCSharedOwnPath(note.id));
					}
				});
			}

			return outputData;
		};

		const methods = {

			async KVCNoteCreate (inputData) {
				if (typeof inputData !== 'object' || inputData === null) {
					throw new Error('KVCErrorInputNotValid');
				}

				// A restored backup goes back to where the note was.
				if (inputData.KVCNoteID && !inputData.KVCNoteIsShared && !inputData.KVCNoteIsNative) {
					return own.KVCNoteCreate(inputData);
				}

				if (typeof inputData.KVCNoteBody !== 'string') {
					throw new Error('KVCErrorInputNotValid');
				}

				if (isNative() && (!inputData.KVCNoteID || inputData.KVCNoteIsNative)) {
					delete inputData.KVCNoteIsShared;
					return native.KVCNativeCreate(inputData);
				}

				leaveNative(inputData);

				const saved = await save(inputData);
				const outputData = Object.assign(inputData, mod.KVCSharedNote(saved, inputData));
				await writeFields(outputData);
				return outputData;
			},

			async KVCNoteUpdate (inputData) {
				if (typeof inputData !== 'object' || inputData === null) {
					throw new Error('KVCErrorInputNotValid');
				}

				// The person went on in a note that was moved meanwhile.
				if (moved.has(inputData.KVCNoteID)) {
					Object.assign(inputData, {
						KVCNoteID: moved.get(inputData.KVCNoteID),
						KVCNoteIsNative: true,
					});
					delete inputData.KVCNoteIsShared;
				}

				if (!inputData.KVCNoteIsShared && !inputData.KVCNoteIsNative) {
					return own.KVCNoteUpdate(inputData);
				}

				if (KVCNote.KVCNoteErrors(inputData)) {
					throw new Error('KVCErrorInputNotValid');
				}

				if (inputData.KVCNoteIsNative && isNative()) {
					return native.KVCNativeUpdate(inputData);
				}

				leaveNative(inputData);

				const saved = await save(inputData);
				await writeFields(inputData);
				return Object.assign(inputData, {
					KVCNoteModificationDate: uDate(saved.lastEdited),
				});
			},

			async KVCNoteDelete (inputData) {
				if (!inputData || !inputData.KVCNoteIsShared && !inputData.KVCNoteIsNative) {
					return own.KVCNoteDelete(inputData);
				}

				if (inputData.KVCNotePublicID) {
					await wrap.Public.ZDRStorageDeleteFile(KVCNote.KVCNotePublicChildPagePath(inputData));
				}

				if (inputData.KVCNoteIsNative) {
					await (isNative() && native.KVCNativeDelete(inputData));
					return inputData;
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
					delete e.KVCNoteIsNative;
					return e;
				}).concat(shared, native ? await native.KVCNativeList() : []);
			},

		};

		Object.assign(wrap.App.KVCNote, methods);

		return {

			// Report what other devices and apps change.
			KVCSharedListen (client, params) {
				native && native.KVCNativeListen(params);

				const read = async function (inputData) {
					return mod.KVCSharedNote(inputData, await readFields(inputData.id));
				};

				// What the person types while this happens is stored in a moment, and is newer.
				const resolve = async function ({ id, oldValue, newValue }) {
					const current = await notes.get(id, false);

					if (params.ParamIsSaving(id) || current && ![oldValue, newValue].some(function (e) {
						return e && e.content === current.content;
					})) {
						return;
					}

					// rs.js has kept the remote version. Put the local one back if it is newer, or
					// if the note was removed elsewhere while it was edited here.
					if (oldValue && (!newValue || oldValue.lastEdited > newValue.lastEdited)) {
						const outputData = await read(await notes.set(id, oldValue));
						return params.ParamIsSaving(id) || params.ParamUpdate(outputData);
					}

					if (newValue) {
						return params.ParamConflict(await read(newValue), oldValue && mod.KVCSharedNote(oldValue));
					}
				};

				notes.on('change', async function (event) {
					if (event.origin === 'conflict') {
						return resolve(event).catch(params.ParamError);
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
					const isElsewhere = ['remote', 'conflict'].includes(event.origin);

					if (isElsewhere && native && event.relativePath.startsWith(KVCNative.KVCNativeOwnPath(''))) {
						return native.KVCNativeDispatchOwnChange(event.relativePath).catch(params.ParamError);
					}

					if (!isElsewhere || id === event.relativePath) {
						return;
					}

					const note = await notes.get(id, false);

					if (note) {
						params.ParamUpdate(await read(note));
					}
				});
			},

			KVCSharedIsNative: isNative,

			KVCSharedCanMove (inputData) {
				return inputData.some(function (e) {
					return !e.KVCNoteIsNative && (isNative() || !e.KVCNoteIsShared);
				});
			},

			// Resolves when all changes so far are stored on this device.
			async KVCSharedIdle () {
				await (native && native.KVCNativeIdle());
			},

			// The id of a note differs between devices for a note in the format of the
			// storage. These convert the ids in settings and backups.
			async KVCSharedStoredID (inputData) {
				return isNative() ? native.KVCNativeStoredID(inputData) : inputData;
			},

			async KVCSharedLocalID (inputData) {
				return isNative() ? native.KVCNativeLocalID(inputData) : inputData;
			},

			async KVCSharedAddress (inputData) {
				return isNative() ? native.KVCNativeAddress(inputData) : undefined;
			},

			// Returns the new id of each note that moved. A note stays where it was unless
			// its copy was stored in full.
			async KVCSharedMove (dispatchStayed) {
				if (isNative()) {
					return moveNative(dispatchStayed);
				}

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
