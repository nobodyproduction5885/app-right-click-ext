declare namespace chrome {
    interface Tab {
        id?: number;
        title?: string;
        url?: string;
        incognito?: boolean;
    }
    interface Sender {
        id?: string;
        url?: string;
        tab?: Tab;
    }
    interface ClickInfo {
        menuItemId: string | number;
        selectionText?: string;
        pageUrl?: string;
        frameUrl?: string;
        linkUrl?: string;
        editable?: boolean;
    }
    interface MenuItem {
        id: string;
        title?: string;
        parentId?: string;
        contexts?: string[];
        type?: 'normal' | 'separator';
        enabled?: boolean;
    }
    interface Event<T extends (...args: never[]) => unknown> {
        addListener(callback: T): void;
    }
    namespace runtime {
        const id: string;
        function getURL(path: string): string;
        function sendNativeMessage(host: string, message: unknown): Promise<unknown>;
        function sendMessage(message: unknown): Promise<unknown>;
        function openOptionsPage(): Promise<void>;
        const onInstalled: Event<() => void>;
        const onStartup: Event<() => void>;
        const onMessage: Event<(message: unknown, sender: Sender, respond: (response: unknown) => void) => boolean | void>;
    }
    namespace storage {
        const local: {
            get(keys: string | string[] | null): Promise<Record<string, unknown>>;
            set(values: Record<string, unknown>): Promise<void>;
            remove(keys: string | string[]): Promise<void>;
            setAccessLevel(options: {
                accessLevel: 'TRUSTED_CONTEXTS';
            }): Promise<void>;
        };
    }
    namespace contextMenus {
        function create(item: MenuItem): string | number;
        function removeAll(): Promise<void>;
        const onClicked: Event<(info: ClickInfo, tab?: Tab) => void>;
    }
    namespace action {
        function setBadgeText(options: {
            text: string;
        }): Promise<void>;
        function setBadgeBackgroundColor(options: {
            color: string;
        }): Promise<void>;
        function setTitle(options: {
            title: string;
        }): Promise<void>;
    }
    namespace alarms {
        function get(name: string): Promise<{
            name: string;
        } | undefined>;
        function create(name: string, info: {
            periodInMinutes?: number;
            delayInMinutes?: number;
        }): Promise<void>;
        const onAlarm: Event<(alarm: {
            name: string;
        }) => void>;
    }
    namespace windows {
        function create(options: {
            url: string;
            type: 'popup';
            width: number;
            height: number;
            focused: boolean;
        }): Promise<unknown>;
        function getCurrent(): Promise<{
            id?: number;
        }>;
        function remove(id: number): Promise<void>;
    }
    namespace tabs {
        function create(options: {
            url: string;
        }): Promise<unknown>;
    }
}
