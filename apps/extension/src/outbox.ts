import { type Capture, type Receipt, bytes, ContractError, backoff, canonicalJson } from '../../../packages/protocol/src/index.js';
export interface Pending {
    id: string;
    capture: Capture;
    attempts: number;
    nextAttempt: number;
    lastError: string | null;
    size: number;
    blocked: boolean;
    /** Null means never sent; absent means a legacy handoff with unknown ownership. */
    producerId?: string | null;
}
export interface Draft {
    id: string;
    capture: Capture;
    size: number;
}
const DB = 'nobodyworld-capture-outbox';
const MAX_COUNT = 500, MAX_BYTES = 16 * 1024 * 1024;
function request<T>(r: IDBRequest<T>): Promise<T> { return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error ?? new Error('Browser storage failed.')); }); }
function done(tx: IDBTransaction): Promise<void> { return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error ?? new Error('Browser storage failed.')); tx.onabort = () => reject(tx.error ?? new Error('Browser storage was not committed.')); }); }
export async function openOutbox(): Promise<IDBDatabase> {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
        for (const name of ['pending', 'drafts', 'receipts'])
            if (!r.result.objectStoreNames.contains(name))
                r.result.createObjectStore(name, { keyPath: 'id' });
    };
    const db = await request(r);
    db.onversionchange = () => db.close();
    return db;
}
async function transaction<T>(names: string[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    const db = await openOutbox();
    const tx = db.transaction(names, mode, { durability: 'strict' });
    const completion = done(tx);
    completion.catch(() => { });
    try {
        const result = await fn(tx);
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
async function capacity(tx: IDBTransaction, size: number, replacing?: string): Promise<void> {
    const [a, b] = await Promise.all([request<Pending[]>(tx.objectStore('pending').getAll()), request<Draft[]>(tx.objectStore('drafts').getAll())]);
    const rows = [...a, ...b].filter(r => r.id !== replacing);
    if (rows.length >= MAX_COUNT || rows.reduce((n, r) => n + r.size, 0) + size > MAX_BYTES)
        throw new ContractError('OUTBOX_FULL', 'Browser queue is full. Retry or export pending captures; nothing was removed.');
}
export async function enqueue(capture: Capture, draftId?: string): Promise<void> {
    await transaction(['pending', 'drafts'], 'readwrite', async (tx) => {
        const existing = await request<Pending | undefined>(tx.objectStore('pending').get(capture.requestId));
        if (existing) {
            if (canonicalJson(existing.capture) !== canonicalJson(capture))
                throw new ContractError('CONFLICT', 'Request ID already contains different material.');
            return;
        }
        if (draftId) {
            const draft = await request<Draft | undefined>(tx.objectStore('drafts').get(draftId));
            if (!draft || draft.id !== capture.requestId)
                throw new ContractError('NOT_FOUND', 'Draft no longer exists. It was not recreated.');
        }
        const size = bytes(JSON.stringify(capture));
        await capacity(tx, size, draftId);
        tx.objectStore('pending').put({ id: capture.requestId, capture, attempts: 0, nextAttempt: 0, lastError: null, size, blocked: false, producerId: null } satisfies Pending);
        if (draftId)
            tx.objectStore('drafts').delete(draftId);
    });
}
/** Persist producer ownership before any native request can be accepted.
 * Old unbound rows are deliberately held: a worker may have stopped before recording a failure.
 */
export async function prepareAttempt(id: string, producerId: string): Promise<Pending | undefined> {
    return transaction(['pending'], 'readwrite', async (tx) => {
        const item = await request<Pending | undefined>(tx.objectStore('pending').get(id));
        if (!item || item.blocked || item.nextAttempt > Date.now())
            return undefined;
        if (item.producerId === undefined)
            throw new ContractError('LEGACY_HANDOFF', 'Legacy pending capture needs reconciliation before retry. Export it; do not silently assign a new producer.');
        if (!producerId)
            throw new ContractError('UNAUTHORIZED', 'Pair this browser before sending captures.');
        if (item.producerId !== null && item.producerId !== producerId)
            throw new ContractError('PRODUCER_CHANGED', 'This capture belongs to a previous pairing. Reconcile its receipt before creating another submission.');
        const bound = { ...item, producerId };
        tx.objectStore('pending').put(bound);
        return bound;
    });
}
export async function saveDraft(capture: Capture): Promise<string> {
    await transaction(['pending', 'drafts'], 'readwrite', async (tx) => { const size = bytes(JSON.stringify(capture)); await capacity(tx, size, capture.requestId); tx.objectStore('drafts').put({ id: capture.requestId, capture, size }); });
    return capture.requestId;
}
export async function getDraft(id: string): Promise<Draft | undefined> { return transaction(['drafts'], 'readonly', tx => request(tx.objectStore('drafts').get(id))); }
export async function listPending(): Promise<Pending[]> { return transaction(['pending'], 'readonly', tx => request<Pending[]>(tx.objectStore('pending').getAll())).then(a => a.sort((x, y) => x.capture.capturedAt - y.capture.capturedAt)); }
export async function listDrafts(): Promise<Draft[]> { return transaction(['drafts'], 'readonly', tx => request<Draft[]>(tx.objectStore('drafts').getAll())); }
export async function listReceipts(): Promise<(Receipt & {
    id: string;
    destinationName: string;
})[]> {
    return transaction(['receipts'], 'readonly', tx => request<(Receipt & {
        id: string;
        destinationName: string;
    })[]>(tx.objectStore('receipts').getAll())).then(a => a.sort((x, y) => y.acceptedAt - x.acceptedAt));
}
export async function acknowledge(item: Pending, receipt: Receipt, destinationName: string): Promise<void> {
    await transaction(['pending', 'receipts'], 'readwrite', async (tx) => {
        tx.objectStore('receipts').put({ ...receipt, id: item.id, destinationName });
        tx.objectStore('pending').delete(item.id);
        const rows = await request<(Receipt & {
            id: string;
        })[]>(tx.objectStore('receipts').getAll());
        rows.sort((a, b) => b.acceptedAt - a.acceptedAt);
        for (const r of rows.slice(50))
            tx.objectStore('receipts').delete(r.id);
    });
}
export async function fail(item: Pending, code: string): Promise<void> {
    await transaction(['pending'], 'readwrite', async (tx) => {
        const current = await request<Pending | undefined>(tx.objectStore('pending').get(item.id));
        if (!current)
            return;
        const attempts = current.attempts + 1;
        const blocked = ['INVALID', 'EMPTY', 'SCHEME', 'TOO_LARGE', 'CONFLICT', 'VERSION', 'DESTINATION_CHANGED', 'DESTINATION_DISABLED', 'FORBIDDEN', 'REVOKED', 'BAD_RECEIPT', 'PRODUCER_CHANGED', 'LEGACY_HANDOFF'].includes(code);
        tx.objectStore('pending').put({ ...current, attempts, lastError: code, nextAttempt: Date.now() + backoff(attempts), blocked });
    });
}
export async function discard(id: string, kind: 'pending' | 'drafts'): Promise<void> { await transaction([kind], 'readwrite', async (tx) => { tx.objectStore(kind).delete(id); }); }
export async function retryAll(): Promise<void> {
    await transaction(['pending'], 'readwrite', async (tx) => {
        const rows = await request<Pending[]>(tx.objectStore('pending').getAll());
        for (const row of rows)
            tx.objectStore('pending').put({ ...row, nextAttempt: 0, blocked: false });
    });
}
