"""Offline fresh-install smoke test for the public release."""
import json
import tempfile
from pathlib import Path
from zipfile import ZipFile
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
version = json.loads((ROOT / 'manifest.json').read_text(encoding='utf8'))['version']
names = (ROOT / 'tools/release-files.txt').read_text(encoding='utf8').splitlines()

with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
    ext = Path(temp) / 'extension'
    for kind in ('source', 'extension'):
        with ZipFile(ROOT / 'dist' / f'PageWeave-{version}-{kind}.zip') as archive:
            expected = [n for n in names if kind == 'source' or
                        (not n.startswith(('tests/', 'tools/')) and n != '.gitignore')]
            assert archive.namelist() == expected
            assert {'LICENSE', 'vendor/tldts-LICENSE.txt', 'manifest.json'} <= set(expected)
            assert [n for n in expected if n.endswith('.json')] == ['manifest.json']
            for name in expected:
                assert (ROOT / name).resolve().is_relative_to(ROOT)
                assert archive.read(name) == (ROOT / name).read_bytes()
            if kind == 'extension':
                archive.extractall(ext)
    with pw.chromium.launch_persistent_context(str(Path(temp) / 'profile'), headless=False,
            args=['--headless=new', '--host-resolver-rules=MAP * ~NOTFOUND',
                  f'--disable-extensions-except={ext}', f'--load-extension={ext}']) as browser:
        worker = browser.service_workers[0] if browser.service_workers else browser.wait_for_event('serviceworker')
        panel = browser.new_page()
        panel.set_default_timeout(8000)
        panel.goto(worker.url.split('/app/')[0] + '/panel/index.html')
        panel.wait_for_function("document.querySelectorAll('#projectCards .pw-project-card').length === 5")
        panel.click('#openTasks')
        panel.wait_for_selector('#jobEmpty')
        panel.click('#openCapture')
        panel.wait_for_selector('#captureCurrent')
        counts = panel.evaluate("""async () => {
          const counts = {settings:localStorage.length, local:Object.keys(await chrome.storage.local.get(null)).length};
          const result = req => new Promise((resolve,reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          for (const {name} of await indexedDB.databases()) {
            const db = await result(indexedDB.open(name));
            for (const store of db.objectStoreNames) {
              counts[name + '/' + store] = await result(db.transaction(store).objectStore(store).count());
            }
            db.close();
          }
          return counts;
        }""")
        assert not any(counts.values()), counts
        print('OK: both ZIPs match reviewed files, 5 projects, empty installation', counts)
