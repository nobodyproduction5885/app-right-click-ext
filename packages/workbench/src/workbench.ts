import { INBOX, makeCapture, validateCapture, validateDestination, destinationPath, bytes, safeUrl } from '../../protocol/src/index.js';
import { el, icon, button, iconButton, field, input, option, checkbox, relativeTime, dayLabel, truncate } from './dom.js';
import type { Bridge, CaptureRow, Destination, Page, Detail, Overview, Client, Stage } from './types.js';
type View = 'inbox' | 'starred' | 'waiting' | 'attention' | 'archive' | 'destinations' | 'settings' | 'review';
export class Workbench {
    private sidebar = el('aside', 'sidebar');
    private content = el('main', 'main');
    private list = el('section', 'capture-list');
    private inspector = el('section', 'inspector');
    private notice = el('div', 'toast');
    private overview: Overview = { total: 0, pending: 0, blocked: 0, staged: 0, paused: false, protocolVersion: 1 };
    private catalog: Destination[] = [INBOX];
    private clients: Client[] = [];
    private rows: CaptureRow[] = [];
    private selected: Detail | null = null;
    private view: View = 'inbox';
    private destinationId = '';
    private search = '';
    private cursor: Page['nextCursor'] = null;
    private generation = 0;
    private detailGeneration = 0;
    private timer: number | null = null;
    private destroyed = false;
    private debounce: number | undefined;
    private keyHandler: (e: KeyboardEvent) => void;
    constructor(private root: HTMLElement, private bridge: Bridge) {
        root.className = 'capture-app';
        this.notice.setAttribute('role', 'status');
        this.notice.setAttribute('aria-live', 'polite');
        this.keyHandler = e => {
            if (e.key === '/' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement) && !document.querySelector('dialog[open]')) {
                e.preventDefault();
                this.content.querySelector<HTMLInputElement>('input[type=search]')?.focus();
            }
        };
        document.addEventListener('keydown', this.keyHandler);
        this.renderShell();
        void this.reload().catch(e => this.notify(e, true));
        if (bridge.mode === 'native')
            this.timer = window.setInterval(() => {
                if (!document.hidden && !document.querySelector('dialog[open]'))
                    void this.refreshOverview().catch(() => { });
            }, 15000);
    }
    destroy(): void {
        this.destroyed = true;
        this.generation++;
        this.detailGeneration++;
        if (this.timer !== null)
            clearInterval(this.timer);
        clearTimeout(this.debounce);
        document.removeEventListener('keydown', this.keyHandler);
        this.root.replaceChildren();
    }
    private notify(value: unknown, error = false): void {
        this.notice.textContent = value instanceof Error ? value.message : String(value);
        this.notice.className = error ? 'toast show error' : 'toast show';
        window.setTimeout(() => {
            if (!this.destroyed)
                this.notice.classList.remove('show');
        }, 7000);
    }
    private async action(fn: () => Promise<unknown>, success?: string): Promise<void> {
        try {
            await fn();
            if (success)
                this.notify(success);
        }
        catch (e) {
            this.notify(e, true);
        }
    }
    private renderShell(): void {
        const top = el('div', 'titlebar');
        const mark = el('div', 'wordmark');
        mark.append(el('span', 'logo-mark', 'N'), el('strong', '', 'NobodyWorld'), el('span', 'titlebar-divider', '/'), el('span', 'titlebar-product', 'Capture'));
        const status = el('div', 'local-state');
        status.append(el('span', 'status-dot'), document.createTextNode(this.bridge.mode === 'sandbox' ? 'Browser sandbox · no native connection' : 'Local workspace'));
        top.append(mark, status);
        const layout = el('div', 'app-layout');
        layout.append(this.sidebar, this.content);
        this.root.replaceChildren(top, layout, this.notice);
        if (this.bridge.mode === 'sandbox') {
            const banner = el('div', 'sandbox-banner', 'Interactive browser sandbox — data stays in this browser. Native persistence and application delivery are not connected.');
            top.after(banner);
        }
        this.renderSidebar();
        this.renderView();
    }
    private renderSidebar(): void {
        this.sidebar.replaceChildren();
        const heading = el('div', 'sidebar-heading');
        heading.append(el('span', 'sidebar-caption', 'WORKSPACE'), iconButton('Refresh workspace', 'refresh', () => this.action(() => this.reload())));
        this.sidebar.append(heading);
        const nav = el('nav');
        nav.setAttribute('aria-label', 'Capture navigation');
        const items: [
            View,
            string,
            string,
            number?
        ][] = [['inbox', 'All captures', 'inbox', this.overview.total], ['starred', 'Starred', 'star'], ['waiting', 'Waiting delivery', 'clock', this.overview.pending], ['attention', 'Needs attention', 'alert', this.overview.blocked], ['archive', 'Archive', 'archive']];
        for (const [view, name, symbol, count] of items) {
            const b = button(name, () => this.navigate(view), 'nav-item' + (this.view === view && !this.destinationId ? ' active' : ''), symbol);
            if (count)
                b.append(el('span', 'nav-count', String(count)));
            if (this.view === view && !this.destinationId)
                b.setAttribute('aria-current', 'page');
            nav.append(b);
        }
        this.sidebar.append(nav);
        const lists = el('div', 'sidebar-heading lists-heading');
        lists.append(el('span', 'sidebar-caption', 'YOUR LISTS'), iconButton('New list', 'plus', () => this.destinationDialog()));
        this.sidebar.append(lists);
        const collectionNav = el('nav', 'collection-nav');
        collectionNav.setAttribute('aria-label', 'Local collections');
        for (const d of this.catalog.filter(d => d.kind === 'collection' && d.enabled).sort((a, b) => a.position - b.position)) {
            const b = button(d.name, () => { this.destinationId = d.id; this.view = 'inbox'; this.selected = null; this.search = ''; this.renderSidebar(); this.renderView(); void this.loadList().catch(e => this.notify(e, true)); }, 'nav-item' + (this.destinationId === d.id ? ' active' : ''), 'folder');
            if (d.parentId)
                b.classList.add('nested');
            collectionNav.append(b);
        }
        this.sidebar.append(collectionNav);
        const bottom = el('div', 'sidebar-bottom');
        for (const [v, label, symbol] of [['destinations', 'Destinations', 'arrow'], ['review', 'Staged deliveries', 'shield'], ['settings', 'Settings', 'settings']] as const) {
            const b = button(label, () => this.navigate(v), 'nav-item' + (this.view === v ? ' active' : ''), symbol);
            if (v === 'review' && this.overview.staged)
                b.append(el('span', 'nav-count', String(this.overview.staged)));
            bottom.append(b);
        }
        const footer = el('div', 'sidebar-footnote');
        footer.append(icon('shield', 14), el('span', '', 'No account. No cloud.'));
        bottom.append(footer);
        this.sidebar.append(bottom);
    }
    private navigate(view: View): void { this.view = view; this.destinationId = ''; this.search = ''; this.selected = null; this.renderSidebar(); this.renderView(); void this.reload().catch(e => this.notify(e, true)); }
    private async refreshOverview(): Promise<void> { this.overview = await this.bridge.call<Overview>('overview'); this.renderSidebar(); }
    private async reload(): Promise<void> {
        const [overview, catalog, clients] = await Promise.all([this.bridge.call<Overview>('overview'), this.bridge.call<Destination[]>('catalog'), this.bridge.call<Client[]>('clients')]);
        if (this.destroyed)
            return;
        this.overview = overview;
        this.catalog = catalog;
        this.clients = clients;
        this.renderSidebar();
        if (this.view === 'destinations')
            this.renderDestinations();
        else if (this.view === 'settings')
            this.renderSettings();
        else if (this.view === 'review')
            await this.renderReview();
        else
            await this.loadList();
    }
    private pageHeader(title: string, subtitle: string): HTMLElement { const head = el('header', 'page-header'); const text = el('div'); text.append(el('h1', '', title), el('p', 'page-subtitle', subtitle)); head.append(text); return head; }
    private renderView(): void {
        this.generation++;
        this.detailGeneration++;
        this.content.replaceChildren();
        if (this.view === 'destinations') {
            this.renderDestinations();
            return;
        }
        if (this.view === 'settings') {
            this.renderSettings();
            return;
        }
        if (this.view === 'review') {
            void this.renderReview().catch(e => this.notify(e, true));
            return;
        }
        const title = this.destinationId ? this.catalog.find(d => d.id === this.destinationId)?.name ?? 'Collection' : ({ inbox: 'Your local inbox', starred: 'Worth keeping close', waiting: 'Waiting for a destination', attention: 'A little attention needed', archive: 'Archived captures' } as const)[this.view];
        const subtitle = this.view === 'waiting' ? 'Saved locally. Applications collect their deliveries when they are ready.' : this.view === 'archive' ? 'Out of the way, never out of reach.' : 'Capture a thought, a useful link, or a word worth remembering.';
        const head = this.pageHeader(title, subtitle);
        head.append(button('New capture', () => this.captureDialog(), 'button primary', 'plus'));
        this.content.append(head);
        const toolbar = el('div', 'toolbar');
        const search = el('div', 'search-field');
        const box = input(this.search, 'Search your captures…');
        box.type = 'search';
        box.setAttribute('aria-label', 'Search captures');
        search.append(icon('search', 17), box, el('kbd', '', '/'));
        box.oninput = () => { this.search = box.value; clearTimeout(this.debounce); this.debounce = window.setTimeout(() => { void this.loadList().catch(e => this.notify(e, true)); }, 180); };
        toolbar.append(search, button('Import', () => this.importDialog(), 'button subtle', 'download'), iconButton('Export captures', 'download', () => this.action(() => this.exportCaptures())), iconButton('Refresh captures', 'refresh', () => this.action(() => this.reload())));
        this.content.append(toolbar);
        const split = el('div', 'workspace-split');
        this.list = el('section', 'capture-list');
        this.list.setAttribute('aria-label', 'Captures');
        this.inspector = el('section', 'inspector');
        this.inspector.setAttribute('aria-label', 'Capture details');
        split.append(this.list, this.inspector);
        this.content.append(split);
        this.renderInspector();
    }
    private filters(): Record<string, unknown> { return { search: this.search, destinationId: this.destinationId, archived: this.view === 'archive' ? 1 : 0, starred: this.view === 'starred', status: this.view === 'attention' ? 'blocked' : this.view === 'waiting' ? 'waiting' : '', limit: 40 }; }
    private async loadList(more = false): Promise<void> {
        const gen = ++this.generation;
        const page = await this.bridge.call<Page>('list', { ...this.filters(), ...(more && this.cursor ? { cursor: this.cursor } : {}) });
        if (this.destroyed || gen !== this.generation)
            return;
        this.rows = more ? [...this.rows, ...page.items] : page.items;
        this.cursor = page.nextCursor;
        this.renderList();
        if (this.selected && !this.rows.some(r => r.captureId === this.selected!.capture.captureId)) {
            this.selected = null;
            this.renderInspector();
        }
    }
    private renderList(): void {
        this.list.replaceChildren();
        const title = el('div', 'list-heading');
        title.append(el('span', '', `${this.rows.length}${this.cursor ? '+' : ''} captures`), el('span', 'muted', 'Newest first'));
        this.list.append(title);
        if (!this.rows.length) {
            const empty = el('div', 'empty-list');
            empty.append(el('div', 'empty-symbol', '＋'), el('h2', '', 'A clear place to start'), el('p', '', 'Select text or a link in Edge, then choose NobodyWorld → Save to Inbox.'), button('Add a capture', () => this.captureDialog(), 'button primary'));
            if (this.bridge.mode === 'sandbox')
                empty.append(button('Load sample captures', () => this.action(async () => { await this.bridge.call('sandbox.seed'); await this.reload(); }), 'button subtle'));
            this.list.append(empty);
            return;
        }
        let lastDay = '';
        for (const row of this.rows) {
            const day = dayLabel(row.acceptedAt);
            if (day !== lastDay) {
                this.list.append(el('div', 'day-heading', day));
                lastDay = day;
            }
            const item = el('button', 'capture-row' + (this.selected?.capture.captureId === row.captureId ? ' selected' : ''));
            item.type = 'button';
            item.setAttribute('aria-label', truncate(row.content, 80));
            item.setAttribute('aria-pressed', String(this.selected?.capture.captureId === row.captureId));
            const top = el('div', 'row-meta');
            const type = el('span', 'kind-label');
            type.append(icon(row.kind === 'link' ? 'link' : 'text', 14), document.createTextNode(row.kind === 'link' ? 'LINK' : 'TEXT'));
            top.append(type, el('time', '', relativeTime(row.acceptedAt)));
            if (row.starred)
                top.append(icon('star', 13));
            const text = el('div', 'capture-excerpt', truncate(row.content, 190));
            const foot = el('div', 'row-footer');
            foot.append(el('span', 'destination-label', row.destinationName || this.catalog.find(d => d.id === row.destinationId)?.name || 'Inbox'), this.statusTag(row.status));
            item.append(top, text, foot);
            item.onclick = () => { void this.select(row.captureId).catch(e => this.notify(e, true)); };
            item.onkeydown = e => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const all = [...this.list.querySelectorAll<HTMLButtonElement>('.capture-row')];
                    const i = all.indexOf(item);
                    all[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
                }
            };
            this.list.append(item);
        }
        if (this.cursor)
            this.list.append(button('Load more', () => this.action(() => this.loadList(true)), 'button load-more'));
    }
    private statusTag(state: string): HTMLElement { const names: Record<string, string> = { saved: 'Saved locally', pending: 'Queued', claimed: 'Importing', retry: 'Retry scheduled', blocked: 'Needs attention', delivered: 'Delivered', cancelled: 'Cancelled' }; const n = el('span', `state-tag ${state}`); n.append(el('span', 'state-dot'), document.createTextNode(names[state] ?? state)); return n; }
    private async select(id: string): Promise<void> {
        const gen = ++this.detailGeneration;
        const detail = await this.bridge.call<Detail>('read', { captureId: id });
        if (gen !== this.detailGeneration || this.destroyed)
            return;
        this.selected = detail;
        this.renderList();
        this.renderInspector();
    }
    private renderInspector(): void {
        this.inspector.replaceChildren();
        if (!this.selected) {
            const empty = el('div', 'inspector-empty');
            empty.append(icon('inbox', 38), el('h2', '', 'Keep the source. Keep your focus.'), el('p', '', 'Select a capture to see its original content, source, notes, and delivery history.'), el('span', 'privacy-note', 'Nothing leaves this device automatically.'));
            this.inspector.append(empty);
            return;
        }
        const { capture: c, deliveries, events } = this.selected;
        const meta = el('div', 'detail-toolbar');
        meta.append(el('span', 'eyebrow', c.kind === 'link' ? 'SAVED LINK' : 'CAPTURED TEXT'));
        const actions = el('div', 'inline-actions');
        actions.append(iconButton(c.starred ? 'Remove star' : 'Star capture', 'star', () => this.action(async () => { await this.bridge.call('capture.update', { captureId: c.captureId, starred: !c.starred }); await this.select(c.captureId); await this.loadList(); })), iconButton('Copy original text', 'copy', () => this.action(() => this.bridge.copy(c.content), 'Copied original content.')), iconButton(c.archived ? 'Restore from archive' : 'Archive capture', 'archive', () => this.action(async () => { await this.bridge.call('capture.update', { captureId: c.captureId, archived: !c.archived }); this.selected = null; await this.reload(); this.renderInspector(); })));
        meta.append(actions);
        this.inspector.append(meta);
        const text = el('div', 'original-content', c.content);
        this.inspector.append(text);
        const source = el('div', 'source-block');
        source.append(el('span', 'eyebrow', 'SOURCE'));
        if (c.source.title)
            source.append(el('strong', 'source-title', c.source.title));
        if (c.source.pageUrl && safeUrl(c.source.pageUrl)) {
            const url = c.source.pageUrl;
            const b = button(url, () => this.action(() => this.bridge.openUrl(url)), 'source-link', 'external');
            source.append(b);
        }
        else
            source.append(el('span', 'muted', c.source.adapter === 'manual' ? 'Added by you' : 'No source URL was captured.'));
        source.append(el('time', 'detail-time', new Date(c.capturedAt).toLocaleString()));
        this.inspector.append(source);
        const route = el('div', 'route-strip');
        route.append(el('span', 'route-icon').appendChild(icon('folder', 17)).parentElement!, el('div', 'route-label', this.catalog.find(d => d.id === c.destinationId)?.name ?? 'Inbox'), button('Send to…', () => this.routeDialog(c), 'button small subtle', 'arrow'));
        this.inspector.append(route);
        const notes = el('section', 'notes-section');
        notes.append(el('h3', '', 'Your note'));
        const area = el('textarea', 'note-input');
        area.value = c.note;
        area.rows = 3;
        area.placeholder = 'Add a little context…';
        area.setAttribute('aria-label', 'Note for this capture');
        const save = button('Save note', () => this.action(async () => { await this.bridge.call('capture.update', { captureId: c.captureId, note: area.value }); c.note = area.value; }, 'Note saved.'), 'button small');
        notes.append(area, save);
        this.inspector.append(notes);
        const deliverySection = el('section', 'delivery-section');
        deliverySection.append(el('h3', '', 'Delivery'));
        if (!deliveries.length)
            deliverySection.append(el('p', 'muted', 'Saved in a local list. No application delivery was requested.'));
        for (const d of deliveries) {
            const r = el('div', 'delivery-record');
            const line = el('div', 'delivery-heading');
            line.append(el('strong', '', this.catalog.find(x => x.id === d.destinationId)?.name ?? 'Application'), this.statusTag(d.state));
            r.append(line);
            if (d.errorCode)
                r.append(el('p', 'diagnostic-code', d.errorCode));
            if (d.resultRef)
                r.append(el('code', 'result-ref', d.resultRef));
            if (['pending', 'retry', 'blocked'].includes(d.state)) {
                const ctl = el('div', 'inline-actions');
                ctl.append(button('Retry', () => this.action(async () => { await this.bridge.call('delivery.retry', { deliveryId: d.id }); await this.select(c.captureId); await this.refreshOverview(); }), 'button small'), button('Cancel delivery', () => this.action(async () => { await this.bridge.call('delivery.cancel', { deliveryId: d.id }); await this.select(c.captureId); await this.refreshOverview(); }), 'button small subtle'));
                r.append(ctl);
            }
            deliverySection.append(r);
        }
        this.inspector.append(deliverySection);
        const history = el('details', 'history');
        history.append(el('summary', '', `Activity history · ${events.length}`));
        for (const e of events) {
            const row = el('div', 'history-row');
            row.append(el('span', '', e.kind.replaceAll('_', ' ')), el('time', 'muted', new Date(e.at).toLocaleString()));
            if (e.code)
                row.append(el('code', '', e.code));
            history.append(row);
        }
        history.append(el('code', 'capture-id', c.captureId));
        this.inspector.append(history);
        this.inspector.append(button('Delete local capture', () => { this.confirmDialog('Delete this local capture?', 'This does not delete anything already imported into another app. Unfinished deliveries must be cancelled first.', 'Delete capture', async () => { await this.bridge.call('capture.delete', { captureId: c.captureId, confirm: 'DELETE' }); this.selected = null; await this.reload(); this.renderInspector(); }); }, 'text-button danger', 'trash'));
    }
    private modal(title: string, description: string): {
        dialog: HTMLDialogElement;
        body: HTMLElement;
        footer: HTMLElement;
        error: HTMLElement;
        close: () => void;
    } {
        const d = el('dialog', 'modal');
        const top = el('div', 'modal-heading');
        const titleId = `dialog-${crypto.randomUUID()}`;
        const heading = el('h2', '', title);
        heading.id = titleId;
        d.setAttribute('aria-labelledby', titleId);
        top.append(heading, iconButton('Close dialog', 'close', () => d.close()));
        const p = el('p', 'modal-description', description), body = el('div', 'modal-body'), error = el('p', 'form-error'), footer = el('div', 'modal-footer');
        error.setAttribute('role', 'alert');
        d.append(top, p, body, error, footer);
        document.body.append(d);
        d.onclose = () => d.remove();
        d.showModal();
        return { dialog: d, body, footer, error, close: () => d.close() };
    }
    private submitButton(label: string, box: ReturnType<Workbench['modal']>, action: () => Promise<void>): HTMLButtonElement {
        const b = button(label, async () => {
            b.disabled = true;
            box.error.textContent = '';
            try {
                await action();
            }
            catch (e) {
                box.error.textContent = e instanceof Error ? e.message : 'Operation failed.';
            }
            finally {
                b.disabled = false;
            }
        }, 'button primary');
        return b;
    }
    private confirmDialog(title: string, text: string, confirmLabel: string, action: () => Promise<void>): void { const box = this.modal(title, text); box.footer.append(button('Keep it', () => box.close(), 'button subtle'), this.submitButton(confirmLabel, box, async () => { await action(); box.close(); })); }
    private destinationSelect(selected = 'inbox'): HTMLSelectElement {
        const select = el('select', 'input');
        for (const d of this.catalog.filter(d => d.enabled))
            select.append(option(d.id, destinationPath(d, this.catalog)));
        select.value = selected;
        return select;
    }
    private captureDialog(): void {
        const box = this.modal('New capture', 'Save text or a link without involving another application.');
        const text = el('textarea', 'input capture-input');
        text.rows = 6;
        text.placeholder = 'Something worth keeping…';
        const kind = el('select', 'input');
        kind.append(option('text', 'Text'), option('link', 'Link'));
        const dest = this.destinationSelect(this.destinationId || 'inbox');
        const note = el('textarea', 'input');
        note.rows = 2;
        note.placeholder = 'Optional context';
        box.body.append(field('Content', text), field('Kind', kind), field('Destination', dest), field('Note', note));
        box.footer.append(button('Cancel', () => box.close(), 'button subtle'), this.submitButton('Save capture', box, async () => {
            const d = this.catalog.find(d => d.id === dest.value);
            if (!d)
                throw new Error('Choose a destination.');
            const capture = makeCapture(text.value, d, { adapter: 'manual' }, kind.value as 'text' | 'link', note.value);
            await this.bridge.call('submit', { capture });
            box.close();
            this.view = 'inbox';
            this.destinationId = '';
            this.renderSidebar();
            this.renderView();
            await this.reload();
            await this.select(capture.captureId);
            this.notify(d.kind === 'collection' ? `Saved in ${d.name}.` : 'Saved locally; application delivery queued.');
        }));
        text.focus();
    }
    private routeDialog(c: CaptureRow): void { const box = this.modal('Send this capture', 'Local lists keep a reference. Application destinations create a new delivery; existing deliveries are not retargeted.'); const dest = this.destinationSelect(); box.body.append(field('Destination', dest)); box.footer.append(button('Cancel', () => box.close(), 'button subtle'), this.submitButton('Send capture', box, async () => { const d = this.catalog.find(d => d.id === dest.value)!; await this.bridge.call('capture.route', { captureId: c.captureId, destinationId: d.id, destinationRevision: d.revision }); box.close(); await this.select(c.captureId); await this.refreshOverview(); this.notify(d.kind === 'collection' ? 'Added to local list.' : 'Delivery queued locally.'); })); }
    private renderDestinations(): void {
        this.content.replaceChildren();
        const header = this.pageHeader('A shallow menu. Any destination.', 'Pin your everyday destinations. Keep the deeper organization here.');
        header.append(button('New destination', () => this.destinationDialog(), 'button primary', 'plus'));
        this.content.append(header);
        const panel = el('div', 'settings-content');
        const info = el('div', 'info-strip');
        info.append(icon('inbox'), el('p', '', 'The Edge menu shows up to five pinned destinations. Refresh the destination catalog in extension Settings after changing it.'));
        panel.append(info);
        const table = el('div', 'destination-table');
        const labels = el('div', 'destination-table-head');
        labels.append(el('span', '', 'Destination'), el('span', '', 'Type'), el('span', '', 'Shortcut'), el('span', '', ''));
        table.append(labels);
        for (const d of this.catalog) {
            const row = el('div', 'destination-table-row');
            const title = el('div', 'destination-title');
            title.append(icon(d.kind === 'collection' ? 'folder' : 'arrow'), el('div', '', destinationPath(d, this.catalog)));
            if (!d.enabled)
                title.append(el('small', 'muted', 'Disabled'));
            row.append(title, el('span', 'muted', d.kind === 'collection' ? 'Local list' : 'Application queue'), el('span', 'pin-label', d.pinned ? 'Pinned' : 'Not pinned'), button('Edit', () => this.destinationDialog(d), 'button small subtle'));
            table.append(row);
        }
        panel.append(table);
        const note = el('section', 'plain-section');
        note.append(el('h2', '', 'Independent applications, optional integrations'), el('p', 'muted', 'A destination is a queue, not a promise that an adapter exists. Create an authorized consumer before configuring Prompt Vault, Lexicon, Planner, or another application. This build does not modify their databases.'));
        panel.append(note);
        this.content.append(panel);
    }
    private destinationDialog(existing?: Destination): void {
        const box = this.modal(existing ? 'Edit destination' : 'Create a destination', 'Choose a local list or an application-owned import queue.');
        const name = input(existing?.name ?? '', 'Research');
        const kind = el('select', 'input');
        kind.append(option('collection', 'Local list'), option('application', 'Application destination'));
        kind.value = existing?.kind ?? 'collection';
        const parent = el('select', 'input');
        parent.append(option('', 'No parent'));
        for (const d of this.catalog.filter(d => d.id !== existing?.id))
            parent.append(option(d.id, destinationPath(d, this.catalog)));
        parent.value = existing?.parentId ?? '';
        const consumer = el('select', 'input');
        consumer.append(option('', 'Choose an authorized consumer'));
        for (const c of this.clients.filter(c => c.role === 'consumer' && c.active))
            consumer.append(option(c.id, c.name));
        consumer.value = existing?.consumerId ?? '';
        const action = input(existing?.action === 'collect' ? 'capture.import' : existing?.action ?? 'capture.import');
        const target = input(existing?.target ?? '', 'Optional stable destination identifier');
        const appFields = el('div');
        appFields.append(field('Consumer', consumer), field('Action name', action), field('Target identifier', target, 'Passed as data. Never interpreted as a command or executable path.'));
        const updateKind = () => { appFields.hidden = kind.value !== 'application'; };
        kind.onchange = updateKind;
        updateKind();
        const pinned = checkbox('Pin in the right-click menu', existing?.pinned ?? true);
        const enabled = checkbox('Destination enabled', existing?.enabled ?? true);
        const allow = checkbox('Allow currently paired browsers to send here', true);
        const pos = input(String(existing?.position ?? this.catalog.length));
        pos.type = 'number';
        const acceptsText = checkbox('Accept text', existing?.accepts.includes('text') ?? true);
        const acceptsLink = checkbox('Accept links', existing?.accepts.includes('link') ?? true);
        box.body.append(field('Name', name), field('Type', kind), field('Parent', parent), appFields, field('Menu order', pos), pinned.element, enabled.element, acceptsText.element, acceptsLink.element, allow.element);
        box.footer.append(button('Cancel', () => box.close(), 'button subtle'), this.submitButton('Save destination', box, async () => {
            const d = validateDestination({ id: existing?.id ?? crypto.randomUUID(), name: name.value, kind: kind.value, revision: existing?.revision ?? 1, pinned: pinned.input.checked, enabled: enabled.input.checked, parentId: parent.value || null, consumerId: kind.value === 'application' ? consumer.value || null : null, action: kind.value === 'application' ? action.value : 'collect', target: kind.value === 'application' ? target.value : '', accepts: [...(acceptsText.input.checked ? ['text'] : []), ...(acceptsLink.input.checked ? ['link'] : [])], position: Number(pos.value) });
            await this.bridge.call('destination.save', { destination: d, allowBrowsers: allow.input.checked });
            box.close();
            await this.reload();
            this.notify('Destination saved. Refresh the catalog in Edge to update the menu.');
        }));
        name.focus();
    }
    private renderSettings(): void {
        this.content.replaceChildren(this.pageHeader('Local, and under your control.', 'Browser pairing, application access, and data recovery.'));
        const panel = el('div', 'settings-content');
        const connection = el('section', 'setting-section');
        connection.append(el('div', 'section-icon').appendChild(icon('link', 22)).parentElement!);
        const cbody = el('div');
        cbody.append(el('h2', '', 'Connect Edge'), el('p', 'muted', 'Pair each browser profile using a one-time code. Only approved destinations appear in that profile’s catalog.'), button('Generate pairing code', () => this.pairDialog(), 'button', 'plus'));
        connection.append(cbody);
        panel.append(connection);
        const delivery = el('section', 'setting-section');
        delivery.append(el('div', 'section-icon').appendChild(icon('pause', 22)).parentElement!);
        const dbody = el('div');
        dbody.append(el('h2', '', 'Background delivery'), el('p', 'muted', this.overview.paused ? 'Delivery is paused. Existing captures remain safe.' : 'Captures can arrive while this window is closed. Applications pull only their approved deliveries.'), button(this.overview.paused ? 'Resume delivery' : 'Pause delivery', () => this.action(async () => { await this.bridge.call('settings.update', { paused: !this.overview.paused }); await this.reload(); }), 'button'));
        delivery.append(dbody);
        panel.append(delivery);
        const clients = el('section', 'plain-section');
        const row = el('div', 'section-heading');
        row.append(el('h2', '', 'Authorized applications'), button('Add client', () => this.clientDialog(), 'button small', 'plus'));
        clients.append(row, el('p', 'muted', 'Consumer clients import their own deliveries. Agent clients can read explicitly shared collections and stage requests, but cannot deliver without your approval.'));
        if (!this.clients.length)
            clients.append(el('p', 'empty-inline', 'No external clients are authorized.'));
        for (const c of this.clients) {
            const item = el('div', 'client-row');
            const text = el('div');
            text.append(el('strong', '', c.name), el('small', 'muted', `${c.role} · ${c.active ? 'Active' : 'Revoked'} · ${c.grants.length} destinations`));
            item.append(text, button('Permissions', () => this.editClient(c), 'button small subtle'));
            clients.append(item);
        }
        panel.append(clients);
        const data = el('section', 'plain-section');
        data.append(el('h2', '', 'Your data'), el('p', 'muted', 'Captures are stored locally, not encrypted by this app. Export for interchange; use a verified database backup for recovery. Uninstalling preserves the companion profile.'));
        const actions = el('div', 'button-row');
        actions.append(button('Export captures', () => this.action(() => this.exportCaptures()), 'button', 'download'), button('Backup database', () => this.action(async () => {
            const p = await this.bridge.backup();
            if (p)
                this.notify(`Backup verified: ${p}`);
        }), 'button'), button('Restore backup', () => this.confirmDialog('Restore a database backup?', 'The current database will be backed up first. Restored delivery is paused and clients revoked to prevent automatic replay.', 'Choose backup', async () => {
            const p = await this.bridge.restore();
            if (p) {
                await this.reload();
                this.notify('Restored with delivery paused. Reconcile before resuming.');
            }
        }), 'button subtle'));
        data.append(actions);
        panel.append(data);
        const native = el('section', 'plain-section');
        native.append(el('h2', '', 'Windows startup'), el('p', 'muted', 'Startup is an explicit per-user setting. The native bridge does not need a browser window to keep the companion running.'));
        native.append(button('Enable start at sign-in', () => this.action(() => this.bridge.startup(true), 'Startup enabled.'), 'button'), button('Disable startup', () => this.action(() => this.bridge.startup(false), 'Startup disabled.'), 'button subtle'));
        panel.append(native);
        const health = el('section', 'plain-section');
        health.append(el('h2', '', 'Diagnostics'), el('p', 'muted', 'Checks contain IDs, versions, status and local paths—not captured text or source URLs.'), button('Run storage check', () => this.action(async () => { const result = await this.bridge.call('health'); const box = this.modal('Storage diagnostics', 'This information stays on your computer.'); box.body.append(el('pre', 'code-panel', JSON.stringify(result, null, 2))); box.footer.append(button('Close', () => box.close(), 'button')); }), 'button'));
        panel.append(health);
        this.content.append(panel);
    }
    private grantsControl(selected: string[]): {
        node: HTMLElement;
        values: () => string[];
    } {
        const node = el('div', 'grant-list');
        const rows = this.catalog.map(d => ({ id: d.id, ...checkbox(destinationPath(d, this.catalog), selected.includes(d.id)) }));
        for (const r of rows)
            node.append(r.element);
        return { node, values: () => rows.filter(r => r.input.checked).map(r => r.id) };
    }
    private pairDialog(): void {
        const box = this.modal('Pair an Edge profile', 'The code expires in ten minutes. Paste it in the extension’s Settings & pairing page.');
        const grants = this.grantsControl(['inbox', ...this.catalog.filter(d => d.pinned && d.enabled).map(d => d.id)]);
        box.body.append(el('h3', '', 'Allow this profile to send to'), grants.node);
        box.footer.append(button('Cancel', () => box.close(), 'button subtle'), this.submitButton('Generate code', box, async () => {
            const result = await this.bridge.call<{
                code: string;
                expiresAt: number;
            }>('pairing.issue', { grants: grants.values() });
            box.body.replaceChildren(el('p', 'muted', `Expires ${new Date(result.expiresAt).toLocaleTimeString()}`));
            const code = el('textarea', 'secret-code');
            code.readOnly = true;
            code.value = result.code;
            code.rows = 3;
            code.setAttribute('aria-label', 'One-time pairing code');
            box.body.append(code, button('Copy code', () => this.action(() => this.bridge.copy(result.code), 'Pairing code copied.'), 'button'));
            box.footer.replaceChildren(button('Done', () => box.close(), 'button primary'));
        }));
    }
    private clientDialog(): void {
        const box = this.modal('Authorize an application', 'This creates a credential, not an integration. Application adapters must persist the delivery ID together with the imported record before acknowledging.');
        const name = input('', 'Application name');
        const role = el('select', 'input');
        role.append(option('consumer', 'Consumer — imports only its queues'), option('agent', 'Agent — reads shared collections and stages deliveries'));
        const grants = this.grantsControl([]);
        box.body.append(field('Name', name), field('Role', role), el('h3', '', 'Authorized destinations'), grants.node);
        box.footer.append(button('Cancel', () => box.close(), 'button subtle'), this.submitButton('Create client', box, async () => { const result = await this.bridge.call<Record<string, unknown>>('client.create', { name: name.value.trim(), role: role.value, grants: grants.values() }); const data = JSON.stringify(result, null, 2); box.body.replaceChildren(el('p', 'muted', 'Save this credential now. It is not shown again. Treat it as a secret and do not commit it to a repository.')); const pre = el('textarea', 'secret-code'); pre.rows = 8; pre.readOnly = true; pre.value = data; pre.setAttribute('aria-label', 'New client credential'); box.body.append(pre, button('Save credential file', () => this.action(() => this.bridge.saveFile('capture-client.json', data)), 'button')); box.footer.replaceChildren(button('Done', () => { box.close(); void this.reload().catch(e => this.notify(e, true)); }, 'button primary')); }));
    }
    private editClient(client: Client): void { const box = this.modal(`Permissions · ${client.name}`, 'Revocation stops future API use. It cannot retract content the application has already imported or read.'); const active = checkbox('Client is authorized', client.active); const grants = this.grantsControl(client.grants); box.body.append(active.element, el('h3', '', 'Authorized destinations'), grants.node); box.footer.append(button('Cancel', () => box.close(), 'button subtle'), this.submitButton('Save permissions', box, async () => { await this.bridge.call('client.update', { clientId: client.id, active: active.input.checked, grants: grants.values() }); box.close(); await this.reload(); })); }
    private async renderReview(): Promise<void> {
        this.content.replaceChildren(this.pageHeader('You decide what happens next.', 'Agent requests are staged here. Reading a capture does not authorize its delivery.'));
        const container = el('div', 'settings-content');
        this.content.append(container);
        try {
            const stages = await this.bridge.call<Stage[]>('stages');
            if (this.view !== 'review')
                return;
            if (!stages.length)
                container.append(el('p', 'empty-inline', 'No staged deliveries are waiting for your approval.'));
            for (const s of stages) {
                const row = el('div', 'stage-row');
                const meta = el('div');
                meta.append(el('strong', '', s.destinationName), el('p', 'muted', `Requested by ${s.agent}`), el('code', '', s.captureId));
                row.append(meta, button('Review capture', () => this.action(async () => { const detail = await this.bridge.call<Detail>('read', { captureId: s.captureId }); const b = this.modal('Review staged capture', `Proposed destination: ${s.destinationName}`); b.body.append(el('pre', 'review-content', detail.capture.content)); b.footer.append(button('Close', () => b.close(), 'button')); }), 'button small'), button('Approve', () => this.action(async () => { await this.bridge.call('stage.decide', { stageId: s.id, approve: true }); await this.reload(); }), 'button primary small'), button('Reject', () => this.action(async () => { await this.bridge.call('stage.decide', { stageId: s.id, approve: false }); await this.reload(); }), 'button subtle small'));
                container.append(row);
            }
        }
        catch (e) {
            this.notify(e, true);
        }
    }
    private async exportCaptures(): Promise<void> {
        const items: unknown[] = [];
        for (const archived of [0, 1]) {
            let cursor: Page['nextCursor'] = null;
            do {
                const page: {
                    items: unknown[];
                    nextCursor: Page['nextCursor'];
                } = await this.bridge.call<{
                    items: unknown[];
                    nextCursor: Page['nextCursor'];
                }>('export.page', { archived, ...(cursor ? { cursor } : {}) });
                items.push(...page.items);
                cursor = page.nextCursor;
                if (items.length > 100000)
                    throw new Error('Use database backup for exports larger than 100,000 captures.');
            } while (cursor);
        }
        const saved = await this.bridge.saveFile(`captures-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ format: 'nobodyworld-captures/1', exportedAt: new Date().toISOString(), items }, null, 2));
        if (saved)
            this.notify(`Exported ${items.length} captures.`);
    }
    private importDialog(): void {
        const box = this.modal('Import capture copies', 'Imports create new captures in Inbox, not a database restore. Existing records are not overwritten. Do not import an outbox until you have checked whether its requests already reached the companion.');
        const file = el('input', 'input');
        file.type = 'file';
        file.accept = '.json,.jsonl';
        const description = el('p', 'muted', 'Choose a capture export or browser outbox export (up to 16 MiB).');
        box.body.append(field('Capture file', file), description);
        box.footer.append(button('Cancel', () => box.close(), 'button subtle'), this.submitButton('Import into Inbox', box, async () => {
            const f = file.files?.[0];
            if (!f)
                throw new Error('Choose a capture file.');
            if (f.size > 16 * 1024 * 1024)
                throw new Error('File exceeds the 16 MiB import limit.');
            const raw = JSON.parse(await f.text()) as Record<string, unknown>;
            let values: unknown[];
            if (raw.format === 'nobodyworld-captures/1' && Array.isArray(raw.items))
                values = raw.items.map(x => (x as Record<string, unknown>).capture);
            else if (raw.format === 'nobodyworld-outbox/1' && Array.isArray(raw.pending))
                values = raw.pending.map(x => (x as Record<string, unknown>).capture);
            else
                throw new Error('Unrecognized capture export. Use database Restore for a database backup.');
            if (values.length > 500)
                throw new Error('Import at most 500 captures per batch.');
            const captures = values.map(v => {
                if (!v || typeof v !== 'object')
                    throw new Error('Each import item must be a capture.');
                const row = v as Record<string, unknown>;
                return validateCapture({ protocolVersion: 1, requestId: crypto.randomUUID(), captureId: crypto.randomUUID(), kind: row.kind, content: row.content, source: row.source, capturedAt: row.capturedAt, note: row.note ?? '', destinationId: 'inbox', destinationRevision: INBOX.revision });
            });
            let imported = 0;
            try {
                for (const capture of captures) {
                    await this.bridge.call('submit', { capture });
                    imported++;
                    description.textContent = `Imported ${imported} of ${captures.length}.`;
                }
            }
            catch (e) {
                throw new Error(`${imported} captures were committed before an error. Do not reimport the whole file blindly. ${e instanceof Error ? e.message : ''}`);
            }
            box.close();
            await this.reload();
            this.notify(`Imported ${imported} new capture copies.`);
        }));
    }
}
