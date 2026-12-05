import assert from 'node:assert/strict';
import test from 'node:test';
import { createInquiryStore, escapeHtml } from '../src/domain.mjs';
import { createApp } from '../src/server.mjs';

test('escapeHtml neutralizes markup characters', () => {
  assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
});

test('inquiry store validates required fields and records valid submissions', () => {
  const store = createInquiryStore();
  assert.throws(() => store.submit({ name: '', contact: 'a@b.com', message: 'Hi' }));
  const saved = store.submit({
    name: 'Arun',
    contact: 'arun@example.com',
    message: 'Quote please',
  });
  assert.equal(saved.name, 'Arun');
  assert.equal(store.list().length, 1);
});

test('HTTP server serves services and accepts inquiries', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const servicesRes = await fetch(`http://127.0.0.1:${port}/api/services`);
    assert.equal(servicesRes.status, 200);
    const { services } = await servicesRes.json();
    assert.ok(services.length >= 3);

    const postRes = await fetch(`http://127.0.0.1:${port}/api/inquiries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Meera', contact: '555-0100', message: 'Need info' }),
    });
    assert.equal(postRes.status, 201);
  } finally {
    server.close();
  }
});
