import assert from 'node:assert/strict';
import test from 'node:test';
import { createLedger } from '../src/domain.mjs';
import { createApp } from '../src/server.mjs';

test('ledger rejects unbalanced entries and computes balanced trial balance', () => {
  const ledger = createLedger();
  assert.throws(
    () =>
      ledger.postJournalEntry('Broken', [
        { accountCode: '1000', debitMinor: 5000 },
        { accountCode: '4000', creditMinor: 4000 },
      ]),
    /Unbalanced/,
  );

  ledger.postJournalEntry('Initial capital', [
    { accountCode: '1000', debitMinor: 100_000 },
    { accountCode: '3000', creditMinor: 100_000 },
  ]);
  const tb = ledger.trialBalance();
  assert.equal(tb.balanced, true);
  assert.equal(tb.totalDebitMinor, 100_000);
  assert.equal(tb.totalCreditMinor, 100_000);
});

test('accounting HTTP API posts entries and returns trial balance', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const post = await fetch(`http://127.0.0.1:${port}/api/entries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        memo: 'Cash sale',
        lines: [
          { accountCode: '1000', debitMinor: 25_000 },
          { accountCode: '4000', creditMinor: 25_000 },
        ],
      }),
    });
    assert.equal(post.status, 201);
    const tbRes = await fetch(`http://127.0.0.1:${port}/api/trial-balance`);
    const tb = await tbRes.json();
    assert.equal(tb.balanced, true);
    assert.equal(tb.totalDebitMinor, 25_000);
  } finally {
    server.close();
  }
});
