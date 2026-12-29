import { titleOf } from '@pondersource/notes-module';
import { notesSession } from '@pondersource/notes-module/session';

// Notes in the format that the connected storage has for notes itself: Solid, LWS,
// NextGraph and Atomic. Such a note has `KVCNoteIsNative` in memory. The module
// keeps a copy of these notes on the device, so none of this needs a connection,
// except KVCNativeAdopt.
//
// A note made here has no address until it was sent, while other devices only
// know its address. `KVCNoteID` is a hash of the id on this device and does not
// change while the app is open. What is stored for other devices to find uses a
// hash of the address, see KVCNativeStoredID.

const kOwnFields = ['KVCNoteIsArchived', 'KVCNoteIsPublic', 'KVCNotePublishDate', 'KVCNotePublicID'];
const kPublicFields = kOwnFields.slice(1);
const kUntitled = 'Untitled';

const uDate = function (...values) {
	return values.map(function (e) {
		return new Date(e);
	}).find(function (e) {
		return !Number.isNaN(e.getTime());
	}) || new Date(0);
};

const mod = {

	KVCNativeOwnPath (inputData) {
		return `kvc_native/${ inputData }`;
	},

	// Addresses hold characters that a path or file name can not have.
	async KVCNativeKey (inputData) {
		return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(inputData)))).map(function (e) {
			return e.toString(16).padStart(2, '0');
		}).join('').slice(0, 32);
	},

	KVCNativeSession (inputData) {
		return function (options) {
			return notesSession(inputData, options);
		};
	},

	KVCNativeRecord (inputData) {
		return {
			title: titleOf(inputData.KVCNoteBody),
			content: inputData.KVCNoteBody,
			mimeType: 'text/markdown',
			created: uDate(inputData.KVCNoteCreationDate, Date.now()).toISOString(),
			lastEdited: uDate(inputData.KVCNoteModificationDate, Date.now()).getTime(),
		};
	},

	KVCNativeAttach (wrap, openSession) {
		const ids = new Map(); // KVCNoteID to id on this device
		const keys = new Map(); // id on this device to KVCNoteID
		const addresses = new Map(); // KVCNoteID to the address as last seen
		const shown = new Map(); // KVCNoteID to what the app has
		const removed = new Set(); // KVCNoteID of notes that the app deleted
		const waiting = new Set(); // KVCNoteID of notes with own state and no address yet
		const lost = new Set(); // pages that went with the other version of a note
		const adopted = new Set(); // ids that KVCNativeAdopt returned
		const created = new Map(); // KVCNoteID to the date in the own state, see uRead

		let session, params, previous, isListed = false, last = Promise.resolve();

		const fail = function (inputData) {
			params && params.ParamError && params.ParamError(inputData);
		};

		// One at a time, so that each step sees the result of the one before.
		const inOrder = function (inputData) {
			const result = last.then(inputData);
			last = result.catch(function () {});
			return result;
		};

		session = openSession({
			onChange (event) {
				if (event.origin === 'device') {
					return;
				}

				report(event.id);

				// This note was edited in two places. The version that was made here is
				// a new note now, and what Hyperdraft stored belongs to the other one.
				if (event.id.startsWith('other:')) {
					addresses.forEach(function (value, key) {
						if (event.id === 'other:' + value) {
							report(ids.get(key));
						}
					});
				}
			},
			onStatus (inputData) {
				const current = session && session.current;

				// Changes from before an earlier disconnect are there again.
				if (current && current !== previous && isListed) {
					current.list().then(function (items) {
						items.forEach(function (e) {
							report(e.id);
						});
					}).catch(fail);
				}

				previous = current;

				if (current && !inputData.syncing) {
					inOrder(uSettle).catch(fail);
				}

				params && params.ParamStatus && params.ParamStatus(inputData);
			},
		});

		previous = session.current;

		// Atomic has no place for the date of the last edit.
		const isAtomic = function () {
			return session.backend === 'atomic';
		};

		const uFields = function (inputData) {
			return Object.fromEntries(kOwnFields.concat(isAtomic() ? ['KVCNoteModificationDate'] : []).filter(function (e) {
				return inputData[e];
			}).map(function (e) {
				return [e, inputData[e]];
			}));
		};

		const uIdentify = async function (inputData) {
			if (!keys.has(inputData.id)) {
				const key = await mod.KVCNativeKey(inputData.id);
				keys.set(inputData.id, key);
				ids.set(key, inputData.id);
			}

			return keys.get(inputData.id);
		};

		const uEntries = async function () {
			const items = session.current ? await session.current.list() : [];
			await Promise.all(items.map(uIdentify));
			return items;
		};

		const uEntry = async function (inputData) {
			return (await uEntries()).find(function (e) {
				return keys.get(e.id) === inputData && ids.get(inputData) === e.id;
			});
		};

		const uPaths = async function (inputData) {
			return {
				device: mod.KVCNativeOwnPath(await mod.KVCNativeKey('device:' + inputData.id)),
				shared: inputData.nativeId && mod.KVCNativeOwnPath(await mod.KVCNativeKey(inputData.nativeId)),
			};
		};

		const uReadState = async function (inputData) {
			const paths = await uPaths(inputData);
			const shared = paths.shared && await wrap.App.ZDRStorageReadObject(paths.shared);

			if (shared) {
				return shared;
			}

			const device = await wrap.App.ZDRStorageReadObject(paths.device);

			// The note was sent since, so from now on other devices can use this.
			if (device && paths.shared) {
				await wrap.App.ZDRStorageWriteObject(paths.shared, device);
				await wrap.App.ZDRStorageDeleteFile(paths.device);
			}

			if (device && !paths.shared) {
				waiting.add(keys.get(inputData.id));
			}

			return device || {};
		};

		const uRead = async function (inputData) {
			const outputData = await uReadState(inputData);

			// Before Atomic rows got the creation date of the note, it was kept here. Such
			// a row has the date on which it was made itself.
			if (isAtomic() && outputData.KVCNoteCreationDate) {
				created.set(keys.get(inputData.id), outputData.KVCNoteCreationDate);
			}

			return outputData;
		};

		const uWrite = async function (entry, inputData) {
			const fields = uFields(inputData);
			const stored = await uRead(entry);
			const KVCNoteCreationDate = created.get(keys.get(entry.id));

			if (JSON.stringify(uFields(stored)) === JSON.stringify(fields) && (stored.KVCNoteCreationDate || !KVCNoteCreationDate)) {
				return;
			}

			if (KVCNoteCreationDate) {
				Object.assign(fields, { KVCNoteCreationDate });
			}

			const paths = await uPaths(entry);
			const path = paths.shared || paths.device;

			if (!paths.shared) {
				waiting.add(await uIdentify(entry));
			}

			return Object.keys(fields).length ? wrap.App.ZDRStorageWriteObject(path, fields) : wrap.App.ZDRStorageDeleteFile(path);
		};

		// Whether the address that the app knows belongs to another version now.
		const uIsSplit = function (items, entry) {
			const address = addresses.get(keys.get(entry.id));

			return !!address && address !== entry.nativeId && items.some(function (e) {
				return e.nativeId === address;
			});
		};

		const uPage = function (inputData) {
			return `${ inputData.KVCNoteID } ${ inputData.KVCNotePublicID }`;
		};

		const uAddress = function (entry) {
			const key = keys.get(entry.id);

			entry.nativeId ? addresses.set(key, entry.nativeId) : addresses.delete(key);
		};

		// The note may have got an address since the app saw it.
		const uReaddress = async function (items, entry) {
			const key = keys.get(entry.id);

			if (!entry.nativeId || entry.nativeId === addresses.get(key) || !shown.has(key) || uIsSplit(items, entry)) {
				return;
			}

			if (waiting.has(key)) {
				await uRead(entry);
				waiting.delete(key);
			}

			// It was deleted elsewhere and changed here, and got a new address.
			if (addresses.has(key)) {
				await uWrite(entry, shown.get(key).item);
			}

			uAddress(entry);
		};

		const uSettle = async function () {
			const items = await uEntries();

			for (const entry of items) {
				await uReaddress(items, entry);
			}
		};

		const uNote = function (entry, fields) {
			const KVCNoteCreationDate = uDate(created.get(keys.get(entry.id)), entry.record.created, fields.KVCNoteCreationDate, entry.record.lastEdited);

			return Object.assign({
				KVCNoteID: keys.get(entry.id),
				KVCNoteBody: entry.record.content,
				KVCNoteCreationDate,
				KVCNoteModificationDate: uDate(entry.record.lastEdited, fields.KVCNoteModificationDate, KVCNoteCreationDate),
			}, Object.fromEntries(kOwnFields.filter(function (e) {
				return fields[e];
			}).map(function (e) {
				return [e, fields[e]];
			})), {
				KVCNoteIsNative: true,
			});
		};

		const uMark = function (inputData) {
			return JSON.stringify([inputData.KVCNoteBody].concat(kOwnFields.map(function (e) {
				return inputData[e] || null;
			})));
		};

		const uShown = function (entry, inputData) {
			shown.set(inputData.KVCNoteID, {
				content: inputData.KVCNoteBody,
				mark: uMark(inputData),
				item: Object.assign({}, inputData),
			});
			uAddress(entry);

			return inputData;
		};

		// Tell the app about a note, unless it has all of this already.
		const report = function (id) {
			return inOrder(async function () {
				const items = await uEntries();
				const entry = items.find(function (e) {
					return e.id === id;
				});
				const key = keys.get(id) || await mod.KVCNativeKey(id);

				// This reads what is stored under the address, so that has to be there.
				entry && await uReaddress(items, entry);

				const item = entry && uNote(entry, await uRead(entry));

				if (entry && shown.has(key) && uIsSplit(items, entry)) {
					lost.add(uPage(shown.get(key).item));
				}

				if (!params || !isListed || (!entry && ids.get(key) !== id)) {
					return;
				}

				if (item ? shown.has(key) && shown.get(key).mark === uMark(item) : !shown.has(key)) {
					entry && uAddress(entry);
					return;
				}

				// The text does not change under the person who is typing it. If they
				// go on, KVCNativeUpdate keeps both versions.
				if (params.ParamIsBusy && params.ParamIsBusy(key)) {
					setTimeout(function () {
						report(id);
					}, 1000);
					return;
				}

				if (!item) {
					shown.delete(key);
					return params.ParamDelete({ KVCNoteID: key });
				}

				removed.delete(key);

				const dispatch = shown.has(key) ? params.ParamUpdate : params.ParamCreate;
				dispatch(uShown(entry, item));
			}).catch(fail);
		};

		const uCreate = async function (record) {
			const id = await session.current.create(record);
			const entry = { id, record };
			await uIdentify(entry);
			return entry;
		};

		return {

			KVCNativeIsOpen () {
				return !!session.current;
			},

			KVCNativeListen (inputData) {
				params = inputData;
			},

			KVCNativeIdle () {
				return inOrder(function () {});
			},

			KVCNativeClose () {
				session.close();
			},

			// What to store for a note in a place that other devices read.
			async KVCNativeStoredID (inputData) {
				const entry = await uEntry(inputData);

				return entry && entry.id.startsWith('new:') && entry.nativeId ? mod.KVCNativeKey(entry.nativeId) : inputData;
			},

			async KVCNativeLocalID (inputData) {
				for (const entry of await uEntries()) {
					if (entry.nativeId && await mod.KVCNativeKey(entry.nativeId) === inputData) {
						return keys.get(entry.id);
					}
				}

				return inputData;
			},

			async KVCNativeAddress (inputData) {
				return (await uEntry(inputData) || {}).nativeId;
			},

			KVCNativeList () {
				return inOrder(async function () {
					const outputData = [];

					for (const entry of await uEntries()) {
						outputData.push(uShown(entry, uNote(entry, await uRead(entry))));
					}

					isListed = true;
					return outputData;
				});
			},

			// With an id this restores a backup, and a note that is still there is used again.
			KVCNativeCreate (inputData) {
				return inOrder(async function () {
					const record = mod.KVCNativeRecord(inputData);
					let entry;

					if (inputData.KVCNoteID) {
						for (const e of await uEntries()) {
							if (keys.get(e.id) === inputData.KVCNoteID || e.nativeId && await mod.KVCNativeKey(e.nativeId) === inputData.KVCNoteID) {
								entry = e;
							}
						}

						entry = entry || (await uEntries()).find(function (e) {
							return e.record.content === record.content && e.record.created === record.created;
						});
					}

					if (!entry) {
						entry = await uCreate(record);
					} else if (entry.record.content !== record.content) {
						await session.current.update(entry.id, {
							content: record.content,
							title: record.title,
							lastEdited: Date.now(),
						});
						entry = await uEntry(keys.get(entry.id));
					}

					await uWrite(entry, Object.assign({}, inputData, {
						KVCNoteModificationDate: uDate(record.lastEdited),
					}));

					return Object.assign(inputData, uShown(entry, uNote(entry, inputData)));
				});
			},

			KVCNativeUpdate (inputData) {
				const content = inputData.KVCNoteBody;
				const key = inputData.KVCNoteID;

				return inOrder(async function () {
					// A save that was still waiting does not bring back a deleted note.
					if (removed.has(key)) {
						return inputData;
					}

					const items = await uEntries();
					let entry = items.find(function (e) {
						return e.id === ids.get(key);
					});

					// It was deleted elsewhere while the person was writing here.
					if (!entry) {
						entry = await uCreate(mod.KVCNativeRecord(Object.assign({}, inputData, {
							KVCNoteModificationDate: new Date(),
						})));
						keys.set(entry.id, key);
						ids.set(key, entry.id);
					}

					// The page and the own state belong to the version with the old address.
					if (lost.has(uPage(inputData)) || uIsSplit(items, entry)) {
						kPublicFields.forEach(function (e) {
							delete inputData[e];
						});
					}

					if (entry.record.content !== content) {
						// Another version came in that the person has not seen.
						if (shown.has(key) && shown.get(key).content !== entry.record.content) {
							report((await uCreate(Object.assign({}, entry.record, created.has(key) ? {
								created: uDate(created.get(key)).toISOString(),
							} : {}))).id);
						}

						const { title } = entry.record;
						const changes = {
							content,
							lastEdited: Date.now(),
						};

						// A title that another app stored apart from the text stays.
						if (!title || title === kUntitled || title === titleOf(entry.record.content)) {
							changes.title = titleOf(content);
						}

						entry = Object.assign({}, entry, {
							record: await session.current.update(entry.id, changes),
						});
					}

					// `inputData` is what the person edits, so its text may be newer than `content`.
					const { KVCNoteModificationDate } = uNote(entry, inputData);
					Object.assign(inputData, { KVCNoteModificationDate });
					await uWrite(entry, inputData);
					uShown(entry, Object.assign({}, inputData, { KVCNoteBody: content }));
					return inputData;
				});
			},

			KVCNativeDelete (inputData) {
				return inOrder(async function () {
					const entry = await uEntry(inputData.KVCNoteID);

					removed.add(inputData.KVCNoteID);
					shown.delete(inputData.KVCNoteID);

					if (!entry) {
						return;
					}

					await session.current.delete(entry.id);

					for (const path of Object.values(await uPaths(entry))) {
						if (path && await wrap.App.ZDRStorageReadObject(path)) {
							await wrap.App.ZDRStorageDeleteFile(path);
						}
					}
				});
			},

			// Store a note from elsewhere and return its id. This rejects if any of it would
			// be lost, and then there is no copy. Only delete the original after it resolved.
			KVCNativeAdopt (inputData, record) {
				return inOrder(async function () {
					const before = await uEntries();
					const id = await session.current.adopt(record, {
						except: isAtomic() ? ['lastEdited'] : [],
					});
					const entry = (await uEntries()).find(function (e) {
						return e.id === id;
					});
					const fields = JSON.stringify(uFields(inputData));
					const stored = JSON.stringify(uFields(await uRead(entry)));

					// An earlier attempt made it, or there is another note with the same text.
					// Two notes with a different state do not become one.
					if (stored !== fields && (stored !== '{}' || adopted.has(id) && before.some(function (e) {
						return e.id === id;
					}))) {
						throw new Error('KVCErrorNoteExists');
					}

					adopted.add(id);
					await uWrite(entry, inputData);

					return keys.get(id);
				});
			},

			// Something in Hyperdraft's own folder changed on another device.
			async KVCNativeDispatchOwnChange (inputData) {
				for (const entry of await uEntries()) {
					if ((await uPaths(entry)).shared === inputData) {
						report(entry.id);
					}
				}
			},

		};
	},

};

export default mod;
