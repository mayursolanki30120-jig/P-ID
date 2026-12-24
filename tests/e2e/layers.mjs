// Shared helpers of the layer tests (layers.spec.mjs, layers-edit.spec.mjs).
import { expect } from '@playwright/test';
import { openApp } from './app.mjs';

export const panel = page => page.locator('.layers-panel');
export const flag = (page, layer, key) => panel(page).locator(`[data-key="${layer}.${key}"]`);
export const open = async page => { await openApp(page); await page.evaluate(() => PID.Commands.run('view.layers')); await expect(panel(page)).toBeVisible(); };
export const undo = page => page.evaluate(() => PID.Commands.run('edit.undo'));
export const set = (page, id, patch) => page.evaluate(([i, p]) => PID.Layers.set(i, p, 'test'), [id, patch]);
/** Items by layer id, and how many of them are drawn. */
export const drawn = (page, layer) => page.evaluate(l => {
  const d = PID.app.doc, at = PID.LayerLib.assignments(d), ids = d.items.filter(i => at.get(i.id) === l).map(i => i.id);
  return { n: ids.length, shown: ids.filter(id => getComputedStyle(PID.Render.elementFor(id)).display !== 'none').length };
}, layer);
export const exported = (page, layer) => page.evaluate(l => {
  const d = PID.app.doc, at = PID.LayerLib.assignments(d), svg = PID.Export.buildSVG(d).svg;
  return Array.from(svg.querySelectorAll('.item')).filter(g => at.get(g.getAttribute('data-id')) === l).length;
}, layer);
export const pump = page => page.evaluate(() => PID.app.doc.components().find(i => /^P-\d+$/.test(i.tag)).id);
export const has = (page, id) => page.evaluate(i => PID.app.doc.has(i), id);
export const items = page => page.evaluate(() => JSON.stringify(PID.app.doc.items));
export const toast = (page, text) => page.locator('.toast', { hasText: text });
export const clear = page => page.evaluate(() => { const d = PID.app.doc; d.remove(d.items.map(i => i.id)); d.commit('clear'); PID.Editor.zoomFit(); });
/** Two animation frames: overlays are drawn once per frame. */
export const frame = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Drag with the mouse along points of the drawing; hold: the button stays down. */
export async function drag(page, ...points) {
  const hold = points[points.length - 1] === 'hold' && points.pop();
  const at = await page.evaluate(ps => ps.map(p => PID.Editor.worldToScreen(p[0], p[1])), points);
  await page.mouse.move(at[0].x, at[0].y);
  await page.mouse.down();
  for (const p of at.slice(1)) await page.mouse.move(p.x, p.y, { steps: 8 });
  await frame(page);
  if (!hold) await page.mouse.up();
}
