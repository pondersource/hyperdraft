import CodeMirror from 'codemirror';
import 'codemirror/addon/edit/continuelist.js';
import 'codemirror/addon/mode/overlay.js';
import 'codemirror/mode/markdown/markdown.js';
import 'codemirror/mode/gfm/gfm.js';
import 'codemirror/addon/search/search.js';
import 'codemirror/addon/search/searchcursor.js';
import 'codemirror/addon/search/jump-to-line.js';
import 'codemirror/addon/dialog/dialog.js';
import 'codemirror/keymap/sublime.js';
import JSZip from 'jszip';
import Launchlet from 'hyperdraft:launchlet';
import Hyperdraft from '../os-app/open-write/main.svelte';

// The standalone site sets these layout globals before mounting the same
// Svelte components. The app frame has its own global object and locale.
const languages = ['en', 'fr', 'es', 'pt'];
const origin = 'https://hyperdraft.pondersource.com';
const pages = { KVCWriteRoute: 'write', KVCGuideRoute: 'guide', WKCServiceWorkerRoute: 'sw.js' };

function localConfirm(title) {
  const dialog = document.createElement('dialog');
  const form = document.createElement('form');
  const label = document.createElement('p');
  label.textContent = title;
  form.append(label);
  for (const [value, text] of [['cancel', 'Cancel'], ['confirm', 'Confirm']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.addEventListener('click', () => dialog.close(value));
    button.textContent = text;
    form.append(button);
  }
  dialog.append(form);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'confirm');
    }, { once: true });
    dialog.showModal();
  });
}

export async function view({ root, store }) {
  const preferences = await store.ui?.getPreferences?.().catch(() => undefined);
  const defaultLanguage = navigator.language?.split('-')[0];
  let language = [preferences?.language, defaultLanguage, 'en'].find(value => languages.includes(value));
  let component;

  window.CodeMirror = CodeMirror;
  window.JSZip = JSZip;
  window.Launchlet = Launchlet;
  window.OLSKCanonical = (route, options) => {
    const locale = options?.OLSKRoutingLanguage ?? language;
    const localized = locale === 'en' ? '' : `${locale}/`;
    return new URL(`${localized}${pages[route] ?? ''}/`, origin).href;
  };
  window.OLSKPublicConstants = key => ({
    OLSKSharedPageCurrentLanguage: language,
    OLSKSharedPageLanguagesAvailable: languages,
    OLSKSharedActiveRouteConstant: 'KVCWriteRoute',
  })[key];

  const style = document.createElement('style');
  // Inlined by the Rollup config from the existing stylesheet asset pipeline.
  style.textContent = __HYPERDRAFT_ATOMIC_STYLES__;
  const target = document.createElement('div');
  target.className = 'hyperdraft-atomic-root';
  root.replaceChildren(style, target);

  function report(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (store.ui?.toast) void store.ui.toast(message, { kind: 'error' }).catch(() => {});
    root.querySelector('[data-hyperdraft-error]')?.remove();
    const status = document.createElement('p');
    status.dataset.hyperdraftError = '';
    status.setAttribute('role', 'alert');
    status.textContent = message;
    root.prepend(status);
  }

  const host = {
    store,
    report,
    async confirm(title) {
      if (store.ui?.confirm) return store.ui.confirm({ title, danger: true });
      return localConfirm(title);
    },
    async openExternal(url) {
      if (!store.ui?.openExternal || !/^https?:\/\//i.test(url)) {
        report(`Open this link in your browser: ${url}`);
        return;
      }
      await store.ui.openExternal(url).catch(report);
    },
    async download(blob, name) {
      if (!store.ui?.download) {
        report('The Atomic host does not currently support exporting files from this app.');
        return;
      }
      await store.ui.download(blob, name).catch(report);
    },
    async setLanguage(next) {
      if (!languages.includes(next) || next === language) return;
      language = next;
      await store.ui?.setPreference?.('language', next).catch(report);
      mount();
    },
  };

  root.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (link?.target === '_blank' && /^https?:\/\//i.test(link.href)) {
      event.preventDefault();
      void host.openExternal(link.href);
    }
  });

  function mount() {
    component?.$destroy();
    component = new Hyperdraft({ target, context: new Map([['hyperdraft:atomic-host', host]]) });
  }
  mount();
}
