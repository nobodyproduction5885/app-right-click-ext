/** Versioned, content-bounded capture contract. No executable action definitions. */
export const VERSION = 1 as const;
export const MAX_TEXT_BYTES = 128 * 1024;
export const MAX_MESSAGE_BYTES = 256 * 1024;
export const HOST = 'com.nobodyworld.capture';
export type Kind = 'text' | 'link';
export type DestinationKind = 'collection' | 'application';
export interface Source {
    adapter: 'edge' | 'manual' | 'cli';
    pageUrl?: string;
    frameUrl?: string;
    linkUrl?: string;
    title?: string;
}
export interface Capture {
    protocolVersion: 1;
    requestId: string;
    captureId: string;
    kind: Kind;
    content: string;
    capturedAt: number;
    source: Source;
    destinationId: string;
    destinationRevision: number;
    note: string;
}
export interface Destination {
    id: string;
    name: string;
    kind: DestinationKind;
    revision: number;
    pinned: boolean;
    enabled: boolean;
    parentId: string | null;
    consumerId: string | null;
    action: string;
    target: string;
    accepts: Kind[];
    position: number;
}
export interface Receipt {
    requestId: string;
    captureId: string;
    acceptedAt: number;
    deliveryId: string | null;
    state: 'accepted';
}
export interface RpcRequest {
    v: 1;
    id: string;
    op: string;
    args: Record<string, unknown>;
    token?: string;
}
export type RpcResponse = {
    v: 1;
    id: string;
    ok: true;
    result: unknown;
} | {
    v: 1;
    id: string;
    ok: false;
    error: {
        code: string;
        message: string;
        retryable: boolean;
    };
};
export interface CaptureRow extends Capture {
    acceptedAt: number;
    archived: boolean;
    starred: boolean;
    destinationName: string;
    status: string;
    producer: string;
}
export interface Delivery {
    id: string;
    captureId: string;
    destinationId: string;
    state: string;
    attempts: number;
    resultRef: string | null;
    errorCode: string | null;
    createdAt: number;
    updatedAt: number;
    claimUntil: number | null;
}
export interface EventRow {
    id: number;
    deliveryId: string | null;
    kind: string;
    at: number;
    code: string | null;
}
export interface Client {
    id: string;
    name: string;
    role: string;
    active: boolean;
    grants: string[];
    createdAt: number;
}
export class ContractError extends Error {
    constructor(public code: string, message: string) { super(message); this.name = 'ContractError'; }
}
export function bytes(s: string): number { return new TextEncoder().encode(s).byteLength; }
export function record(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
export function text(value: unknown, name: string, max = 512): string {
    if (typeof value !== 'string' || bytes(value) > max)
        throw new ContractError('INVALID', `${name} must be text within ${max} UTF-8 bytes.`);
    return value;
}
export function validId(value: unknown): value is string { return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(value); }
export function safeUrl(value: string): boolean {
    try {
        const u = new URL(value);
        return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password && bytes(value) <= 8192;
    }
    catch {
        return false;
    }
}
export function redactUrl(value: unknown, policy: 'none' | 'origin' | 'clean' | 'full'): string | undefined {
    if (typeof value !== 'string' || !safeUrl(value) || policy === 'none')
        return undefined;
    const u = new URL(value);
    if (policy === 'origin')
        return u.origin;
    if (policy === 'clean') {
        u.search = '';
        u.hash = '';
    }
    return u.href;
}
export function validateCapture(value: unknown): Capture {
    if (!record(value))
        throw new ContractError('INVALID', 'Capture must be an object.');
    const allowed = ['protocolVersion', 'requestId', 'captureId', 'kind', 'content', 'capturedAt', 'source', 'destinationId', 'destinationRevision', 'note'];
    if (Object.keys(value).some(k => !allowed.includes(k)))
        throw new ContractError('INVALID', 'Unknown capture field.');
    if (value.protocolVersion !== VERSION)
        throw new ContractError('VERSION', 'Unsupported protocol version.');
    for (const field of ['requestId', 'captureId', 'destinationId'])
        if (!validId(value[field]))
            throw new ContractError('INVALID', `Invalid ${field}.`);
    if (value.kind !== 'text' && value.kind !== 'link')
        throw new ContractError('INVALID', 'Unsupported capture kind.');
    const content = text(value.content, 'Content', MAX_TEXT_BYTES);
    if (!content.trim())
        throw new ContractError('EMPTY', 'Select text or a link first.');
    if (value.kind === 'link' && !safeUrl(content))
        throw new ContractError('SCHEME', 'Only HTTP and HTTPS links are accepted.');
    if (!Number.isSafeInteger(value.capturedAt) || Number(value.capturedAt) < 0)
        throw new ContractError('INVALID', 'Invalid capture time.');
    if (!Number.isSafeInteger(value.destinationRevision) || Number(value.destinationRevision) < 1)
        throw new ContractError('INVALID', 'Invalid destination revision.');
    if (!record(value.source))
        throw new ContractError('INVALID', 'Source is required.');
    const src = value.source;
    if (!['edge', 'manual', 'cli'].includes(String(src.adapter)))
        throw new ContractError('INVALID', 'Invalid source adapter.');
    if (Object.keys(src).some(k => !['adapter', 'title', 'pageUrl', 'frameUrl', 'linkUrl'].includes(k)))
        throw new ContractError('INVALID', 'Unknown source field.');
    if (src.title !== undefined)
        text(src.title, 'Title', 1024);
    for (const key of ['pageUrl', 'frameUrl', 'linkUrl'])
        if (src[key] !== undefined && (typeof src[key] !== 'string' || !safeUrl(src[key])))
            throw new ContractError('SCHEME', 'Invalid source URL.');
    text(value.note, 'Note', 8192);
    if (bytes(JSON.stringify(value)) > MAX_MESSAGE_BYTES - 2048)
        throw new ContractError('TOO_LARGE', 'Capture envelope is too large.');
    return value as unknown as Capture;
}
export const INBOX: Destination = { id: 'inbox', name: 'Inbox', kind: 'collection', revision: 1, pinned: true, enabled: true, parentId: null, consumerId: null, action: 'collect', target: '', accepts: ['text', 'link'], position: 0 };
export function validateDestination(value: unknown): Destination {
    if (!record(value) || !validId(value.id))
        throw new ContractError('INVALID', 'Invalid destination.');
    const fields = ['id', 'name', 'kind', 'revision', 'pinned', 'enabled', 'parentId', 'consumerId', 'action', 'target', 'accepts', 'position'];
    if (Object.keys(value).some(k => !fields.includes(k)))
        throw new ContractError('INVALID', 'Unknown destination field.');
    const rawName = text(value.name, 'Destination name', 160);
    const name = rawName.trim();
    if (!name || /[\r\n\t]/.test(rawName))
        throw new ContractError('INVALID', 'Use a single-line destination name.');
    if (value.kind !== 'collection' && value.kind !== 'application')
        throw new ContractError('INVALID', 'Invalid destination kind.');
    if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 1)
        throw new ContractError('INVALID', 'Invalid revision.');
    if (typeof value.pinned !== 'boolean' || typeof value.enabled !== 'boolean')
        throw new ContractError('INVALID', 'Invalid destination flags.');
    if (!Array.isArray(value.accepts) || value.accepts.length < 1 || value.accepts.length > 2 || new Set(value.accepts).size !== value.accepts.length || value.accepts.some(k => k !== 'text' && k !== 'link'))
        throw new ContractError('INVALID', 'Invalid input kinds.');
    if (value.parentId !== null && !validId(value.parentId))
        throw new ContractError('INVALID', 'Invalid parent.');
    if (value.consumerId !== null && !validId(value.consumerId))
        throw new ContractError('INVALID', 'Invalid consumer.');
    text(value.action, 'Action', 96);
    text(value.target, 'Target', 512);
    if (!Number.isSafeInteger(value.position))
        throw new ContractError('INVALID', 'Invalid position.');
    if (value.kind === 'application' && (!value.consumerId || !validId(value.action)))
        throw new ContractError('INVALID', 'Application destinations need a consumer and action.');
    return { ...value, name } as unknown as Destination;
}
export function validateReceipt(value: unknown, capture: Capture): Receipt {
    if (!record(value) || value.state !== 'accepted' || value.requestId !== capture.requestId || value.captureId !== capture.captureId || !Number.isSafeInteger(value.acceptedAt) || Number(value.acceptedAt) < 0 || (value.deliveryId !== null && !validId(value.deliveryId)))
        throw new ContractError('BAD_RECEIPT', 'Invalid companion receipt. Capture remains in this browser.');
    return value as unknown as Receipt;
}
export function parseReply(value: unknown, id: string): unknown {
    if (!record(value) || value.v !== 1 || value.id !== id || typeof value.ok !== 'boolean')
        throw new ContractError('BAD_REPLY', 'Invalid native reply.');
    if (!value.ok) {
        const error = record(value.error) ? value.error : {};
        throw new ContractError(String(error.code ?? 'NATIVE'), String(error.message ?? 'Native request failed.'));
    }
    return value.result;
}
export function makeCapture(content: string, destination: Destination, source: Source = { adapter: 'manual' }, kind: Kind = 'text', note = ''): Capture {
    return validateCapture({ protocolVersion: VERSION, requestId: crypto.randomUUID(), captureId: crypto.randomUUID(), content, kind, capturedAt: Date.now(), source, destinationId: destination.id, destinationRevision: destination.revision, note });
}
export function backoff(attempt: number): number { return Math.min(15 * 60000, 60000 * 2 ** Math.min(Math.max(attempt - 1, 0), 4)); }
export function destinationPath(destination: Destination, catalog: Destination[]): string {
    const names = [destination.name], seen = new Set([destination.id]);
    let current = destination;
    while (current.parentId) {
        const p = catalog.find(d => d.id === current.parentId);
        if (!p || seen.has(p.id))
            break;
        names.unshift(p.name);
        seen.add(p.id);
        current = p;
    }
    return names.join(' / ');
}
/** Stable data comparison only; this is not a signature or an authentication primitive. */
export function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object')
        return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value))
        return '[' + value.map(canonicalJson).join(',') + ']';
    return '{' + Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
}
