import React, { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { Workbench } from '../../../packages/workbench/src/workbench';
import type { Bridge } from '../../../packages/workbench/src/types';
import '../../../packages/workbench/src/workbench.css';
const bridge: Bridge = {
    mode: 'native', call: <T,>(op: string, args: Record<string, unknown> = {}) => invoke<T>('owner_call', { op, args }),
    copy: text => invoke('copy_text', { text }), saveFile: (name, content) => invoke('save_text', { name, content }),
    backup: () => invoke('backup_database'), restore: () => invoke('restore_database'),
    openUrl: url => invoke('open_source', { url }), startup: enabled => invoke('set_startup', { enabled })
};
function App() {
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!root.current)
            return;
        const app = new Workbench(root.current, bridge);
        return () => app.destroy();
    }, []);
    return <div ref={root}/>;
}
const node = document.getElementById('app');
if (!node)
    throw new Error('Application mount is missing.');
createRoot(node).render(<App />);
