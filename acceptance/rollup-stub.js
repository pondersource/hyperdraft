// Builds the page at /write with the stand-in for rs.js, see rs-stub/README.md.
// It goes to its own folder, so the normal build does not change.
const path = require('path');

const page = path.join('os-app', 'open-write');
const stub = {
	name: 'rs-stub',
	resolveId (id) {
		return id === 'remotestoragejs' ? path.join(__dirname, 'rs-stub', 'index.mjs') : null;
	},
};

module.exports = require('../rollup-config.js').filter(function (config) {
	return path.dirname(config.input).endsWith(page);
}).map(function (config) {
	return Object.assign({}, config, {
		output: Object.assign({}, config.output, {
			file: path.join(__dirname, '.stub', 'ui-behaviour.js'),
		}),
		plugins: [stub].concat(config.plugins),
	});
});
