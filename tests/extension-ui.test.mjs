/** Exercises the compiled Edge UI with a minimal DOM and message stub.
 * This is source/UI-model coverage, not installed Edge or native acceptance. */
import test from 'node:test';
import assert from 'node:assert/strict';

let serial = 0;

class Element {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.attributes = {};
        this.textContent = '';
        this.className = '';
        this.disabled = false;
    }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = [...items]; }
    setAttribute(name, value) { this.attributes[name] = value; }
    click() { if (this.tagName === 'a') this.clicked = true; else this.onclick?.(); }
}

function elements(root, predicate) {
    const found = [];
    function visit(item) {
        if (predicate(item)) found.push(item);
        for (const child of item.children ?? []) visit(child);
    }
    visit(root);
    return found;
}

async function mount(page, snapshot) {
    const priorDocument = globalThis.document;
    const priorChrome = globalThis.chrome;
    const priorCreate = URL.createObjectURL;
    const priorRevoke = URL.revokeObjectURL;
    const root = new Element('main');
    const calls = [];
    const blobs = [];
    const anchors = [];
    globalThis.document = {
        body: { dataset: { page } },
        querySelector(selector) { assert.equal(selector, '#app'); return root; },
        createElement(name) {
            const element = new Element(name);
            if (name === 'a') {
                element.click = () => { anchors.push({ href: element.href, download: element.download }); };
            }
            return element;
        },
        getElementById(id) { return elements(root, item => item.id === id)[0] ?? null; }
    };
    globalThis.chrome = {
        runtime: {
            id: 'a'.repeat(32),
            getURL: name => 'chrome-extension://' + 'a'.repeat(32) + '/' + name,
            async sendMessage(message) {
                calls.push(structuredClone(message));
                if (message.action !== 'status') throw new Error('Unexpected action: ' + message.action);
                return { ok: true, result: structuredClone(snapshot) };
            }
        }
    };
    URL.createObjectURL = blob => { blobs.push(blob); return 'blob:nobodyworld-model-' + blobs.length; };
    URL.revokeObjectURL = () => {};
    try {
        await import('../release/modules/apps/extension/src/ui.js?ui-model=' + (++serial));
        for (let i = 0; i < 100; i++) {
            if (elements(root, item => item.tagName === 'button').length) break;
            await new Promise(resolve => setImmediate(resolve));
        }
        return {
            root, blobs, anchors, calls,
            restore() {
                globalThis.document = priorDocument;
                globalThis.chrome = priorChrome;
                URL.createObjectURL = priorCreate;
                URL.revokeObjectURL = priorRevoke;
            }
        };
    } catch (error) {
        globalThis.document = priorDocument;
        globalThis.chrome = priorChrome;
        URL.createObjectURL = priorCreate;
        URL.revokeObjectURL = priorRevoke;
        throw error;
    }
}

async function exportedCopy(view) {
    const matching = elements(view.root, item => item.tagName === 'button' && item.textContent === 'Export browser JSON copy');
    assert.equal(matching.length, 1, 'one explicit export action');
    assert.equal(view.blobs.length, 0, 'no automatic downloads');
    matching[0].click();
    await Promise.resolve();
    assert.equal(view.anchors.length, 1);
    assert.equal(view.anchors[0].download, 'capture-outbox.json');
    assert.equal(view.blobs.length, 1);
    return JSON.parse(await view.blobs[0].text());
}

const source = { adapter: 'edge', pageUrl: 'https://example.com/path', title: 'Source' };
const selection = 'Get-ChildItem -LiteralPath ".\u03b1"\r\nWrite-Output "🪐 \x60 ; $var"\r\n';
const draft = {
    id: 'draft-1',
    size: 260,
    capture: {
        protocolVersion: 1, requestId: 'draft-1', captureId: 'capture-1',
        kind: 'text', content: selection, capturedAt: 1760000000000,
        source, destinationId: 'inbox', destinationRevision: 1, note: ''
    }
};
const pending = {
    id: 'pending-2',
    size: 320,
    capture: { ...draft.capture, requestId: 'pending-2', captureId: 'capture-2', content: selection + '\n# End' },
    attempts: 2, nextAttempt: 1760000001000, lastError: 'PRODUCER_CHANGED',
    blocked: true, producerId: 'previous-pairing'
};

test('drafts-only popup exports full local JSON without native or clipboard activity', async () => {
    const snapshot = { settings: { paused: false, clientId: '' }, pending: [], drafts: [draft], receipts: [] };
    const view = await mount('popup', snapshot);
    try {
        assert(elements(view.root, item => typeof item.textContent === 'string' && item.textContent.includes('1 unfinished draft')).length >= 1);
        const copy = await exportedCopy(view);
        assert.deepEqual(copy, { format: 'nobodyworld-outbox/1', pending: [], drafts: [draft] });
        assert.equal(copy.drafts[0].capture.content, selection);
        assert.deepEqual(view.calls, [{ action: 'status' }]);
        assert(elements(view.root, item => typeof item.textContent === 'string' && item.textContent.includes('cannot be imported automatically')).length >= 1);
    } finally { view.restore(); }
});

test('pending and drafts export together; blocked delivery is visible without retry', async () => {
    const snapshot = { settings: { paused: false, clientId: 'paired' }, pending: [pending], drafts: [draft], receipts: [] };
    const view = await mount('popup', snapshot);
    try {
        assert(elements(view.root, item => typeof item.textContent === 'string' && item.textContent.includes('1 pending capture blocked')).length >= 1);
        assert(elements(view.root, item => item.tagName === 'button' && item.textContent === 'Retry pending').length === 1);
        const copy = await exportedCopy(view);
        assert.deepEqual(copy, { format: 'nobodyworld-outbox/1', pending: [pending], drafts: [draft] });
        assert.equal(copy.pending[0].capture.content, selection + '\n# End');
        assert.deepEqual(view.calls, [{ action: 'status' }]);
    } finally { view.restore(); }
});

test('Settings allows draft-only export before disconnect, but never disconnects on export', async () => {
    const snapshot = { settings: { paused: false, clientId: 'paired', catalog: [], urlPolicy: 'clean', includeTitle: true }, pending: [], drafts: [draft] };
    const view = await mount('options', snapshot);
    try {
        const copy = await exportedCopy(view);
        assert.deepEqual(copy, { format: 'nobodyworld-outbox/1', pending: [], drafts: [draft] });
        assert.deepEqual(view.calls, [{ action: 'status' }]);
        assert(elements(view.root, item => item.tagName === 'button' && item.textContent === 'Disconnect this browser').length === 1);
    } finally { view.restore(); }
});

test('empty browser queue does not present a misleading export action', async () => {
    const snapshot = { settings: { paused: false, clientId: '' }, pending: [], drafts: [], receipts: [] };
    const view = await mount('popup', snapshot);
    try {
        assert.equal(elements(view.root, item => item.tagName === 'button' && item.textContent === 'Export browser JSON copy').length, 0);
        assert.deepEqual(view.calls, [{ action: 'status' }]);
    } finally { view.restore(); }
});

test('saved drafts show distinct previews and review actions without sending or downloading', async () => {
    const other = structuredClone(draft);
    other.id = 'draft-2';
    other.capture.requestId = 'draft-2';
    other.capture.captureId = 'capture-2';
    other.capture.content = 'Set-Location -LiteralPath C:\\Work\nWrite-Output "second"';
    const snapshot = { settings: { paused: false, clientId: 'paired' }, pending: [], drafts: [draft, other], receipts: [] };
    const view = await mount('popup', snapshot);
    try {
        const review = elements(view.root, item => item.tagName === 'button' && item.textContent.startsWith('Resume draft '));
        assert.deepEqual(review.map(item => item.textContent), ['Resume draft 1', 'Resume draft 2']);
        const paragraphs = elements(view.root, item => item.tagName === 'p');
        assert(paragraphs.some(item => item.textContent === selection.slice(0, 110)));
        assert(paragraphs.some(item => item.textContent === other.capture.content));
        const unsent = elements(view.root, item => item.tagName === 'small' && item.textContent === 'Saved in this browser · not sent');
        assert.equal(unsent.length, 2);
        assert.equal(view.blobs.length, 0);
        assert.equal(view.anchors.length, 0);
        assert.deepEqual(view.calls, [{ action: 'status' }]);
    } finally { view.restore(); }
});
