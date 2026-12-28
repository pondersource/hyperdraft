const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');

function node(tag) {
    return {
        tag, value: '', children: [], handlers: {},
        prepend(...children) { this.children.unshift(...children); },
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        setAttribute() {},
        addEventListener(type, handler) { this.handlers[type] = handler; },
    };
}

function find(root, predicate) {
    if (predicate(root)) return root;
    for (const child of root.children) {
        const result = find(child, predicate);
        if (result) return result;
    }
}

test('follow a wiki link between saved Atomic notes', async () => {
    const source = readFileSync('atomic/hyperdraft-0.1.1.js', 'utf8');
    const {view} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    global.document = {createElement: tag => ({...node(tag), style: {}})};
    const core = 'https://atomicdata.dev/properties/';
    const entries = ['First note', 'Second note'].map((title, index) => {
        const props = {
            [core + 'name']: title,
            [core + 'parent']: 'notes',
            [core + 'isA']: ['note'],
            [core + 'description']: 'hyperdraft-note/v1:' + JSON.stringify({body: index ? 'The second page' : 'Go to [[Second note]]'})
        };
        return {subject: String(index), get: property => props[property]};
    });
    const store = {
        getData: async () => ({table: 'notes', rowClass: 'note'}),
        query: async () => entries.map(x => x.subject),
        getMany: async () => entries
    };
    const root = node('div');
    await view({root, store});
    const link = find(root, n => n.tag === 'button' && n.textContent === 'Second note');
    assert.ok(link);
    link.handlers.click();
    assert.ok(find(root, n => n.tag === 'h2' && n.textContent === 'Second note'));
    assert.equal(find(root, n => n.tag === 'h2' && n.textContent === 'First note'), undefined);
});

test('show rows typed in the table next to a damaged one', async () => {
    const source = readFileSync('atomic/hyperdraft-0.1.1.js', 'utf8');
    const { view } = await import(
        `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
    );
    global.document = { createElement: (tag) => ({ ...node(tag), style: {} }) };
    const core = 'https://atomicdata.dev/properties/';
    const row = (subject, values) => {
        const props = {
            [`${core}parent`]: 'table',
            [`${core}isA`]: ['row'],
            ...values,
        };
        return { subject, get: (key) => props[key] };
    };
    const entries = [
        row('typed', {
            [`${core}name`]: 'Typed',
            [`${core}description`]: 'Text from the table',
        }),
        row('damaged', {
            [`${core}name`]: 'Damaged',
            [`${core}description`]: 'hyperdraft-note/v1:{oops',
        }),
        row('empty', {}),
    ];
    const store = {
        getData: async () => ({ table: 'table', rowClass: 'row' }),
        query: async () => entries.map((entry) => entry.subject),
        getMany: async () => entries,
    };
    const root = node('div');
    await view({ root, store });
    const texts = [];
    const collect = (item) => {
        if (item.textContent) texts.push(item.textContent);
        for (const child of item.children) collect(child);
    };
    collect(root);
    assert.ok(texts.includes('Typed'));
    assert.ok(texts.some((text) => text.includes('Text from the table')));
    assert.ok(texts.includes('Damaged'));
    assert.ok(texts.includes('The saved data of this note cannot be read.'));
    assert.equal(texts.filter((text) => text === 'Delete note').length, 2);
});
