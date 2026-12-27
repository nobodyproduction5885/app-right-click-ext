import { HOST, INBOX, VERSION, ContractError, makeCapture, validateCapture, validateDestination, validateReceipt, redactUrl, parseReply, record, type Capture, type Destination, type RpcRequest } from '../../../packages/protocol/src/index.js';
import * as outbox from './outbox.js';
export interface Settings {
    paused: boolean;
    urlPolicy: 'none' | 'origin' | 'clean' | 'full';
    includeTitle: boolean;
    token: string;
    clientId: string;
    catalog: Destination[];
    connectionRevision: number;
}
const defaults: Settings = { paused: false, urlPolicy: 'clean', includeTitle: true, token: '', clientId: '', catalog: [INBOX], connectionRevision: 0 };
async function settings(): Promise<Settings> { const s = await chrome.storage.local.get('settings'); return { ...defaults, ...(record(s.settings) ? s.settings : {}) } as Settings; }
async function saveSettings(value: Settings): Promise<void> { await chrome.storage.local.set({ settings: value }); }
// Serialize control-state read/modify/write and the start of a handoff, not the
// native round trip. Pause/disconnect remain responsive to an in-flight request.
let controls: Promise<void> = Promise.resolve();
function controlled<T>(operation: () => Promise<T>): Promise<T> {
    const result = controls.then(operation);
    controls = result.then(() => undefined, () => undefined);
    return result;
}
function updateSettings(edit: (current: Settings) => Settings): Promise<Settings> {
    return controlled(async () => {
        const next = edit(await settings());
        await saveSettings(next);
        return next;
    });
}
function sameConnection(a: Settings, b: Settings): boolean {
    return a.token === b.token && a.clientId === b.clientId && a.connectionRevision === b.connectionRevision;
}
async function native(op: string, args: Record<string, unknown>, s: Settings): Promise<unknown> { const msg: RpcRequest = { v: VERSION, id: crypto.randomUUID(), op, args, token: s.token }; return parseReply(await chrome.runtime.sendNativeMessage(HOST, msg), msg.id); }
function code(e: unknown): string { return e instanceof ContractError ? e.code : 'UNAVAILABLE'; }
async function badge(error?: string): Promise<void> {
    const rows = await outbox.listPending();
    const drafts = await outbox.listDrafts();
    const s = await settings();
    await chrome.action.setBadgeText({ text: error ? '!' : s.paused ? 'II' : rows.length ? String(rows.length) : drafts.length ? 'D' : '' });
    await chrome.action.setBadgeBackgroundColor({ color: error ? '#a13f35' : '#325e56' });
    await chrome.action.setTitle({ title: error ? `NobodyWorld: ${error}. Open the extension for details.` : rows.length ? `${rows.length} pending capture${rows.length === 1 ? '' : 's'}; ${drafts.length} draft${drafts.length === 1 ? '' : 's'} saved for later` : drafts.length ? `${drafts.length} draft${drafts.length === 1 ? '' : 's'} saved for later; none sent` : 'NobodyWorld Capture — quiet, local capture' });
}
let draining: Promise<void> | null = null;
export function drain(): Promise<void> {
    if (draining)
        return draining;
    draining = (async () => {
        for (const candidate of await outbox.listPending()) {
            try {
                const attempt = await controlled(async () => {
                    const s = await settings();
                    if (s.paused || !s.token || !s.clientId)
                        return null;
                    // Reload inside the control boundary: an enumerated item may
                    // have been discarded, blocked or rebound since the loop began.
                    const item = await outbox.prepareAttempt(candidate.id, s.clientId);
                    if (!item)
                        return { skipped: true as const };
                    const response = native('submit', { capture: item.capture }, s);
                    void response.catch(() => undefined);
                    return { skipped: false as const, item, response, name: s.catalog.find(d => d.id === item.capture.destinationId)?.name ?? 'Destination' };
                });
                if (attempt === null)
                    break;
                if (attempt.skipped)
                    continue;
                const receipt = validateReceipt(await attempt.response, attempt.item.capture);
                await outbox.acknowledge(attempt.item, receipt, attempt.name);
            }
            catch (e) {
                await outbox.fail(candidate, code(e));
                if (['UNAVAILABLE', 'UNAUTHORIZED', 'PAUSED', 'REVOKED'].includes(code(e)))
                    break;
            }
        }
        await badge();
    })().finally(() => { draining = null; });
    return draining;
}
async function menus(): Promise<void> {
    const s = await settings();
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({ id: 'nw', title: 'NobodyWorld', contexts: ['selection', 'link'] });
    chrome.contextMenus.create({ id: 'inbox', parentId: 'nw', title: 'Save to Inbox', contexts: ['selection', 'link'] });
    chrome.contextMenus.create({ id: 'later', parentId: 'nw', title: 'Save selection for later', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'send', parentId: 'nw', title: 'Send to', contexts: ['selection', 'link'] });
    for (const d of s.catalog.filter(d => d.pinned && d.enabled && d.id !== 'inbox').sort((a, b) => a.position - b.position).slice(0, 5))
        chrome.contextMenus.create({ id: `dest:${d.id}:${d.revision}`, parentId: 'send', title: d.name, contexts: [...(d.accepts.includes('text') ? ['selection'] : []), ...(d.accepts.includes('link') ? ['link'] : [])] });
    chrome.contextMenus.create({ id: 'choose', parentId: 'send', title: 'Choose destination…', contexts: ['selection', 'link'] });
    chrome.contextMenus.create({ id: 'note', parentId: 'nw', title: 'Capture with note…', contexts: ['selection', 'link'] });
}
async function refresh(): Promise<void> {
    const s = await settings();
    if (!s.token)
        return;
    const result = await native('catalog', {}, s);
    if (!Array.isArray(result) || result.length > 250)
        throw new ContractError('BAD_CATALOG', 'Invalid destination catalog.');
    const catalog = result.map(validateDestination);
    if (!catalog.some(d => d.id === 'inbox'))
        throw new ContractError('BAD_CATALOG', 'Inbox is missing.');
    await updateSettings(current => {
        if (!sameConnection(s, current))
            throw new ContractError('CONNECTION_CHANGED', 'Connection changed while refreshing. The old catalog was not applied.');
        return { ...current, catalog };
    });
    await menus();
}
async function click(info: chrome.ClickInfo, tab?: chrome.Tab): Promise<void> {
    try {
        if (tab?.incognito)
            throw new ContractError('PRIVATE', 'Private-window capture is disabled.');
        const s = await settings();
        let destination = INBOX;
        const action = String(info.menuItemId);
        if (action.startsWith('dest:')) {
            const split = action.lastIndexOf(':');
            const id = action.slice(5, split);
            const rev = Number(action.slice(split + 1));
            destination = s.catalog.find(d => d.id === id && d.revision === rev) ?? INBOX;
            if (destination.id === 'inbox')
                throw new ContractError('DESTINATION_CHANGED', 'Refresh destinations before trying this shortcut again.');
        }
        // A right-click on linked text can provide both fields. Preserve the actual href
        // rather than silently converting a link capture into selected-link-label text.
        // The explicit selection-only draft action must not turn selected code
        // on a hyperlink into the href. Ordinary link captures stay link-first.
        const link = action !== 'later' && Boolean(info.linkUrl);
        const content = link ? info.linkUrl! : info.selectionText ?? '';
        const source: Capture['source'] = { adapter: 'edge' };
        for (const k of ['pageUrl', 'frameUrl', 'linkUrl'] as const) {
            const value = redactUrl(info[k], s.urlPolicy);
            if (value)
                source[k] = value;
        }
        if (s.includeTitle && tab?.title)
            source.title = new TextDecoder().decode(new TextEncoder().encode(tab.title).slice(0, 1000));
        const capture = makeCapture(content, destination, source, link ? 'link' : 'text');
        if (!destination.accepts.includes(capture.kind))
            throw new ContractError('INVALID', 'This destination does not accept the selected content type. Choose another destination.');
        if (action === 'choose' || action === 'note') {
            const draftId = await outbox.saveDraft(capture);
            await badge();
            await chrome.windows.create({ url: chrome.runtime.getURL(`editor.html?draft=${encodeURIComponent(draftId)}`), type: 'popup', width: 540, height: 660, focused: true });
        }
        else if (action === 'later') {
            // Save only: no editor, native send, retry or destination launch.
            await outbox.saveDraft(capture);
            await badge();
        }
        else {
            await outbox.enqueue(capture);
            await badge();
            void drain();
        }
        await chrome.storage.local.remove('lastError');
    }
    catch (e) {
        await chrome.storage.local.set({ lastError: { code: code(e), message: e instanceof Error ? e.message : 'Capture failed.', at: Date.now() } });
        await badge(code(e));
    }
}
async function handle(message: unknown): Promise<unknown> {
    if (!record(message) || typeof message.action !== 'string')
        throw new ContractError('INVALID', 'Invalid extension request.');
    const s = await settings();
    switch (message.action) {
        case 'status': return { settings: { ...s, token: undefined }, pending: await outbox.listPending(), drafts: await outbox.listDrafts(), receipts: await outbox.listReceipts(), ...(await chrome.storage.local.get('lastError')) };
        case 'configure': {
            const next = await updateSettings(current => {
                const value = { ...current };
                if (typeof message.paused === 'boolean')
                    value.paused = message.paused;
                if (['none', 'origin', 'clean', 'full'].includes(String(message.urlPolicy)))
                    value.urlPolicy = message.urlPolicy as Settings['urlPolicy'];
                if (typeof message.includeTitle === 'boolean')
                    value.includeTitle = message.includeTitle;
                return value;
            });
            await badge();
            if (!next.paused)
                void drain();
            return { saved: true };
        }
        case 'pair': {
            if (typeof message.code !== 'string' || message.code.length > 128)
                throw new ContractError('INVALID', 'Enter the pairing code from the companion.');
            const started = await updateSettings(current => ({ ...current, connectionRevision: current.connectionRevision + 1 }));
            const result = await native('pair', { code: message.code, clientName: 'Edge capture', instanceId: await instanceId() }, started);
            if (!record(result) || typeof result.token !== 'string' || !/^[a-f0-9]{64}$/.test(result.token) || typeof result.clientId !== 'string')
                throw new ContractError('BAD_REPLY', 'Invalid pairing result.');
            const token = result.token, clientId = result.clientId;
            await updateSettings(current => {
                if (!sameConnection(started, current))
                    throw new ContractError('CONNECTION_CHANGED', 'Connection changed during pairing. The late credential was not installed.');
                return { ...current, token, clientId, connectionRevision: current.connectionRevision + 1 };
            });
            await refresh();
            void drain();
            return { paired: true };
        }
        case 'disconnect':
            await updateSettings(current => ({ ...defaults, urlPolicy: current.urlPolicy, includeTitle: current.includeTitle, paused: true, connectionRevision: current.connectionRevision + 1 }));
            await menus();
            await badge();
            return { disconnected: true };
        case 'refresh':
            await refresh();
            return { refreshed: true };
        case 'retry':
            await controlled(() => outbox.retryAll());
            await drain();
            return { retried: true };
        case 'open': return native('open_inbox', {}, s);
        case 'discard':
            if (typeof message.id !== 'string' || !['pending', 'drafts'].includes(String(message.kind)) || message.confirm !== true)
                throw new ContractError('INVALID', 'Explicit discard confirmation is required.');
            await controlled(() => outbox.discard(message.id as string, message.kind as 'pending' | 'drafts'));
            await badge();
            return { discarded: true };
        case 'draft':
            if (typeof message.id !== 'string')
                throw new ContractError('INVALID', 'Invalid draft.');
            return await outbox.getDraft(message.id) ?? null;
        case 'commit': {
            if (typeof message.id !== 'string')
                throw new ContractError('INVALID', 'Invalid draft.');
            const d = await outbox.getDraft(message.id);
            if (!d)
                throw new ContractError('NOT_FOUND', 'Draft is no longer available.');
            const dest = s.catalog.find(x => x.id === message.destinationId && x.enabled && x.revision === message.destinationRevision);
            if (!dest)
                throw new ContractError('DESTINATION_CHANGED', 'The displayed destination changed. Close and reopen this draft to review the current target.');
            const capture = validateCapture({ ...d.capture, destinationId: dest.id, destinationRevision: dest.revision, note: message.note });
            if (!dest.accepts.includes(capture.kind))
                throw new ContractError('INVALID', 'Choose a destination that accepts this content type.');
            await outbox.enqueue(capture, d.id);
            await badge();
            void drain();
            return { saved: true };
        }
        default: throw new ContractError('FORBIDDEN', 'Unknown extension action.');
    }
}
async function instanceId(): Promise<string> {
    const existing = await chrome.storage.local.get('instanceId');
    if (typeof existing.instanceId === 'string')
        return existing.instanceId;
    const id = crypto.randomUUID();
    await chrome.storage.local.set({ instanceId: id });
    return id;
}
async function startup(): Promise<void> {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    if (!await chrome.alarms.get('retry'))
        await chrome.alarms.create('retry', { periodInMinutes: 1 });
    await menus();
    void refresh().catch(() => { });
    await drain();
}
chrome.contextMenus.onClicked.addListener((info, tab) => { void click(info, tab); });
chrome.runtime.onInstalled.addListener(() => { void startup().catch(() => badge('STORAGE')); });
chrome.runtime.onStartup.addListener(() => { void startup().catch(() => badge('STORAGE')); });
chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === 'retry')
        void drain().catch(() => badge('STORAGE'));
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) {
        respond({ ok: false, error: 'Untrusted caller.' });
        return false;
    }
    void handle(message).then(result => respond({ ok: true, result }), error => respond({ ok: false, error: error instanceof Error ? error.message : 'Request failed.' }));
    return true;
});
void chrome.alarms.get('retry').then(a => {
    if (!a)
        return chrome.alarms.create('retry', { periodInMinutes: 1 });
    return undefined;
}).catch(() => { });
