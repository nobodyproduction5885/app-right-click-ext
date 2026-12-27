import type { Capture, CaptureRow, Destination, Delivery, EventRow, Client } from '../../protocol/src/index.js';
export type { Capture, CaptureRow, Destination, Delivery, EventRow, Client };
export interface Bridge {
    mode: 'native' | 'sandbox';
    call<T = unknown>(op: string, args?: Record<string, unknown>): Promise<T>;
    copy(text: string): Promise<void>;
    saveFile(name: string, content: string): Promise<boolean>;
    backup(): Promise<string | null>;
    restore(): Promise<string | null>;
    openUrl(url: string): Promise<void>;
    startup(enabled: boolean): Promise<boolean>;
}
export interface Overview {
    total: number;
    pending: number;
    blocked: number;
    staged: number;
    paused: boolean;
    sqliteVersion?: string;
    protocolVersion: number;
}
export interface Page {
    items: CaptureRow[];
    nextCursor: {
        at: number;
        id: string;
    } | null;
}
export interface Detail {
    capture: CaptureRow;
    deliveries: Delivery[];
    events: EventRow[];
}
export interface Stage {
    id: string;
    captureId: string;
    destinationId: string;
    destinationName: string;
    agent: string;
    createdAt: number;
}
