const { deepEqual, equal, rejects } = require('assert');
const { ulid } = require('ulid');

const RemoteStorage = require('remotestoragejs');
const KVCNote = require('../KVCNote/main.js').default;
const KVCTransport = require('../KVCTransport/main.js').default;
const OLSKRemoteStorage = require('OLSKRemoteStorage');
const mod = require('./main.js').default;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const uStorage = function (inputData = {}) {
	return {
		getItem: (key) => key in inputData ? inputData[key] : null,
		setItem: (key, value) => inputData[key] = value,
		removeItem: (key) => delete inputData[key],
	};
};

describe('KVCSharedIsEnabled', function test_KVCSharedIsEnabled() {

	it('is on for a new person and stays on after connecting', function() {
		const storage = uStorage();
		equal(mod.KVCSharedIsEnabled(storage), true);

		storage.setItem('remotestorage:backend', 'remotestorage');
		storage.setItem('remotestorage:wireclient', '{"token":"alfa"}');
		equal(mod.KVCSharedIsEnabled(storage), true);
	});

	it('is off for a connection that has no permission until it is turned on', function() {
		const storage = uStorage({
			'remotestorage:backend': 'remotestorage',
			'remotestorage:wireclient': '{"token":"alfa"}',
		});
		equal(mod.KVCSharedIsEnabled(storage), false);

		mod.KVCSharedEnable(storage);
		equal(mod.KVCSharedIsEnabled(storage), true);
	});

	it('is off after opening a login link', function() {
		const storage = uStorage();
		equal(mod.KVCSharedIsEnabled(storage), true);
		equal(mod.KVCSharedIsEnabled(storage, '#remotestorage=alfa@example.com&access_token=bravo'), false);

		storage.setItem('remotestorage:backend', 'remotestorage');
		storage.setItem('remotestorage:wireclient', '{"token":"bravo"}');
		equal(mod.KVCSharedIsEnabled(storage), false);
	});

	it('is on for a connection to another provider', function() {
		equal(mod.KVCSharedIsEnabled(uStorage({
			'remotestorage:backend': 'dropbox',
		})), true);
	});

});

describe('KVCSharedID', function test_KVCSharedID() {

	it('returns the same uuid for the same note', function() {
		const item = ulid();
		equal(uuid.test(mod.KVCSharedID(item)), true);
		equal(mod.KVCSharedID(item), mod.KVCSharedID(item));
		equal(mod.KVCSharedID(item) === mod.KVCSharedID(ulid()), false);
	});

	it('returns undefined if not ulid', function() {
		equal(mod.KVCSharedID('0.123'), undefined);
	});

});

describe('KVCSharedAttach', function test_KVCSharedAttach() {

	const _mod = {};

	beforeEach(async function () {
		_mod.wrap = await require('zerodatawrap').ZDRWrap({
			ZDRParamLibrary: class extends RemoteStorage {
				constructor (config) {
					super(config);
					mod.KVCSharedClaim(this);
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
		await _mod.wrap.App.ZDRStorageDeleteFolderRecursive('');
		_mod.notes = _mod.wrap.ZDRStorageClient().documents.notes;
		_mod.own = Object.assign({}, _mod.wrap.App.KVCNote);
		_mod.shared = mod.KVCSharedAttach(_mod.wrap, _mod.notes);
		_mod.App = _mod.wrap.App.KVCNote;
	});

	it('stores a new note where other apps find it', async function() {
		const item = await _mod.App.KVCNoteCreate({
			KVCNoteBody: 'alfa\nbravo',
		});
		equal(KVCNote.KVCNoteErrors(item), null);
		equal(uuid.test(item.KVCNoteID), true);

		const note = await _mod.notes.get(item.KVCNoteID, false);
		equal(note.title, 'alfa');
		equal(note.content, 'alfa\nbravo');
		equal(note.mimeType, 'text/markdown');
		deepEqual(await _mod.own.KVCNoteList(), []);
		deepEqual(await _mod.App.KVCNoteList(), [item]);
	});

	it('edits a note of Litewrite and keeps its fields', async function() {
		await _mod.notes.set('alfa', {
			title: 'bravo',
			content: 'bravo',
			lastEdited: 5,
			public: 'https://example.com/shared/charlie',
			cursorPos: 2,
		});

		const [item] = await _mod.App.KVCNoteList();
		equal(KVCNote.KVCNoteErrors(item), null);
		item.KVCNoteBody = 'delta';
		await _mod.App.KVCNoteUpdate(item);

		const note = await _mod.notes.get('alfa', false);
		equal(note.content, 'delta');
		equal(note.title, 'delta');
		equal(note.public, 'https://example.com/shared/charlie');
		equal(note.lastEdited > 5, true);
		equal(item.KVCNoteModificationDate.getTime(), note.lastEdited);
	});

	it('keeps own state apart, also when another app rewrites the note', async function() {
		const item = await _mod.App.KVCNoteCreate({
			KVCNoteBody: 'alfa',
		});
		const before = await _mod.notes.get(item.KVCNoteID, false);
		await _mod.App.KVCNoteMarkPublic(item);
		await _mod.App.KVCNoteUpdate(Object.assign(item, {
			KVCNoteIsArchived: true,
		}));
		deepEqual(await _mod.notes.get(item.KVCNoteID, false), before);

		await _mod.notes.set(item.KVCNoteID, {
			title: 'bravo',
			content: 'bravo',
			lastEdited: Date.now(),
		});

		const [listed] = await _mod.App.KVCNoteList();
		equal(listed.KVCNoteBody, 'bravo');
		equal(listed.KVCNoteIsArchived, true);
		equal(KVCNote.KVCNoteIsMarkedPublic(listed), true);
		equal(listed.KVCNotePublicID, item.KVCNotePublicID);

		await _mod.App.KVCNoteMarkNotPublic(listed);
		equal((await _mod.App.KVCNoteList())[0].KVCNoteIsPublic, undefined);
	});

	it('leaves notes in the own folder alone', async function() {
		const item = await _mod.own.KVCNoteCreate({
			KVCNoteBody: 'alfa',
		});
		const [listed] = await _mod.App.KVCNoteList();
		listed.KVCNoteBody = 'bravo';
		await _mod.App.KVCNoteUpdate(listed);
		equal((await _mod.own.KVCNoteList())[0].KVCNoteBody, 'bravo');
		deepEqual(await _mod.notes.getAll(false), {});

		await _mod.App.KVCNoteDelete(item);
		deepEqual(await _mod.App.KVCNoteList(), []);
	});

	it('deletes a note and what was stored with it', async function() {
		const item = await _mod.App.KVCNoteCreate({
			KVCNoteBody: 'alfa',
			KVCNoteIsArchived: true,
		});
		equal((await _mod.wrap.App.ZDRStoragePathsRecursive('')).length, 1);

		await _mod.App.KVCNoteDelete(item);
		deepEqual(await _mod.wrap.App.ZDRStoragePathsRecursive(''), []);
		deepEqual(await _mod.notes.getAll(false), {});
	});

	it('restores a backup to the folder each note came from', async function() {
		await _mod.own.KVCNoteCreate({ KVCNoteBody: 'alfa' });
		await _mod.App.KVCNoteCreate({ KVCNoteBody: 'bravo' });

		const backup = JSON.parse(JSON.stringify(_mod.wrap.App.KVCTransport.KVCTransportExport({
			KVCNote: await _mod.App.KVCNoteList(),
		})));
		await Promise.all((await _mod.App.KVCNoteList()).map(_mod.App.KVCNoteDelete));
		await _mod.wrap.App.KVCTransport.KVCTransportImport(OLSKRemoteStorage.OLSKRemoteStoragePostJSONParse(backup));

		deepEqual((await _mod.own.KVCNoteList()).map((e) => e.KVCNoteBody), ['alfa']);
		deepEqual(Object.values(await _mod.notes.getAll(false)).map((e) => e.content), ['bravo']);
	});

	context('move', function () {

		it('moves notes with their dates and state', async function() {
			const item = await _mod.own.KVCNoteCreate({
				KVCNoteBody: 'alfa',
				KVCNoteCreationDate: new Date('2020-01-01T00:00:00Z'),
				KVCNoteModificationDate: new Date('2021-01-01T00:00:00Z'),
				KVCNoteIsArchived: true,
			});
			deepEqual(await _mod.shared.KVCSharedMove(), {
				[item.KVCNoteID]: mod.KVCSharedID(item.KVCNoteID),
			});

			deepEqual(await _mod.own.KVCNoteList(), []);
			const [moved] = await _mod.App.KVCNoteList();
			equal(moved.KVCNoteBody, 'alfa');
			equal(moved.KVCNoteIsArchived, true);
			deepEqual(moved.KVCNoteCreationDate, item.KVCNoteCreationDate);
			deepEqual(moved.KVCNoteModificationDate, item.KVCNoteModificationDate);
		});

		it('keeps both versions if the copy was edited after an interrupted move', async function() {
			const item = await _mod.own.KVCNoteCreate({ KVCNoteBody: 'alfa' });
			await _mod.notes.create({ id: mod.KVCSharedID(item.KVCNoteID), content: 'bravo' });

			deepEqual(await _mod.shared.KVCSharedMove(), {});
			deepEqual((await _mod.App.KVCNoteList()).map((e) => e.KVCNoteBody).sort(), ['alfa', 'bravo']);
		});

	});

	context('conflict', function () {

		const local = { title: 'alfa', content: 'alfa', lastEdited: 5 };
		const remote = { title: 'bravo', content: 'bravo', lastEdited: 9 };

		// rs.js stores the remote version before it sends the event.
		const uConflict = async function (oldValue, newValue, params) {
			const outputData = [];
			let dispatch;

			_mod.notes.on = (type, callback) => dispatch = callback;
			_mod.shared.KVCSharedListen({ on () {} }, Object.assign({
				ParamCreate: (e) => outputData.push(['create', e.KVCNoteBody]),
				ParamUpdate: (e) => outputData.push(['update', e.KVCNoteBody]),
				ParamConflict: (e, mine) => outputData.push(['conflict', e.KVCNoteBody, mine && mine.KVCNoteBody]),
				ParamError: (e) => outputData.push(['error', e.message]),
				ParamIsSaving: () => false,
			}, params));

			await dispatch({ id: 'charlie', origin: 'conflict', oldValue, newValue });

			return outputData;
		};

		it('gives both versions if the other one is newer', async function() {
			await _mod.notes.set('charlie', remote);
			deepEqual(await uConflict(local, remote), [['conflict', 'bravo', 'alfa']]);
			equal((await _mod.notes.get('charlie', false)).content, 'bravo');
		});

		it('gives a note that was discarded here', async function() {
			await _mod.notes.set('charlie', remote);
			deepEqual(await uConflict(undefined, remote), [['conflict', 'bravo', undefined]]);
		});

		it('stores a newer note again', async function() {
			const item = Object.assign({}, local, { lastEdited: 10 });
			await _mod.notes.set('charlie', remote);
			deepEqual(await uConflict(item, remote), [['update', 'alfa']]);
			equal((await _mod.notes.get('charlie', false)).content, 'alfa');
		});

		it('stores a note again that was discarded elsewhere', async function() {
			deepEqual(await uConflict(local, undefined), [['update', 'alfa']]);
			equal((await _mod.notes.get('charlie', false)).content, 'alfa');
		});

		it('leaves the note to a person who is typing', async function() {
			await _mod.notes.set('charlie', remote);
			deepEqual(await uConflict(Object.assign({}, local, { lastEdited: 10 }), remote, {
				ParamIsSaving: () => true,
			}), []);
			equal((await _mod.notes.get('charlie', false)).content, 'bravo');
		});

		it('leaves a note that was stored again since', async function() {
			await _mod.notes.set('charlie', Object.assign({}, remote, { content: 'delta' }));
			deepEqual(await uConflict(local, remote), []);
			equal((await _mod.notes.get('charlie', false)).content, 'delta');
		});

	});

	it('rejects invalid input', async function() {
		await rejects(_mod.App.KVCNoteCreate(null), /KVCErrorInputNotValid/);
		await rejects(_mod.App.KVCNoteCreate({}), /KVCErrorInputNotValid/);
		await rejects(_mod.App.KVCNoteUpdate({ KVCNoteIsShared: true }), /KVCErrorInputNotValid/);
	});

});
