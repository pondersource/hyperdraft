// rs.js leaves the return from an LWS login page to the storage widget, and
// until someone finishes it, it reports neither 'connected' nor 'not-connected'.
// Without those it never becomes ready, while this app attaches the widget only
// once rs.js is ready. Release the wait here: the app then opens with its local
// notes, and the widget finishes the login like any other new connection.
export function openDuringLWSRedirect(RemoteStorage, browser = window) {
  return class extends RemoteStorage {
    constructor(...args) {
      super(...args);
      if (!RemoteStorage.LWS?.isRedirect(browser.location.href)) return;
      this.on('features-loaded', () => this.remote.stopWaitingForToken());
    }
  };
}
