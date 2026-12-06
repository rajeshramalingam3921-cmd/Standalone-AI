import assert from 'node:assert/strict';
import test from 'node:test';
import { createErpStore } from '../src/domain.mjs';
import { createApp } from '../src/server.mjs';

test('purchase orders require approval before receiving and replenish stock', () => {
  const store = createErpStore();
  const po = store.createPurchaseOrder('Kaveri Metals', 'RAW-01', 20);
  assert.throws(() => store.receiveOrder(po.id), /approved/);
  store.approveOrder(po.id);
  const done = store.receiveOrder(po.id);
  assert.equal(done.status, 'received');
  const item = store.listInventory().find((i) => i.sku === 'RAW-01');
  assert.equal(item.onHand, 28);
  assert.equal(item.lowStock, false);
});

test('ERP HTTP API exposes inventory and creates orders', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ supplier: 'Apex', sku: 'RAW-01', qty: 10 }),
    });
    assert.equal(res.status, 201);
    const po = await res.json();
    assert.equal(po.status, 'draft');
  } finally {
    server.close();
  }
});
