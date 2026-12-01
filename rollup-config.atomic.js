const fs = require('node:fs');
const path = require('node:path');

// Resuse the hosted editor's Svelte compiler, localization, and SVG handling.
const config = require('./rollup-config').find(entry => entry.input.endsWith('/open-write/rollup-start.js'));
if (!config) throw new Error('Could not find the Hyperdraft editor build');

const distribution = path.join(__dirname, 'os-app');
const external = path.join(distribution, '_shared/__external');
const launchlet = path.join(external, 'launchlet/__compiled');
const renderAssets = [
  path.join(external, 'normalize.css/normalize.css'),
  path.join(external, 'OLSKDecor/ui-style.css'),
  path.join(external, 'codemirror/lib/codemirror.css'),
  path.join(external, 'codemirror/addon/dialog/dialog.css'),
  path.join(launchlet, 'launchlet.css'),
  path.join(distribution, '_shared/common/ui-style.css'),
  path.join(distribution, 'open-write/ui-editor-theme.css'),
];

// These imports are only used by the standalone connection flow. Fail if that
// flow is invoked here, and keep SDKs, provider OAuth and widget bytes out of
// the redistributable iframe artifact.
const absent = new Set(['remotestorage-widget', 'remotestoragejs', 'zerodatawrap']);
const atomicAssets = {
  name: 'hyperdraft-atomic-assets',
  resolveId(id) {
    if (id === 'hyperdraft:launchlet' || absent.has(id)) return '\0' + id;
    if (id.endsWith('/storage-providers.js') || id.endsWith('/provider-redirects.js')) return '\0hyperdraft:providers';
  },
  load(id) {
    if (id === '\0hyperdraft:launchlet') {
      return fs.readFileSync(path.join(launchlet, 'launchlet.js'), 'utf8') + '\nexport default Launchlet;';
    }
    if (id === '\0hyperdraft:providers') return 'export const storageApiKeys = {}; export function configureProviderRedirects() {}';
    if (id[0] === '\0' && absent.has(id.slice(1))) {
      return 'export default function standaloneOnly() { throw new Error("This is an Atomic Drive view"); }';
    }
  },
};

function atomicCSS(value) {
  // The original stylesheets use system fonts and SVG component imports. Fail
  // the build if a future stylesheet adds an asset the strict frame cannot load.
  const clean = value.replace(/\/\*# sourceMappingURL=.*?\*\//g, '');
  const urls = Array.from(clean.matchAll(/url\(\s*(['"]?)([^)]+?)\1\s*\)/gi), match => match[2]);
  if (/@import\s/i.test(clean) || urls.some(url => !/^(data:|#)/i.test(url))) {
    throw new Error('Inline additional Hyperdraft stylesheet assets in the Atomic build.');
  }
  return clean;
}

module.exports = {
  ...config,
  input: path.join(__dirname, 'atomic/entry.mjs'),
  output: {
    format: 'es',
    inlineDynamicImports: true,
    file: path.join(__dirname, 'atomic/hyperdraft-0.2.0.js'),
    banner: `/*! Hyperdraft, copyright (2020) Rosano Coutinho. Ponder Source modified this version for Atomic Drive.\n${fs.readFileSync(path.join(__dirname, 'LICENSE.md'), 'utf8').replaceAll('*/', '* /')}\n*/`,
  },
  plugins: [atomicAssets, ...config.plugins, {
    name: 'hyperdraft-inline-styles',
    generateBundle(_options, bundle) {
      const css = bundle['ui-style.css'];
      if (css?.type !== 'asset') throw new Error('Hyperdraft did not emit its component stylesheet');
      const assets = renderAssets.map(file => atomicCSS(fs.readFileSync(file, 'utf8')));
      // Match the source page's order, with the original component CSS just
      // before its editor theme. The iframe root fills the hosted viewport.
      assets.splice(-1, 0, atomicCSS(css.source));
      const styles = assets.join('\n') + '\n.hyperdraft-atomic-root { display: contents; }';
      delete bundle['ui-style.css'];
      delete bundle['ui-style.css.map'];
      const chunk = Object.values(bundle).find(item => item.type === 'chunk');
      if (!chunk?.code.includes('__HYPERDRAFT_ATOMIC_STYLES__')) {
        throw new Error('Could not inline the Hyperdraft stylesheet into the Atomic view');
      }
      chunk.code = chunk.code.replace('__HYPERDRAFT_ATOMIC_STYLES__', () => JSON.stringify(styles));
    },
  }],
};
