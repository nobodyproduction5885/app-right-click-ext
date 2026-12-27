import { Workbench } from './workbench.js';
import { SandboxBridge } from './sandbox.js';
const bridge = new SandboxBridge();
if (new URLSearchParams(location.search).get('sample') === '1') {
    const overview = await bridge.call<{
        total: number;
    }>('overview');
    if (!overview.total)
        await bridge.call('sandbox.seed');
}
const workbench = new Workbench(document.querySelector<HTMLElement>('#app')!, bridge);
window.addEventListener('pagehide', () => workbench.destroy(), { once: true });
