/** Explicit browser sandbox, not a native-store substitute or integration claim. */
import { INBOX, canonicalJson, makeCapture, validateCapture, validateDestination, destinationPath, safeUrl, type Destination, type CaptureRow } from '../../protocol/src/index.js';
import type { Bridge, Page, Detail } from './types.js';
import { saveBrowserFile } from './dom.js';
export interface SandboxData {
    destinations: Destination[];
    captures: CaptureRow[];
    memberships: Record<string, string[]>;
    paused: boolean;
    requests?: Record<string, {
        fingerprint: string;
        receipt: unknown;
    }>;
}
function idb<T>(request: IDBRequest<T>): Promise<T> { return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
async function database(): Promise<IDBDatabase> { const req = indexedDB.open('nobodyworld-capture-browser-sandbox', 1); req.onupgradeneeded = () => { req.result.createObjectStore('state'); }; return idb(req); }
async function modify<T>(fn: (state: SandboxData) => T, write: boolean): Promise<T> {
    const db = await database();
    const tx = db.transaction('state', write ? 'readwrite' : 'readonly', { durability: 'strict' });
    const completion = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Browser storage was not committed.')); tx.onerror = () => reject(tx.error); });
    completion.catch(() => { });
    try {
        const data = await idb<SandboxData | undefined>(tx.objectStore('state').get('data')) ?? { destinations: [{ ...INBOX }], captures: [], memberships: {}, paused: false };
        const result = fn(data);
        if (write)
            tx.objectStore('state').put(data, 'data');
        await completion;
        return result;
    }
    catch (e) {
        try {
            tx.abort();
        }
        catch { }
        await completion.catch(() => { });
        throw e;
    }
    finally {
        db.close();
    }
}
function page(data: SandboxData, args: Record<string, unknown>): Page {
    const cursor = args.cursor as Page['nextCursor'];
    const search = String(args.search ?? '').toLowerCase();
    const id = String(args.destinationId ?? '');
    const archived = Number(args.archived ?? 0) === 1;
    const limit = Math.max(1, Math.min(50, Number(args.limit ?? 40)));
    let rows = data.captures.filter(c => c.archived === archived && (!args.starred || c.starred) && (!id || c.destinationId === id || data.memberships[c.captureId]?.includes(id)) && (!args.status || c.status === args.status) && (c.content.toLowerCase().includes(search) || c.note.toLowerCase().includes(search)) && (!cursor || c.acceptedAt < cursor.at || (c.acceptedAt === cursor.at && c.captureId < cursor.id))).sort((a, b) => b.acceptedAt - a.acceptedAt || b.captureId.localeCompare(a.captureId));
    const more = rows.length > limit;
    rows = rows.slice(0, limit).map(c => ({ ...c, destinationName: data.destinations.find(d => d.id === c.destinationId)?.name ?? 'Inbox' }));
    const last = rows.at(-1);
    return { items: rows, nextCursor: more && last ? { at: last.acceptedAt, id: last.captureId } : null };
}
export type SandboxStorage = <T>(fn: (state: SandboxData) => T, write: boolean) => Promise<T>;
export class SandboxBridge implements Bridge {
    readonly mode = 'sandbox' as const;
    constructor(private readonly storage: SandboxStorage = modify) { }
    async call<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
        const writing = ['submit', 'destination.save', 'capture.update', 'capture.delete', 'capture.route', 'settings.update', 'sandbox.seed'].includes(op);
        return this.storage(data => {
            const capture = () => {
                const c = data.captures.find(c => c.captureId === args.captureId);
                if (!c)
                    throw new Error('Capture not found.');
                return c;
            };
            let result: unknown;
            switch (op) {
                case 'catalog':
                    result = data.destinations;
                    break;
                case 'clients':
                case 'stages':
                    result = [];
                    break;
                case 'overview':
                    result = { total: data.captures.filter(c => !c.archived).length, pending: 0, blocked: 0, staged: 0, paused: data.paused, protocolVersion: 1 };
                    break;
                case 'settings.update':
                    data.paused = Boolean(args.paused);
                    result = { paused: data.paused };
                    break;
                case 'health':
                    result = { mode: 'browser-sandbox', storage: 'IndexedDB', nativeDatabase: 'not connected', applicationDelivery: 'not connected', protocolVersion: 1 };
                    break;
                case 'list':
                    result = page(data, args);
                    break;
                case 'read': {
                    const c = capture();
                    result = { capture: c, deliveries: [], events: [{ id: 1, deliveryId: null, kind: 'saved_in_browser_sandbox', at: c.acceptedAt, code: null }] } satisfies Detail;
                    break;
                }
                case 'submit': {
                    if (data.paused)
                        throw new Error('Sandbox capture delivery is paused.');
                    const c = validateCapture(args.capture);
                    data.requests ??= {};
                    const fingerprint = canonicalJson(c);
                    const previous = data.requests[c.requestId];
                    if (previous) {
                        if (previous.fingerprint !== fingerprint)
                            throw new Error('Request ID already contains different content.');
                        result = previous.receipt;
                        break;
                    }
                    const d = data.destinations.find(d => d.id === c.destinationId);
                    if (!d || !d.enabled || d.revision !== c.destinationRevision)
                        throw new Error('Destination changed or is disabled.');
                    if (d.kind !== 'collection')
                        throw new Error('Application delivery requires the Windows companion.');
                    const at = Date.now();
                    data.captures.push({ ...c, acceptedAt: at, producer: 'browser-sandbox', archived: false, starred: false, destinationName: d.name, status: 'saved' });
                    data.memberships[c.captureId] = [d.id];
                    result = { state: 'accepted', requestId: c.requestId, captureId: c.captureId, acceptedAt: at, deliveryId: null };
                    data.requests[c.requestId] = { fingerprint, receipt: result };
                    break;
                }
                case 'capture.update': {
                    const c = capture();
                    if (typeof args.note === 'string') {
                        if (new TextEncoder().encode(args.note).length > 8192)
                            throw new Error('Note exceeds 8192 UTF-8 bytes.');
                        c.note = args.note;
                    }
                    if (typeof args.archived === 'boolean')
                        c.archived = args.archived;
                    if (typeof args.starred === 'boolean')
                        c.starred = args.starred;
                    result = { updated: true };
                    break;
                }
                case 'capture.delete':
                    if (args.confirm !== 'DELETE')
                        throw new Error('Deletion confirmation required.');
                    capture();
                    data.captures = data.captures.filter(c => c.captureId !== args.captureId);
                    delete data.memberships[String(args.captureId)];
                    result = { deleted: true };
                    break;
                case 'capture.route': {
                    const c = capture();
                    const d = data.destinations.find(d => d.id === args.destinationId);
                    if (!d || d.kind !== 'collection' || !d.enabled || d.revision !== args.destinationRevision)
                        throw new Error('Choose an enabled local list.');
                    const ids = data.memberships[c.captureId] ?? [];
                    data.memberships[c.captureId] = [...new Set([...ids, d.id])];
                    result = { saved: true, deliveryId: null };
                    break;
                }
                case 'destination.save': {
                    const d = validateDestination(args.destination);
                    if (d.kind !== 'collection')
                        throw new Error('Configure application consumers in the native companion.');
                    const old = data.destinations.find(x => x.id === d.id);
                    if (old && old.revision !== d.revision)
                        throw new Error('Destination has changed.');
                    if (d.id === 'inbox' && (!d.enabled || d.parentId))
                        throw new Error('Inbox must remain enabled at the root.');
                    const seen = new Set([d.id]);
                    let parent = d.parentId;
                    while (parent) {
                        if (seen.has(parent))
                            throw new Error('Hierarchy cycle is not allowed.');
                        seen.add(parent);
                        const p = data.destinations.find(x => x.id === parent);
                        if (!p)
                            throw new Error('Parent not found.');
                        parent = p.parentId;
                    }
                    if (old) {
                        d.revision = old.revision + (old.enabled !== d.enabled || JSON.stringify(old.accepts) !== JSON.stringify(d.accepts) ? 1 : 0);
                        Object.assign(old, d);
                    }
                    else
                        data.destinations.push(d);
                    result = d;
                    break;
                }
                case 'export.page': {
                    const p = page(data, { ...args, limit: 1 });
                    result = { items: p.items.map(c => ({ capture: c, deliveries: [], events: [] })), nextCursor: p.nextCursor };
                    break;
                }
                case 'sandbox.seed': {
                    if (data.captures.length)
                        throw new Error('Sample data is only available in an empty sandbox.');
                    const lists = [{ id: 'reading', name: 'Reading' }, { id: 'vocabulary', name: 'Vocabulary' }, { id: 'engineering', name: 'Engineering' }].map((d, i) => ({ ...INBOX, ...d, position: i + 1 }));
                    for (const d of lists)
                        if (!data.destinations.some(x => x.id === d.id))
                            data.destinations.push(d);
                    const samples: [
                        string,
                        string,
                        string,
                        string
                    ][] = [
                        ['A good capture tool gets out of the way. Save the thought now; decide what to do with it later.', 'inbox', 'Designing quiet software', 'A useful product principle.'],
                        ['epistemic humility', 'vocabulary', 'A vocabulary notebook', 'Look up the distinction between uncertainty and indecision.'],
                        ['https://example.com/notes/local-first-design', 'reading', 'Reading list', ''],
                        ['Keep the source, not just the snippet. A useful reference should still make sense when you return to it next week.', 'engineering', 'A note on provenance', 'Preserve source URLs only when deliberately captured.'],
                        ['Idempotency: retrying the same operation should not create a second result. A new intentional capture is a different operation.', 'engineering', 'Reliable local queues', ''],
                        ['A list can be a destination by itself. It does not need to be attached to another application.', 'inbox', 'Product notes', ''],
                        ['相互運用性 · interoperability\nDifferent tools, one understandable contract.', 'vocabulary', 'A shared vocabulary', 'Unicode and line breaks stay intact.'],
                        ['https://example.com/library/attention-and-memory', 'reading', 'Attention and memory', 'Read this over the weekend.']
                    ];
                    samples.forEach(([text, id, title, note], i) => { const d = data.destinations.find(x => x.id === id)!; const c = makeCapture(text, d, { adapter: 'edge', title, pageUrl: 'https://example.com/notes' }, text.startsWith('https://') ? 'link' : 'text', note); const at = Date.now() - [180000, 1200000, 3600000, 5400000, 86400000, 90000000, 172800000, 259200000][i]!; c.capturedAt = at; data.captures.push({ ...c, acceptedAt: at, producer: 'synthetic-sandbox', archived: false, starred: i === 1, destinationName: d.name, status: 'saved' }); data.memberships[c.captureId] = [d.id]; });
                    result = { seeded: samples.length };
                    break;
                }
                default: throw new Error('This operation requires the Windows companion. The browser sandbox does not simulate authorization or delivery.');
            }
            return result as T;
        }, writing);
    }
    async copy(text: string): Promise<void> { await navigator.clipboard.writeText(text); }
    async saveFile(name: string, content: string): Promise<boolean> { saveBrowserFile(name, content); return true; }
    async backup(): Promise<string | null> { throw new Error('Database backup requires the native companion. Export works in this browser sandbox.'); }
    async restore(): Promise<string | null> { throw new Error('Database restore requires the native companion.'); }
    async openUrl(url: string): Promise<void> {
        if (!safeUrl(url))
            throw new Error('Only HTTP and HTTPS sources may be opened.');
        window.open(url, '_blank', 'noopener,noreferrer');
    }
    async startup(_enabled: boolean): Promise<boolean> { throw new Error('Windows startup settings are only available in the native companion.'); }
}
