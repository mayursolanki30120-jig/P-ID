// AI edits on lines that are drawn already (js/ai/edit.js, js/ai/autodraw.js): what Claude asks for, without Claude.
import { test, expect } from '@playwright/test';
import { openApp } from './app.mjs';

test('a locked piece of the line is named as the reason why a valve does not fit', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, valve = on => PID.AIEdit.apply([{ op: 'insertInline', on, kind: 'controlValve' }]).errors.join();
    d.update('pG6', { locked: true }); // the only piece with room
    d.commit('lock');
    return [valve('25-GL-102-S1'), valve({ from: 'P-100', to: 'R-100' })];
  });
  expect(r).toEqual([
    'controlValve on 25-GL-102-S1: Line 25-GL-102-S1 is locked. Unlock it or its layer first.',
    'controlValve on P-100 → R-100: No free straight run for a control valve between P-100 and R-100 (locked pieces are not cut).',
  ]);
});
