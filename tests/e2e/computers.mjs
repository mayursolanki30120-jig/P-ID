// Computers that share one file, for the tests of shared projects. Two browser contexts are two computers; the file is kept by the test.
import { openApp, collectErrors } from './app.mjs';

export const makeDisk = () => ({ text: '', time: 1, writes: 0, before: null, gone: false });
/** A "computer" whose file dialogs give the file of `disk`. */
export async function computer(browser, disk, name) {
  const page = await (await browser.newContext()).newPage();
  page.errors = collectErrors(page);
  await page.exposeFunction('__stat', () => (disk.gone ? null : { time: disk.time, size: disk.text.length }));
  await page.exposeFunction('__read', () => disk.text);
  await page.exposeFunction('__write', t => { disk.text = t; disk.time++; disk.writes++; });
  await page.exposeFunction('__before', async () => { const f = disk.before; disk.before = null; if (f) await f(); });
  await page.addInitScript(n => {
    if (n) localStorage.setItem('pid.userName', n);
    const handle = {
      kind: 'file', name: 'plant.pid.json', queryPermission: async () => 'granted', requestPermission: async () => 'granted',
      getFile: async () => {
        const s = await window.__stat();
        if (!s) throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
        const text = await window.__read();
        return Object.defineProperties(new File([text], 'plant.pid.json'), { lastModified: { value: s.time }, size: { value: s.size } });
      },
      createWritable: async () => { let buf = ''; return { write: async t => { buf += t; await window.__before(); }, abort: async () => {}, close: async () => { await window.__write(buf); } }; },
    };
    window.showSaveFilePicker = async () => handle;
    window.showOpenFilePicker = async () => [handle];
  }, name);
  await openApp(page);
  return page;
}
export const add = (page, tag) => page.evaluate(t => { PID.app.doc.add(PID.Model.component('pump.centrifugal', 1200, 300, { tag: t })); PID.app.doc.commit(`Add ${t}`); }, tag);
export const sync = page => page.evaluate(() => PID.FileLink.sync());
export const tags = page => page.evaluate(() => PID.app.doc.items.map(i => i.tag).filter(t => /^X-/.test(t || '')).sort());
export const first = page => page.evaluate(() => { const p = PID.app.doc.pipes().find(x => x.lineNo); return [p.id, p.props.size]; });
export const resize = (page, v) => page.evaluate(size => { const d = PID.app.doc, p = d.pipes().find(x => x.lineNo); d.update(p.id, { props: { size } }); d.commit('Size'); }, v);
export const file = disk => JSON.parse(disk.text);
