const assert = require('assert');
const RemoteStorage = require('remotestoragejs');
const { openDuringLWSRedirect } = require('../lws-redirect.js');

describe('LWS login redirect', function () {
  const callback = 'https://app.example/write/?code=abc&state=xyz';
  const original = Object.getOwnPropertyDescriptor(RemoteStorage.LWS, 'isRedirect');
  const location = Object.getOwnPropertyDescriptor(globalThis, 'document');

  // rs.js reads the callback from the page address.
  function open(Library, href, isRedirect) {
    RemoteStorage.LWS.isRedirect = () => isRedirect;
    globalThis.document = { location: { href } };
    const rs = new Library({ disableFeatures: ['IndexedDB', 'LocalStorage'] });
    const events = [];
    ['ready', 'not-connected', 'connected'].forEach(name => rs.on(name, () => events.push(name)));
    return new Promise(resolve => setTimeout(() => resolve(events), 100));
  }
  const wrapped = href => openDuringLWSRedirect(RemoteStorage, { location: { href } });

  afterEach(function () {
    Object.defineProperty(RemoteStorage.LWS, 'isRedirect', original);
    if (location) Object.defineProperty(globalThis, 'document', location);
    else delete globalThis.document;
  });

  it('is not ready without help, because rs.js waits for the login to finish', async function () {
    assert.deepStrictEqual(await open(RemoteStorage, callback, true), []);
  });
  it('becomes ready, so that the app can attach the widget that finishes the login', async function () {
    assert.deepStrictEqual(await open(wrapped(callback), callback, true), ['ready', 'not-connected']);
  });
  it('leaves other page loads to rs.js', async function () {
    const page = 'https://app.example/write/';
    assert.deepStrictEqual(await open(wrapped(page), page, false), await open(RemoteStorage, page, false));
  });
  it('does not end the wait for the callback of another storage', async function () {
    const Library = openDuringLWSRedirect(class {
      static LWS = { isRedirect: () => false };
      on() { throw new Error('must not listen'); }
    }, { location: { href: callback } });
    assert.ok(new Library());
  });
  it('keeps the static parts of rs.js that the app uses', function () {
    assert.strictEqual(wrapped(callback).Atomic, RemoteStorage.Atomic);
    assert.strictEqual(wrapped(callback).Unauthorized, RemoteStorage.Unauthorized);
  });
});
