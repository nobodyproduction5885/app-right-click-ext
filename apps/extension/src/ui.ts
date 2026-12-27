import { record, destinationPath, type Destination } from '../../../packages/protocol/src/index.js';
const root = document.querySelector<HTMLElement>('#app')!;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
    const x = document.createElement(tag);
    x.textContent = text;
    if (cls)
        x.className = cls;
    return x;
}
async function call(action: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const res = await chrome.runtime.sendMessage({ action, ...args });
    if (!record(res) || res.ok !== true)
        throw new Error(record(res) ? String(res.error ?? 'Request failed.') : 'Invalid response.');
    return res.result;
}
function error(e: unknown): void {
    const box = document.getElementById('feedback');
    if (box) {
        box.textContent = e instanceof Error ? e.message : 'Request failed.';
        box.className = 'feedback error';
    }
}
function button(label: string, action: () => Promise<unknown>, cls = ''): HTMLButtonElement { const b = el('button', label, cls); b.onclick = () => { b.disabled = true; void action().catch(error).finally(() => { b.disabled = false; }); }; return b; }
function header(subtitle: string): void { const h = el('header'); const icon = el('div', 'N', 'brand'); const t = el('div'); t.append(el('h1', 'NobodyWorld'), el('p', subtitle)); h.append(icon, t); root.append(h); }
function field(label: string, input: HTMLElement): HTMLElement { input.setAttribute('aria-label', label); const wrap = el('label', '', 'field'); wrap.append(el('span', label), input); return wrap; }
function download(value: unknown, name: string): void { const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })); const a = el('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function browserCopyExport(pending: unknown[], drafts: unknown[]): HTMLButtonElement {
    return button('Export browser JSON copy', async () => download({ format: 'nobodyworld-outbox/1', pending, drafts }, 'capture-outbox.json'), 'text-button');
}
function exportNotice(): HTMLElement {
    return el('p', 'The JSON includes full captured text and source URLs. Keep it private. Export does not remove browser copies, and this file cannot be imported automatically.', 'hint');
}
async function popup(): Promise<void> {
    const state = await call('status');
    if (!record(state))
        return;
    root.replaceChildren();
    header('Capture now. Organize later.');
    const s = record(state.settings) ? state.settings : {};
    const pending = Array.isArray(state.pending) ? state.pending : [];
    const drafts = Array.isArray(state.drafts) ? state.drafts : [];
    const receipts = Array.isArray(state.receipts) ? state.receipts : [];
    const blocked = pending.filter(item => record(item) && item.blocked === true);
    const status = el('div', '', 'status');
    status.append(el('span', '', s.clientId ? 'dot' : 'dot muted'), el('strong', s.paused ? 'Capture delivery paused' : s.clientId ? 'Paired with Windows companion' : 'Browser-only until paired'));
    root.append(status);
    if (record(state.lastError)) {
        root.append(el('p', String(state.lastError.message), 'feedback error'));
    }
    root.append(el('div', String(pending.length), 'count'), el('p', 'Pending submissions in this browser', 'muted'));
    if (blocked.length)
        root.append(el('p', `${blocked.length} pending capture${blocked.length === 1 ? '' : 's'} blocked from automatic delivery. Review the error and save a JSON copy before changing pairing or retrying.`, 'feedback error'));
    if (drafts.length)
        root.append(el('p', `${drafts.length} unfinished draft${drafts.length === 1 ? '' : 's'} saved in this browser.`, 'muted'));
    root.append(el('p', 'Select text or right-click a link, then choose NobodyWorld. Successful quick captures do not open a window.', 'hint'));
    const actions = el('div', '', 'actions');
    actions.append(button('Open local Inbox', () => call('open'), 'primary'), button('Retry pending', async () => { await call('retry'); await popup(); }));
    root.append(actions);
    root.append(button(s.paused ? 'Resume delivery' : 'Pause delivery', async () => { await call('configure', { paused: !s.paused }); await popup(); }, 'text-button'));
    const feedback = el('p', '', 'feedback');
    feedback.id = 'feedback';
    feedback.setAttribute('role', 'status');
    root.append(feedback);
    if (pending.length || drafts.length) {
        const title = el('div', '', 'section-title');
        title.append(el('h2', 'Browser data copy'), browserCopyExport(pending, drafts));
        root.append(title, exportNotice());
    }
    if (pending.length) {
        root.append(el('h2', 'Waiting to send'));
        for (const item of pending.slice(0, 6)) {
            if (!record(item) || !record(item.capture))
                continue;
            const row = el('article', '', 'queue-row');
            row.append(el('p', String(item.capture.content).slice(0, 110)), el('small', item.lastError ? String(item.lastError) : 'Saved in browser'));
            row.append(button('Discard', async () => {
                if (confirm('Discard this browser copy? It may already have reached the companion if an acknowledgement was lost.')) {
                    await call('discard', { id: item.id, kind: 'pending', confirm: true });
                    await popup();
                }
            }, 'text-button danger'));
            root.append(row);
        }
    }
    if (drafts.length) {
        root.append(el('h2', 'Unfinished drafts'));
        for (const [index, d] of drafts.entries()) {
            if (!record(d) || !record(d.capture))
                continue;
            const row = el('article', '', 'queue-row');
            row.append(el('p', String(d.capture.content).slice(0, 110)), el('small', 'Saved in this browser · not sent'));
            row.append(button(`Resume draft ${index + 1}`, () => chrome.windows.create({ url: chrome.runtime.getURL(`editor.html?draft=${encodeURIComponent(String(d.id))}`), type: 'popup', width: 540, height: 660, focused: true }), 'text-button'));
            root.append(row);
        }
    }
    if (receipts.length) {
        root.append(el('h2', 'Recently accepted'));
        for (const r of receipts.slice(0, 4)) {
            if (!record(r))
                continue;
            const line = el('div', '', 'receipt');
            line.append(el('span', String(r.destinationName)), el('small', r.deliveryId ? 'Local receipt · delivery queued' : 'Saved in local list'));
            root.append(line);
        }
    }
    const foot = el('footer');
    foot.append(button('Settings & pairing', () => chrome.runtime.openOptionsPage(), 'text-button'), el('small', 'Local by design. No account.'));
    root.append(foot);
}
async function options(): Promise<void> {
    const state = await call('status');
    if (!record(state) || !record(state.settings))
        return;
    const s = state.settings;
    root.replaceChildren();
    header('Connection & capture preferences');
    root.append(el('h2', 'Pair your Windows companion'), el('p', 'Open the companion → Settings → Pair Edge. Paste its one-time code below. Existing browser captures stay here until accepted.', 'hint'));
    const code = el('input');
    code.placeholder = 'One-time pairing code';
    code.autocomplete = 'off';
    code.spellcheck = false;
    root.append(field('Pairing code', code));
    root.append(button('Pair with companion', async () => { await call('pair', { code: code.value.trim() }); code.value = ''; await options(); }, 'primary'));
    root.append(el('p', s.clientId ? 'This browser profile is paired.' : 'This browser profile is not paired.', 'status'));
    root.append(el('h2', 'Source privacy'));
    const policy = el('select');
    for (const [value, label] of [['none', 'No source URLs'], ['origin', 'Site origin only'], ['clean', 'Path only (remove query & fragment)'], ['full', 'Full URL (may contain sensitive data)']]) {
        const o = el('option', label);
        o.value = value!;
        policy.append(o);
    }
    policy.value = String(s.urlPolicy);
    const title = el('input');
    title.type = 'checkbox';
    title.checked = Boolean(s.includeTitle);
    root.append(field('Saved source URLs', policy), field('Include page title', title), el('p', 'Selected link content stays exact. URL privacy only changes source metadata; it does not rewrite the link you chose to capture.', 'hint'));
    root.append(button('Save preferences', async () => { await call('configure', { urlPolicy: policy.value, includeTitle: title.checked }); const feedback = document.getElementById('feedback')!; feedback.textContent = 'Preferences saved.'; feedback.className = 'feedback'; }, 'primary'));
    root.append(el('h2', 'Destinations'), el('p', 'Create and pin lists in the companion, then refresh the cached menu here. Opening right-click never performs a network request.', 'hint'));
    root.append(button('Refresh destination catalog', () => call('refresh')));
    root.append(el('h2', 'Disconnect'), el('p', 'Disconnecting removes this browser’s credential, not the companion’s records or authorization. Already attempted captures stay bound to their original pairing and will need receipt reconciliation after re-pairing. Export pending captures and drafts first; revoke the client in companion Settings for complete revocation.', 'hint'));
    const pending = Array.isArray(state.pending) ? state.pending : [];
    const drafts = Array.isArray(state.drafts) ? state.drafts : [];
    if (pending.length || drafts.length)
        root.append(browserCopyExport(pending, drafts), exportNotice());
    root.append(button('Disconnect this browser', async () => {
        if (confirm('Disconnect and pause? Pending browser captures will remain.')) {
            await call('disconnect');
            await options();
        }
    }, 'danger'));
    const f = el('p', '', 'feedback');
    f.id = 'feedback';
    f.setAttribute('role', 'status');
    root.append(f);
}
async function editor(): Promise<void> {
    const id = new URLSearchParams(location.search).get('draft');
    if (!id)
        throw new Error('Draft identifier is missing.');
    const [draft, state] = await Promise.all([call('draft', { id }), call('status')]);
    if (!record(draft) || !record(draft.capture) || !record(state) || !record(state.settings))
        throw new Error('This draft is no longer available.');
    root.replaceChildren();
    header('Choose where this belongs');
    const capture = draft.capture;
    root.append(el('pre', String(capture.content), 'excerpt'));
    const search = el('input');
    search.placeholder = 'Filter destinations…';
    const dest = el('select');
    dest.size = 5;
    dest.setAttribute('aria-label', 'Choose destination');
    const catalog = state.settings.catalog as Destination[];
    function fill() {
        const old = dest.value;
        dest.replaceChildren();
        for (const d of catalog.filter(d => d.enabled && d.accepts.includes(capture.kind as 'text' | 'link') && destinationPath(d, catalog).toLowerCase().includes(search.value.toLowerCase()))) {
            const o = el('option', destinationPath(d, catalog));
            o.value = d.id;
            dest.append(o);
        }
        if ([...dest.options].some(o => o.value === old))
            dest.value = old;
    }
    search.oninput = fill;
    fill();
    dest.value = String(capture.destinationId);
    const note = el('textarea');
    note.rows = 4;
    note.maxLength = 8192;
    note.placeholder = 'Optional note. The original selection stays unchanged.';
    note.value = String(capture.note ?? '');
    root.append(field('Destination', search), dest, field('Your note', note));
    const f = el('p', '', 'feedback');
    f.id = 'feedback';
    f.setAttribute('role', 'status');
    root.append(f);
    const actions = el('div', '', 'actions');
    actions.append(button('Save capture', async () => { await call('commit', { id, destinationId: dest.value, destinationRevision: catalog.find(d => d.id === dest.value)?.revision, note: note.value }); window.close(); }, 'primary'), button('Discard draft', async () => {
        if (confirm('Discard this unfinished draft?')) {
            await call('discard', { id, kind: 'drafts', confirm: true });
            window.close();
        }
    }));
    root.append(actions, el('small', 'Closing this window leaves the original draft available in the extension popup. Unsaved note edits are not retained.'));
    search.focus();
}
const page = document.body.dataset.page;
void (page === 'options' ? options() : page === 'editor' ? editor() : popup()).catch(e => { root.replaceChildren(); header('Capture needs attention'); const p = el('p', e instanceof Error ? e.message : 'Unable to open capture UI.', 'feedback error'); p.setAttribute('role', 'alert'); root.append(p); });
