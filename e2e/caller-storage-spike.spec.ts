import { expect, test } from '@playwright/test';

/**
 * CALLER Phase 1 の保存スパイク（製品コードは使わない）。
 * 実 Chromium の IndexedDB で、Phase 3 の保存アダプタが頼る 2 つの性質を先に確かめる。
 * 1. 1 トランザクション内の複数ストア（visits + sessions）への書込みは、途中で中断すると全部無くなる。
 * 2. readwrite トランザクションの中で revision を読んで比べれば、2 つのタブが同じ revision から
 *    書いても後の方は競合として検出できる（直列化される）。
 */
test('IndexedDB: 複数ストアの原子性と revision 競合の検出', async ({ page, context }) => {
  await page.goto('/');
  const second = await context.newPage();
  await second.goto('/');

  const setup = async (p: typeof page) =>
    p.evaluate(async () => {
      const open = () =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('caller-spike', 1);
          req.onupgradeneeded = () => {
            req.result.createObjectStore('sessions', { keyPath: 'id' });
            req.result.createObjectStore('visits', { keyPath: 'id' });
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const db = await open();
      const tx = db.transaction(['sessions'], 'readwrite');
      tx.objectStore('sessions').put({ id: 'active', revision: 0 });
      await new Promise((r) => (tx.oncomplete = r));
      db.close();
    });
  await setup(page);

  const aborted = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open('caller-spike', 1);
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction(['sessions', 'visits'], 'readwrite');
    tx.objectStore('visits').put({ id: 'v1' });
    tx.objectStore('sessions').put({ id: 'active', revision: 1 });
    tx.abort();
    await new Promise((r) => (tx.onabort = r));
    const read = db.transaction(['sessions', 'visits']);
    const v = await new Promise((r) => (read.objectStore('visits').get('v1').onsuccess = (e) => r((e.target as IDBRequest).result)));
    const s = await new Promise<{ revision: number }>((r) => (read.objectStore('sessions').get('active').onsuccess = (e) => r((e.target as IDBRequest).result)));
    db.close();
    return { visit: v ?? null, revision: s.revision };
  });
  expect(aborted).toEqual({ visit: null, revision: 0 });

  const write = (p: typeof page) =>
    p.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const req = indexedDB.open('caller-spike', 1);
        req.onsuccess = () => resolve(req.result);
      });
      const result = await new Promise<string>((resolve) => {
        const tx = db.transaction(['sessions'], 'readwrite');
        const store = tx.objectStore('sessions');
        store.get('active').onsuccess = (e) => {
          const cur = (e.target as IDBRequest).result as { revision: number };
          if (cur.revision !== 0) {
            resolve('conflict');
            return;
          }
          store.put({ id: 'active', revision: 1 });
          tx.oncomplete = () => resolve('ok');
        };
      });
      db.close();
      return result;
    });
  const results = await Promise.all([write(page), write(second)]);
  expect(results.sort()).toEqual(['conflict', 'ok']);
  await page.evaluate(() => new Promise((r) => (indexedDB.deleteDatabase('caller-spike').onsuccess = r)));
});
