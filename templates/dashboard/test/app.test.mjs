import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeSeries } from '../src/domain.mjs';
import { createApp } from '../src/server.mjs';

test('summarizeSeries computes total, average, min, max, and delta percent', () => {
  const s = summarizeSeries([
    { label: 'D1', value: 10 },
    { label: 'D2', value: 15 },
    { label: 'D3', value: 20 },
  ]);
  assert.deepEqual(s, { count: 3, total: 45, average: 15, min: 10, max: 20, deltaPercent: 100 });
});

test('dashboard API lists metrics and records new points', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const post = await fetch(`http://127.0.0.1:${port}/api/metrics`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'orders', label: 'Thu', value: 24 }),
    });
    assert.equal(post.status, 201);
    const data = await post.json();
    assert.equal(data.summary.total, 69);
  } finally {
    server.close();
  }
});
