"""Offline rendered-UI acceptance. Does NOT claim native, installed-Edge or IndexedDB acceptance.
Chromium's managed policy in the build container blocks URLs and extension installation.
The harness uses authored HTML in about:blank plus an injected in-memory storage adapter.
It does not alter browser policy or access any external site.
"""
from pathlib import Path
from datetime import datetime, timezone
import json, os, shutil, subprocess, sys
from playwright.sync_api import sync_playwright, expect
ROOT=Path(__file__).resolve().parents[1]
OUTPUT=ROOT/'.web-test'/'evidence'
OUTPUT.mkdir(parents=True,exist_ok=True)
subprocess.run(['node','tools/browser-fixture.mjs'],cwd=ROOT,check=True)
fixture=(ROOT/'.web-test/fixture.html').read_text(encoding='utf-8')
checks=[]
def passed(name):
    checks.append({'name':name,'status':'passed'});print('PASS',name,flush=True)
with sync_playwright() as p:
    executable=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium') or shutil.which('chrome')
    if not executable: raise SystemExit('CHROMIUM_PATH is required; missing browser is not a pass.')
    browser=p.chromium.launch(executable_path=executable,headless=True,args=['--no-sandbox'] if sys.platform!='win32' else [])
    page=browser.new_page(viewport={'width':1440,'height':1000})
    page.set_default_timeout(7000)
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    page.set_content(fixture);page.wait_for_function('window.__testReady===true')
    expect(page.locator('.capture-row')).to_have_count(8)
    expect(page.get_by_text('Browser sandbox · no native connection')).to_be_visible()
    passed('Initial rendered Inbox and explicit sandbox boundary')
    page.locator('.capture-row').first.click()
    expect(page.locator('.original-content')).to_contain_text('A good capture tool')
    passed('Selection renders exact original content and source')
    page.get_by_label('Note for this capture').fill('A note with literal <script> markup and 🪐')
    page.get_by_role('button',name='Save note',exact=True).click()
    page.wait_for_function("window.__testStorage().captures.some(c=>c.note.includes('literal <script>'))")
    passed('Note editor saves through the shared bridge without executing content')
    page.screenshot(path=str(OUTPUT/'inbox-detail-desktop.png'),full_page=True)
    page.get_by_role('button',name='New capture',exact=True).click()
    page.get_by_role('button',name='Save capture',exact=True).click()
    expect(page.locator('dialog .form-error')).to_contain_text('Select text')
    passed('Empty capture is rejected without closing the editor')
    exact='A new exact capture\n🪐 相互運用性\n<script>window.__injected=true</script>'
    page.get_by_label('Content',exact=True).fill(exact)
    page.get_by_label('Note',exact=True).fill('Synthetic browser acceptance data')
    page.get_by_role('button',name='Save capture',exact=True).click()
    expect(page.locator('dialog')).to_have_count(0)
    expect(page.locator('.original-content')).to_have_text(exact)
    assert not page.evaluate('Boolean(window.__injected)')
    passed('Manual capture preserves Unicode, lines, and untrusted markup')
    page.get_by_role('button',name='Star capture',exact=True).click()
    expect(page.get_by_role('button',name='Remove star',exact=True)).to_be_visible()
    passed('Star toggles persistent-domain state through the bridge')
    page.get_by_role('button',name='New list',exact=True).click()
    page.get_by_label('Name',exact=True).fill('Research acceptance')
    page.get_by_role('button',name='Save destination',exact=True).click()
    expect(page.locator('dialog')).to_have_count(0)
    page.wait_for_function("window.__testStorage().destinations.some(d=>d.name==='Research acceptance')")
    passed('User-created local collection is functional')
    page.get_by_role('button',name='Send to…',exact=True).click()
    page.get_by_label('Destination',exact=True).select_option(label='Research acceptance')
    page.get_by_role('button',name='Send capture',exact=True).click()
    expect(page.locator('dialog')).to_have_count(0)
    assert page.evaluate("Object.values(window.__testStorage().memberships).some(ids=>ids.length===2)")
    passed('Routing into another local list creates membership, not a duplicate capture')
    page.get_by_role('button',name='Archive capture',exact=True).click()
    page.wait_for_function('window.__testStorage().captures.some(c=>c.archived)')
    page.get_by_role('button',name='Archive',exact=True).click()
    expect(page.locator('.capture-row')).to_have_count(1)
    page.locator('.capture-row').first.click()
    page.get_by_role('button',name='Restore from archive',exact=True).click()
    page.wait_for_function('window.__testStorage().captures.every(c=>!c.archived)')
    passed('Archive and restore preserve the capture')
    page.get_by_role('button',name='All captures',exact=False).first.click()
    expect(page.locator('.capture-row')).to_have_count(9)
    page.get_by_label('Search captures').fill('epistemic')
    expect(page.locator('.capture-row')).to_have_count(1)
    page.get_by_label('Search captures').fill('')
    expect(page.locator('.capture-row')).to_have_count(9)
    passed('Search filters and clears without stale results')
    page.get_by_role('button',name='New capture',exact=True).click()
    page.keyboard.press('Escape')
    expect(page.locator('dialog')).to_have_count(0)
    page.locator('h1').click();page.keyboard.press('/')
    expect(page.get_by_label('Search captures')).to_be_focused()
    passed('Keyboard shortcut and native-dialog Escape behavior')
    # No browser download-policy bypass. Capture the user-requested export in a test sink.
    page.evaluate("window.__testBridge.saveFile=async(name,content)=>{window.__exported={name,content};return true;}")
    page.get_by_role('button',name='Export captures',exact=True).click()
    page.wait_for_function('Boolean(window.__exported)')
    exported=json.loads(page.evaluate('window.__exported.content'))
    assert exported['format']=='nobodyworld-captures/1' and len(exported['items'])==9
    passed('Export serializes exact records through a test-only save sink')
    page.get_by_role('button',name='Import',exact=True).click()
    page.get_by_label('Capture file').set_input_files({'name':'capture-export.json','mimeType':'application/json','buffer':json.dumps(exported).encode()})
    page.get_by_role('button',name='Import into Inbox',exact=True).click()
    expect(page.locator('dialog')).to_have_count(0)
    expect(page.locator('.capture-row')).to_have_count(18)
    passed('Structured import validates export fields and creates distinct copies')
    # Actual workbench teardown/remount; only the injected memory store persists here.
    page.evaluate("window.__workbench.destroy();window.__workbench=new (window.__fixtureModules('packages/workbench/src/workbench.js').Workbench)(document.getElementById('app'),window.__testBridge)")
    expect(page.locator('.capture-row')).to_have_count(18)
    passed('Workbench remount recovers through the storage interface (memory adapter only)')
    page.get_by_role('button',name='Settings',exact=True).click()
    page.get_by_role('button',name='Run storage check',exact=True).click()
    expect(page.locator('dialog')).to_contain_text('not connected')
    page.get_by_role('button',name='Close',exact=True).click()
    passed('Diagnostics distinguish sandbox from native storage')
    page.get_by_role('button',name='All captures',exact=False).first.click();page.locator('.capture-row').first.click()

    # Check real computed foreground/background pairs in both media modes;
    # layout-only screenshots cannot establish readable text on dark surfaces.
    contrast_pairs=[
        ('Workbench root',':root',':root'),
        ('Titlebar text','.wordmark','.titlebar'),
        ('Sidebar navigation','.nav-item.active','.nav-item.active'),
        ('Sidebar caption','.sidebar-caption','.sidebar'),
        ('Page subtitle','.page-subtitle','.main'),
        ('Selected capture text','.capture-row.selected .capture-excerpt','.capture-row.selected'),
        ('Capture detail','.original-content','.inspector'),
        ('Primary button','.button.primary','.button.primary'),
    ]
    def contrast_audit(pairs):
        return page.evaluate("""pairs => {
          const luminance = css => {
            const match = css.match(/rgba?\\(([^)]+)\\)/);
            if (!match) throw new Error('Unsupported computed color: ' + css);
            const channels = match[1].split(',').slice(0, 3).map(Number).map(value => {
              const normalized = value / 255;
              return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
            });
            return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
          };
          return pairs.map(([name, foregroundSelector, backgroundSelector]) => {
            const foreground = document.querySelector(foregroundSelector);
            const background = document.querySelector(backgroundSelector);
            if (!foreground || !background) throw new Error('Missing rendered contrast target: ' + name);
            const fg = getComputedStyle(foreground).color;
            const bg = getComputedStyle(background).backgroundColor;
            const a = luminance(fg), b = luminance(bg);
            return {name, foreground: fg, background: bg, ratio: (Math.max(a,b) + 0.05)/(Math.min(a,b) + 0.05)};
          });
        }""",pairs)
    def require_legible(pairs,mode):
        results=contrast_audit(pairs)
        low=[r for r in results if r['ratio'] < 4.5]
        assert not low,f'{mode} text contrast below 4.5: {low}'

    page.emulate_media(color_scheme='dark')
    assert page.evaluate("getComputedStyle(document.documentElement).colorScheme")=='dark'
    require_legible(contrast_pairs,'dark')
    page.get_by_role('button',name='New capture',exact=True).click()
    require_legible([('Dark modal text','dialog .modal-heading','dialog'),('Dark modal input','dialog .input','dialog .input')],'dark')
    page.keyboard.press('Escape')
    passed('Dark theme uses intentional readable text, surfaces, controls, and modal inputs')
    page.screenshot(path=str(OUTPUT/'inbox-dark.png'),full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')
    passed('Dark-theme desktop has no document-level horizontal overflow')

    page.emulate_media(color_scheme='light',reduced_motion='reduce')
    assert page.evaluate("getComputedStyle(document.documentElement).colorScheme")=='light'
    require_legible(contrast_pairs,'light')
    passed('Light theme remains readable across workbench surfaces')

    page.set_viewport_size({'width':720,'height':900});page.screenshot(path=str(OUTPUT/'inbox-compact.png'),full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')
    page.set_viewport_size({'width':390,'height':844});page.screenshot(path=str(OUTPUT/'inbox-narrow.png'),full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')
    passed('720px and 390px layouts retain controls without document overflow')
    assert not errors,errors
    passed('No uncaught browser JavaScript errors during tested journeys')
    version=browser.version;browser.close()
report={'timestamp':datetime.now(timezone.utc).isoformat(),'browser':version,'mode':'about:blank offline rendered UI; injected transactional memory adapter','checks':checks,'passed':len(checks),'failed':0,'notValidated':['Microsoft Edge installation/context menu','Browser IndexedDB persistence','Native Messaging and worker termination recovery','Windows process/ACL/installer/focus behavior','Tauri React wrapper and Rust runtime','Filesystem dialogs and clipboard OS permissions'],'policy':'Managed URL and extension blocklists were left unchanged.'}
(OUTPUT/'browser-ui.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'passed':len(checks),'failed':0,'mode':report['mode']},indent=2))
