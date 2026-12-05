import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateReceipt, createPosStore } from '../src/domain.mjs';
import { createApp } from '../src/server.mjs';

test('calculateReceipt uses integer minor units with configurable basis-point tax', () => {
  const r = calculateReceipt([{ unitPriceMinor: 4500, qty: 2 }], 500);
  assert.deepEqual(r, { subtotalMinor: 9000, taxBps: 500, taxMinor: 450, totalMinor: 9450 });
});

test('checkout deducts stock and rejects overselling', () => {
  const store = createPosStore();
  const receipt = store.checkout([{ sku: 'SKU-001', qty: 3 }], 0);
  assert.equal(receipt.totalMinor, 13500);
  assert.equal(store.listCatalog().find((i) => i.sku === 'SKU-001').stock, 47);
  assert.throws(() => store.checkout([{ sku: 'SKU-001', qty: 999 }]), /Insufficient stock/);
});

test('POS HTTP checkout endpoint returns receipt', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ sku: 'SKU-002', qty: 2 }], taxBps: 0 }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.totalMinor, 6000);
  } finally {
    server.close();
  }
});
