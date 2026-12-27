export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
    const n = document.createElement(tag);
    if (cls)
        n.className = cls;
    if (text)
        n.textContent = text;
    return n;
}
const PATHS: Record<string, string> = {
    inbox: 'M4 4h16v16H4z M4 13h5l2 3h2l2-3h5',
    star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z',
    clock: 'M12 8v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
    alert: 'm12 3 10 18H2z M12 9v5 M12 17h.01',
    archive: 'M4 9h16v12H4z M3 3h18v6H3z M10 13h4',
    folder: 'M3 6V4h6l2 2h10v14H3z',
    settings: 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
    arrow: 'M5 12h14 M13 6l6 6-6 6', plus: 'M12 5v14 M5 12h14', search: 'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
    link: 'm10 13 4-4 M8 16l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M14 8l2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',
    text: 'M4 5h16 M4 10h16 M4 15h12 M4 20h9', copy: 'M9 9h12v12H9z M15 9V3H3v12h6', close: 'M6 6l12 12 M18 6 6 18',
    check: 'm4 12 5 5L20 6', chevron: 'm9 5 7 7-7 7', download: 'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
    refresh: 'M20 7V2 M20 7h-5 M4 17v5 M4 17h5 M5 7a8 8 0 0 1 14-1 M19 17a8 8 0 0 1-14 1',
    shield: 'm12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6z M8 12l3 3 5-6', external: 'M14 3h7v7 M21 3l-12 12 M10 3H3v18h18v-7',
    pause: 'M8 5v14 M16 5v14', trash: 'M3 6h18 M8 6V3h8v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
    bolt: 'm13 2-9 12h7l-1 8 10-12h-7z', menu: 'M3 6h18 M3 12h18 M3 18h18'
};
export function icon(name: string, size = 18): SVGSVGElement { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size)); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.6'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(svg.namespaceURI, 'path'); p.setAttribute('d', PATHS[name] ?? PATHS.inbox!); svg.append(p); return svg; }
export function button(label: string, fn: () => void | Promise<void>, cls = 'button', symbol?: string): HTMLButtonElement {
    const b = el('button', cls);
    b.type = 'button';
    if (symbol)
        b.append(icon(symbol));
    b.append(document.createTextNode(label));
    b.onclick = () => {
        const result = fn();
        if (result instanceof Promise)
            void result;
    };
    return b;
}
export function iconButton(label: string, symbol: string, fn: () => void | Promise<void>): HTMLButtonElement { const b = button('', fn, 'icon-button', symbol); b.setAttribute('aria-label', label); b.title = label; return b; }
export function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
    input.setAttribute('aria-label', label);
    const n = el('label', 'form-field');
    n.append(el('span', 'field-label', label), input);
    if (hint)
        n.append(el('small', 'muted', hint));
    return n;
}
export function input(value = '', placeholder = ''): HTMLInputElement { const n = el('input', 'input'); n.value = value; n.placeholder = placeholder; return n; }
export function option(value: string, label: string): HTMLOptionElement { const n = el('option', '', label); n.value = value; return n; }
export function checkbox(label: string, checked = false): {
    element: HTMLElement;
    input: HTMLInputElement;
} { const n = el('label', 'check-field'), i = el('input'); i.type = 'checkbox'; i.checked = checked; n.append(i, document.createTextNode(label)); return { element: n, input: i }; }
export function relativeTime(at: number): string {
    const mins = Math.max(0, Math.floor((Date.now() - at) / 60000));
    if (mins < 1)
        return 'Just now';
    if (mins < 60)
        return `${mins}m ago`;
    if (mins < 1440)
        return `${Math.floor(mins / 60)}h ago`;
    return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export function dayLabel(at: number): string {
    const date = new Date(at), today = new Date();
    if (date.toDateString() === today.toDateString())
        return 'Today';
    today.setDate(today.getDate() - 1);
    if (date.toDateString() === today.toDateString())
        return 'Yesterday';
    return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
}
export function truncate(s: string, n = 160): string { return s.length > n ? s.slice(0, n) + '…' : s; }
export function saveBrowserFile(name: string, content: string): void { const url = URL.createObjectURL(new Blob([content], { type: 'application/json' })); const a = el('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
