const { deepEqual, equal } = require('assert');

const RemoteStorage = require('remotestoragejs');
const KVCNote = require('../KVCNote/main.js').default;
const KVCShared = require('../KVCShared/main.js').default;
const KVCTransport = require('../KVCTransport/main.js').default;
const OLSKRemoteStorage = require('OLSKRemoteStorage');
const { notesSession } = require('@pondersource/notes-module/session');
const KVCNative = require('./main.js').default;

const kPod = 'https://pod.example/';
const kAtomic = 'https://atomicdata.dev/properties/';
const kRowDate = new Date('2026-12-01T00:00:00Z');

// Enough of a Solid server for the module, with conditional requests.
const uPod = function () {
	const files = new Map();
	let version = 0;

	return {
		files,
		isOffline: false,
		writes: 0,
		async fetch (address, init = {}) {
			if (this.isOffline) {
				throw new TypeError('Failed to fetch');
			}

			const url = String(address);
			const method = init.method || 'GET';
			const headers = new Headers(init.headers);
			const file = files.get(url);

			if (method === 'GET' && url.endsWith('/')) {
				return new Response(Array.from(files.keys()).filter((e) => e.startsWith(url)).map((e) => `<> <http://www.w3.org/ns/ldp#contains> <${ e }> .`).join('\n'));
			}

			if (method === 'GET') {
				return file ? new Response(file.body, { headers: { ETag: file.etag } }) : new Response('', { status: 404 });
			}

			this.writes += 1;

			if (headers.get('If-None-Match') === '*' && file || headers.has('If-Match') && headers.get('If-Match') !== (file || {}).etag) {
				return new Response('', { status: 412 });
			}

			if (method === 'DELETE') {
				files.delete(url);
			} else {
				files.set(url, { body: init.body, etag: `"${ version += 1 }"` });
			}

			return new Response(null, { status: 204 });
		},
	};
};

const uKeep = function () {
	const accounts = new Map();

	return function (account) {
		accounts.has(account) || accounts.set(account, new Map());
		const entries = accounts.get(account);

		return {
			all: async () => structuredClone(Array.from(entries.values())),
			get: async (id) => structuredClone(entries.get(id)),
			async change (id, update) {
				const next = update(structuredClone(entries.get(id)));
				next ? entries.set(id, structuredClone(next)) : entries.delete(id);
				return structuredClone(next);
			},
		};
	};
};

const uClient = function (pod, ...backend) {
	const listeners = {};

	return {
		backend: backend.length ? backend[0] : 'solid',
		connected: true,
		solid: {
			getPodURL: () => kPod,
			getSession: () => ({ info: { isLoggedIn: true }, fetch: pod.fetch.bind(pod) }),
		},
		on: (type, callback) => (listeners[type] = listeners[type] || []).push(callback),
		removeEventListener () {},
		emit: (type) => (listeners[type] || []).forEach((e) => e()),
	};
};

// Enough of the store of Atomic for the module.
const uRows = function () {
	const rows = new Map();
	let count = 0;

	const uResource = function (subject, values) {
		return {
			subject,
			get: (property) => values[property],
			set: async (property, value) => values[property] = value,
			remove: (property) => delete values[property],
			async save () {
				rows.set(subject, Object.assign({
					[kAtomic + 'createdAt']: kRowDate.getTime(),
				}, values));
				return 'persisted';
			},
			destroy: async () => rows.delete(subject),
		};
	};

	return {
		rows,
		notes: () => Array.from(rows.values()).filter((e) => kAtomic + 'description' in e),
		async getResource (subject) {
			if (!rows.has(subject)) {
				throw Object.assign(new Error('Not found'), { type: 'NotFound' });
			}

			return uResource(subject, Object.assign({}, rows.get(subject)));
		},
		newResource: async ({ parent, isA, propVals }) => uResource('did:ad:' + (count += 1), Object.assign({
			[kAtomic + 'parent']: parent,
			[kAtomic + 'isA']: isA,
		}, propVals)),
		query: async ({ property, value }) => Array.from(rows).filter(([, e]) => [e[property]].flat().includes(value)).map(([e]) => e),
	};
};

const uLocal = function (data = {}) {
	return {
		getItem: (key) => key in data ? data[key] : null,
		setItem: (key, value) => data[key] = value,
		removeItem: (key) => delete data[key],
	};
};

describe('KVCNative', function test_KVCNative() {

	const sessions = [];
	const devices = [];

	// The own folder of each device is synced by remoteStorage, which these tests copy.
	const uDevice = async function (pod, client = uClient(pod)) {
		const wrap = await require('zerodatawrap').ZDRWrap({
			ZDRParamLibrary: class extends RemoteStorage {
				constructor (config) {
					super(config);
					KVCShared.KVCSharedClaim(this);
				}
			},
			ZDRParamScopes: [{
				ZDRScopeKey: 'App',
				ZDRScopeDirectory: 'wikiavec',
				ZDRScopeSchemas: [KVCNote, KVCTransport],
			}, {
				ZDRScopeKey: 'Public',
				ZDRScopeDirectory: 'wikiavec',
				ZDRScopeIsPublic: true,
			}],
			_ZDRParamDispatchJSONPostParse: OLSKRemoteStorage.OLSKRemoteStoragePostJSONParse,
		});
		const outputData = {
			client,
			wrap,
			events: [],
			busy: new Set(),
			keepFor: uKeep(),
			storage: uLocal(),
			own: Object.assign({}, wrap.App.KVCNote),
			notes: wrap.ZDRStorageClient().documents.notes,
			attach () {
				outputData.shared = KVCShared.KVCSharedAttach(Object.assign(wrap, {
					App: Object.assign({}, wrap.App, { KVCNote: Object.assign({}, outputData.own) }),
				}), outputData.notes, function (options) {
					sessions.push(outputData.session = notesSession(client, Object.assign({
						keepFor: outputData.keepFor,
						storage: outputData.storage,
					}, options)));
					return outputData.session;
				});
				outputData.App = wrap.App.KVCNote;
				outputData.shared.KVCSharedListen({ on () {} }, {
					ParamCreate: (e) => outputData.events.push(['create', e]),
					ParamUpdate: (e) => outputData.events.push(['update', e]),
					ParamDelete: (e) => outputData.events.push(['delete', e]),
					ParamError: (e) => outputData.events.push(['error', e]),
					ParamIsBusy: (e) => outputData.busy.has(e),
				});
				return outputData.session.ready;
			},
			async sync () {
				await outputData.shared.KVCSharedIdle();
				await outputData.session.sync();
				// The state of a sent note moves after the session reported the sync.
				await new Promise((resolve) => setTimeout(resolve, 20));
				await outputData.shared.KVCSharedIdle();
			},
			bodies: async () => (await outputData.App.KVCNoteList()).map((e) => e.KVCNoteBody).sort(),
			paths: () => wrap.App.ZDRStoragePathsRecursive(''),
		};
		devices.push(outputData);
		await wrap.App.ZDRStorageDeleteFolderRecursive('');
		await outputData.attach();
		await outputData.App.KVCNoteList();
		return outputData;
	};

	const uCopyState = async function (from, to) {
		for (const path of (await from.paths()).filter((e) => e.includes('kvc_native/'))) {
			await to.wrap.App.ZDRStorageWriteObject(path.replace(/^\//, ''), await from.wrap.App.ZDRStorageReadObject(path));
		}
	};

	afterEach(function () {
		sessions.splice(0).forEach((e) => e.close());
		devices.splice(0).forEach((e) => e.busy.clear());
	});

	it('stores a new note in the format of the storage', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa\nbravo' });

		equal(KVCNote.KVCNoteErrors(item), null);
		equal(item.KVCNoteIsNative, true);
		equal(/^\w+$/.test(item.KVCNoteID), true);
		deepEqual(await device.App.KVCNoteList(), [item]);
		deepEqual(await device.own.KVCNoteList(), []);
		deepEqual(await device.notes.getAll(false), {});

		await device.sync();
		equal(pod.files.size, 1);
		equal(Array.from(pod.files.values())[0].body.includes('alfa\\nbravo'), true);
		deepEqual(await device.App.KVCNoteList(), [item]);
		deepEqual(device.events, []);
	});

	it('uses the shared folder on a storage without a format of its own', async function() {
		const pod = uPod();
		const device = await uDevice(pod, uClient(pod, 'dropbox'));
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });

		equal(item.KVCNoteIsShared, true);
		equal(item.KVCNoteIsNative, undefined);
		equal(device.shared.KVCSharedIsNative(), false);
		equal(pod.files.size, 0);
	});

	it('keeps notes of both folders where they are', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		await device.own.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await device.notes.create({ id: 'bravo', content: 'bravo' });

		for (const item of await device.App.KVCNoteList()) {
			item.KVCNoteBody += ' edited';
			await device.App.KVCNoteUpdate(item);
		}

		deepEqual((await device.own.KVCNoteList()).map((e) => e.KVCNoteBody), ['alfa edited']);
		equal((await device.notes.get('bravo', false)).content, 'bravo edited');
		await device.sync();
		equal(pod.files.size, 0);
	});

	it('writes, reopens and syncs without a connection', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		pod.isOffline = true;
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });

		for (const e of ['alfa b', 'alfa br', 'alfa bravo']) {
			item.KVCNoteBody = e;
			await device.App.KVCNoteUpdate(item);
		}

		await device.App.KVCNoteUpdate(Object.assign(item, { KVCNoteIsArchived: true }));
		await device.sync();
		equal(pod.files.size, 0);

		device.session.close();
		await device.attach();
		deepEqual(await device.App.KVCNoteList(), [item]);

		pod.isOffline = false;
		await device.sync();
		equal(pod.files.size, 1);
		equal(pod.writes, 1);
		deepEqual(await device.App.KVCNoteList(), [item]);

		// Another device finds the state too.
		const other = await uDevice(pod);
		await uCopyState(device, other);
		await other.sync();
		const [found] = await other.App.KVCNoteList();
		equal(found.KVCNoteBody, 'alfa bravo');
		equal(found.KVCNoteIsArchived, true);
		equal((await device.paths()).length, 1);
	});

	it('keeps the published state, and an id for the home page that every device knows', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		pod.isOffline = true;
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await device.App.KVCNoteMarkPublic(item);
		await device.sync();
		pod.isOffline = false;
		await device.sync();

		const stored = await device.shared.KVCSharedStoredID(item.KVCNoteID);
		equal(stored === item.KVCNoteID, false);
		equal(await device.shared.KVCSharedLocalID(stored), item.KVCNoteID);

		const other = await uDevice(pod);
		await uCopyState(device, other);
		const [found] = await other.App.KVCNoteList();
		equal(found.KVCNoteID, stored);
		equal(KVCNote.KVCNoteIsMarkedPublic(found), true);
		equal(found.KVCNotePublicID, item.KVCNotePublicID);
	});

	it('reports what another device changes', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		const other = await uDevice(pod);
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await device.sync();
		await other.sync();
		deepEqual(other.events.map(([type, e]) => [type, e.KVCNoteBody]), [['create', 'alfa']]);

		const [found] = await other.App.KVCNoteList();
		found.KVCNoteBody = 'bravo';
		await other.App.KVCNoteUpdate(found);
		await other.sync();
		await device.sync();
		deepEqual(device.events.map(([type, e]) => [type, e.KVCNoteID, e.KVCNoteBody]), [['update', item.KVCNoteID, 'bravo']]);

		await other.App.KVCNoteDelete(found);
		await other.sync();
		await device.sync();
		deepEqual(device.events.slice(1).map(([type, e]) => [type, e.KVCNoteID]), [['delete', item.KVCNoteID]]);
	});

	it('reports the notes of a storage that is connected after the start', async function() {
		const pod = uPod();
		const other = await uDevice(pod);
		await other.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await other.sync();

		const client = uClient(pod, undefined);
		const device = await uDevice(pod, client);
		deepEqual(await device.bodies(), []);
		client.backend = 'solid';
		client.emit('connected');
		await new Promise((resolve) => setTimeout(resolve, 50));
		await device.shared.KVCSharedIdle();
		deepEqual(device.events.map(([type, e]) => [type, e.KVCNoteBody]), [['create', 'alfa']]);
	});

	it('does not replace the text while the person types, and keeps both versions', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		const other = await uDevice(pod);
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await device.sync();
		await other.sync();

		const [found] = await other.App.KVCNoteList();
		found.KVCNoteBody = 'alfa elsewhere';
		await other.App.KVCNoteUpdate(found);
		await other.sync();

		device.busy.add(item.KVCNoteID);
		await device.sync();
		deepEqual(device.events, []);

		item.KVCNoteBody = 'alfa here';
		await device.App.KVCNoteUpdate(item);
		await device.sync();
		deepEqual(device.events.map(([type, e]) => [type, e.KVCNoteBody]), [['create', 'alfa elsewhere']]);
		deepEqual(await device.bodies(), ['alfa elsewhere', 'alfa here']);
		equal(pod.files.size, 2);
	});

	it('leaves the page to the version that has it after a change in two places', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		const other = await uDevice(pod);
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await device.App.KVCNoteMarkPublic(item);
		await device.sync();
		await other.sync();

		const [found] = await other.App.KVCNoteList();
		found.KVCNoteBody = 'alfa elsewhere';
		await other.App.KVCNoteUpdate(found);
		await other.sync();
		item.KVCNoteBody = 'alfa here';
		await device.App.KVCNoteUpdate(item);
		await device.sync();

		const items = await device.App.KVCNoteList();
		deepEqual(items.map((e) => [e.KVCNoteBody, !!e.KVCNoteIsPublic]).sort(), [['alfa elsewhere', true], ['alfa here', false]]);

		// The app may still hold the older state.
		item.KVCNoteBody = 'alfa here again';
		await device.App.KVCNoteUpdate(item);
		deepEqual((await device.App.KVCNoteList()).map((e) => [e.KVCNoteBody, !!e.KVCNoteIsPublic]).sort(), [['alfa elsewhere', true], ['alfa here again', false]]);
	});

	it('keeps what is written in a note that was deleted elsewhere', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await device.sync();
		device.busy.add(item.KVCNoteID);
		pod.files.clear();
		await device.sync();

		item.KVCNoteBody = 'bravo';
		await device.App.KVCNoteUpdate(item);
		await device.sync();
		deepEqual(await device.App.KVCNoteList(), [item]);
		equal(pod.files.size, 1);
	});

	it('deletes a note with its state, also if a save was waiting', async function() {
		const pod = uPod();
		const device = await uDevice(pod);
		const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa', KVCNoteIsArchived: true });
		await device.sync();
		await device.App.KVCNoteDelete(item);
		await device.App.KVCNoteUpdate(item);
		await device.sync();

		equal(pod.files.size, 0);
		deepEqual(await device.App.KVCNoteList(), []);
		deepEqual(await device.paths(), []);
	});

	context('backup', function () {

		const uBackup = async function (device) {
			return JSON.parse(JSON.stringify(device.wrap.App.KVCTransport.KVCTransportExport({
				KVCNote: await device.App.KVCNoteList(),
			})));
		};
		const uRestore = async function (device, inputData) {
			await Promise.all(OLSKRemoteStorage.OLSKRemoteStoragePostJSONParse(JSON.parse(JSON.stringify(inputData))).KVCNote.map(device.App.KVCNoteCreate));
		};

		it('restores deleted notes once', async function() {
			const pod = uPod();
			const device = await uDevice(pod);
			const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa', KVCNoteIsArchived: true });
			await device.App.KVCNoteCreate({ KVCNoteBody: 'bravo' });
			await device.sync();
			const backup = await uBackup(device);
			await device.App.KVCNoteDelete(item);
			await device.sync();

			await uRestore(device, backup);
			await uRestore(device, backup);
			await device.sync();
			deepEqual(await device.bodies(), ['alfa', 'bravo']);
			equal(pod.files.size, 2);
			const restored = (await device.App.KVCNoteList()).find((e) => e.KVCNoteBody === 'alfa');
			equal(restored.KVCNoteIsArchived, true);
			deepEqual(restored.KVCNoteCreationDate, item.KVCNoteCreationDate);
		});

		it('restores on a storage without a format of its own', async function() {
			const pod = uPod();
			const device = await uDevice(pod);
			await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa', KVCNoteIsArchived: true });
			const backup = await uBackup(device);

			const other = await uDevice(pod, uClient(pod, 'dropbox'));
			await uRestore(other, backup);
			await uRestore(other, backup);
			const [found, ...rest] = await other.App.KVCNoteList();
			deepEqual(rest, []);
			equal(found.KVCNoteIsShared, true);
			equal(found.KVCNoteIsNative, undefined);
			equal(found.KVCNoteIsArchived, true);
		});

	});

	context('move', function () {

		it('moves notes of both folders with their dates and state', async function() {
			const pod = uPod();
			const device = await uDevice(pod);
			const item = await device.own.KVCNoteCreate({
				KVCNoteBody: 'alfa',
				KVCNoteCreationDate: new Date('2020-01-01T00:00:00Z'),
				KVCNoteModificationDate: new Date('2021-01-01T00:00:00Z'),
				KVCNoteIsArchived: true,
			});
			await device.notes.set('bravo', { title: 'bravo', content: 'bravo', lastEdited: 5, cursorPos: 2 });
			equal(device.shared.KVCSharedCanMove(await device.App.KVCNoteList()), true);

			const stayed = [];
			const moved = await device.shared.KVCSharedMove((e) => stayed.push(e));
			deepEqual(stayed, []);
			equal(pod.files.size, 2);
			deepEqual(await device.own.KVCNoteList(), []);
			deepEqual(await device.notes.getAll(false), {});

			const items = await device.App.KVCNoteList();
			equal(device.shared.KVCSharedCanMove(items), false);
			const found = items.find((e) => e.KVCNoteBody === 'alfa');
			equal(moved[item.KVCNoteID], found.KVCNoteID);
			equal(found.KVCNoteIsArchived, true);
			deepEqual(found.KVCNoteCreationDate, item.KVCNoteCreationDate);
			deepEqual(found.KVCNoteModificationDate, item.KVCNoteModificationDate);

			// The person was still typing in it.
			item.KVCNoteBody = 'alfa more';
			await device.App.KVCNoteUpdate(item);
			deepEqual(await device.bodies(), ['alfa more', 'bravo']);
			deepEqual(await device.own.KVCNoteList(), []);
		});

		it('leaves a note that would lose something', async function() {
			const pod = uPod();
			const device = await uDevice(pod);
			await device.notes.set('alfa', { title: 'alfa', content: 'alfa', lastEdited: 5, public: 'https://example.com/shared/bravo' });

			const stayed = [];
			deepEqual(await device.shared.KVCSharedMove((...e) => stayed.push(e)), {});
			deepEqual(stayed.map(([item, error]) => [item.KVCNoteID, error.lost]), [['alfa', ['public']]]);
			equal((await device.notes.get('alfa', false)).public, 'https://example.com/shared/bravo');
			equal(pod.files.size, 0);
			deepEqual(await device.bodies(), ['alfa']);
		});

		it('leaves everything without a connection', async function() {
			const pod = uPod();
			const device = await uDevice(pod);
			await device.own.KVCNoteCreate({ KVCNoteBody: 'alfa' });
			pod.isOffline = true;

			const stayed = [];
			deepEqual(await device.shared.KVCSharedMove((e) => stayed.push(e)), {});
			equal(stayed.length, 1);
			deepEqual(await device.bodies(), ['alfa']);
			equal((await device.own.KVCNoteList()).length, 1);
		});

	});

	context('Atomic', function () {

		const kCreated = new Date('2020-01-01T10:00:00Z');
		const kEdited = new Date('2021-01-01T00:00:00Z');

		const uAtomic = function (store) {
			return Object.assign(uClient(null, 'atomic'), {
				atomic: {
					getNativeConnection: async () => ({ backend: 'atomic', store, parent: 'did:ad:drive' }),
				},
			});
		};
		const uState = async function (device) {
			return Promise.all((await device.paths()).filter((e) => e.includes('kvc_native/')).map((e) => device.wrap.App.ZDRStorageReadObject(e)));
		};
		// A note as it was saved when Atomic rows did not get the date.
		const uEarlier = async function (store, device) {
			const row = await store.newResource({
				parent: 'did:ad:table',
				isA: ['https://atomicdata.dev/classes/Article'],
				propVals: { [kAtomic + 'name']: 'alfa', [kAtomic + 'description']: 'alfa' },
			});
			await row.save();
			await device.wrap.App.ZDRStorageWriteObject(KVCNative.KVCNativeOwnPath(await KVCNative.KVCNativeKey(row.subject)), {
				KVCNoteCreationDate: kCreated,
				KVCNoteModificationDate: kEdited,
			});
			await device.sync();
			return row.subject;
		};

		it('stores the creation date in the row and only the edit date apart', async function() {
			const store = uRows();
			const device = await uDevice(null, uAtomic(store));
			const item = await device.App.KVCNoteCreate({ KVCNoteBody: 'alfa', KVCNoteCreationDate: kCreated });
			await device.sync();

			deepEqual(store.notes().map((e) => e[kAtomic + 'createdAt']), [kCreated.getTime()]);
			deepEqual(await uState(device), [{ KVCNoteModificationDate: item.KVCNoteModificationDate }]);
			deepEqual(await device.App.KVCNoteList(), [item]);

			item.KVCNoteBody = 'alfa bravo';
			await device.App.KVCNoteUpdate(item);
			await device.sync();
			deepEqual(store.notes().map((e) => e[kAtomic + 'createdAt']), [kCreated.getTime()]);

			// Another device needs nothing else for the creation date.
			const other = await uDevice(null, uAtomic(store));
			deepEqual((await other.App.KVCNoteList()).map((e) => e.KVCNoteCreationDate), [kCreated]);
		});

		it('keeps showing the date that was stored apart earlier', async function() {
			const store = uRows();
			const device = await uDevice(null, uAtomic(store));
			await uEarlier(store, device);
			const [item] = await device.App.KVCNoteList();
			deepEqual([item.KVCNoteCreationDate, item.KVCNoteModificationDate], [kCreated, kEdited]);

			item.KVCNoteBody = 'alfa bravo';
			await device.App.KVCNoteUpdate(Object.assign(item, { KVCNoteIsArchived: true }));
			await device.sync();
			deepEqual((await uState(device)).map((e) => e.KVCNoteCreationDate), [kCreated]);

			const other = await uDevice(null, uAtomic(store));
			await uCopyState(device, other);
			deepEqual(await other.App.KVCNoteList(), [Object.assign(item, {
				KVCNoteID: (await other.App.KVCNoteList())[0].KVCNoteID,
			})]);
		});

		it('keeps the state and an earlier date when the note was deleted elsewhere and changed here', async function() {
			const store = uRows();
			const device = await uDevice(null, uAtomic(store));
			const subject = await uEarlier(store, device);
			const [item] = await device.App.KVCNoteList();
			await device.App.KVCNoteUpdate(Object.assign(item, { KVCNoteIsArchived: true }));
			store.rows.delete(subject);

			item.KVCNoteBody = 'alfa bravo';
			await device.App.KVCNoteUpdate(item);
			await device.sync();
			equal(store.notes().length, 1);

			device.session.close();
			await device.attach();
			deepEqual((await device.App.KVCNoteList()).map((e) => [e.KVCNoteBody, e.KVCNoteCreationDate, e.KVCNoteIsArchived]), [['alfa bravo', kCreated, true]]);
		});

		it('keeps an earlier date in both versions after a change in two places', async function() {
			const store = uRows();
			const device = await uDevice(null, uAtomic(store));
			const subject = await uEarlier(store, device);
			const [item] = await device.App.KVCNoteList();
			device.busy.add(item.KVCNoteID);
			store.rows.get(subject)[kAtomic + 'description'] = 'alfa elsewhere';
			await device.sync();

			item.KVCNoteBody = 'alfa here';
			await device.App.KVCNoteUpdate(item);
			await device.sync();
			deepEqual((await device.App.KVCNoteList()).map((e) => [e.KVCNoteBody, e.KVCNoteCreationDate]).sort(), [['alfa elsewhere', kCreated], ['alfa here', kCreated]]);
		});

		it('moves notes with a date in another notation of the same time', async function() {
			const store = uRows();
			const device = await uDevice(null, uAtomic(store));
			await device.own.KVCNoteCreate({ KVCNoteBody: 'alfa', KVCNoteCreationDate: kCreated, KVCNoteModificationDate: kEdited });
			await device.notes.set('bravo', { title: 'bravo', content: 'bravo', created: '2020-01-01T12:00:00+02:00', lastEdited: kEdited.getTime() });
			await device.notes.set('charlie', { title: 'charlie', content: 'charlie', created: '2020-01-01T10:00:00Z', lastEdited: kEdited.getTime() });

			const stayed = [];
			await device.shared.KVCSharedMove((...e) => stayed.push(e));
			deepEqual(stayed, []);
			deepEqual(await device.own.KVCNoteList(), []);
			deepEqual(await device.notes.getAll(false), {});
			deepEqual(store.notes().map((e) => e[kAtomic + 'createdAt']), Array(3).fill(kCreated.getTime()));
			deepEqual(await uState(device), Array(3).fill({ KVCNoteModificationDate: kEdited }));
			deepEqual((await device.App.KVCNoteList()).map((e) => [e.KVCNoteCreationDate, e.KVCNoteModificationDate]), Array(3).fill([kCreated, kEdited]));
		});

	});

});
