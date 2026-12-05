import { randomUUID } from 'node:crypto';

const DEFAULT_ACCOUNTS = [
  { code: '1000', name: 'Cash', type: 'asset' },
  { code: '2000', name: 'Accounts Payable', type: 'liability' },
  { code: '3000', name: 'Owner Equity', type: 'equity' },
  { code: '4000', name: 'Sales Revenue', type: 'income' },
  { code: '5000', name: 'Operating Expense', type: 'expense' },
];

export function createLedger() {
  const accounts = new Map(DEFAULT_ACCOUNTS.map((a) => [a.code, { ...a }]));
  const entries = [];

  return {
    listAccounts() {
      return [...accounts.values()].map((a) => ({ ...a }));
    },
    listEntries() {
      return [...entries];
    },
    postJournalEntry(memo, rawLines) {
      if (typeof memo !== 'string' || !memo.trim() || memo.length > 200) {
        throw new Error('Memo is required (max 200 chars).');
      }
      if (!Array.isArray(rawLines) || rawLines.length < 2) {
        throw new Error('A journal entry requires at least two lines.');
      }
      let debitTotal = 0;
      let creditTotal = 0;
      const lines = rawLines.map((line) => {
        if (!accounts.has(line?.accountCode)) {
          throw new Error(`Unknown account code: ${line?.accountCode}`);
        }
        const debitMinor = line.debitMinor ?? 0;
        const creditMinor = line.creditMinor ?? 0;
        if (
          !Number.isInteger(debitMinor) ||
          !Number.isInteger(creditMinor) ||
          debitMinor < 0 ||
          creditMinor < 0
        ) {
          throw new Error('Debit and credit amounts must be non-negative integers (minor units).');
        }
        if ((debitMinor === 0 && creditMinor === 0) || (debitMinor > 0 && creditMinor > 0)) {
          throw new Error('Each line must have either a positive debit or a positive credit.');
        }
        debitTotal += debitMinor;
        creditTotal += creditMinor;
        return { accountCode: line.accountCode, debitMinor, creditMinor };
      });

      if (debitTotal !== creditTotal || debitTotal === 0) {
        throw new Error(`Unbalanced entry: debits (${debitTotal}) !== credits (${creditTotal}).`);
      }

      const entry = {
        id: randomUUID(),
        memo: memo.trim(),
        lines,
        totalMinor: debitTotal,
        postedAt: new Date().toISOString(),
      };
      entries.push(entry);
      return entry;
    },
    trialBalance() {
      const totals = new Map(
        [...accounts.values()].map((a) => [
          a.code,
          { code: a.code, name: a.name, type: a.type, debitMinor: 0, creditMinor: 0 },
        ]),
      );
      for (const entry of entries) {
        for (const line of entry.lines) {
          const row = totals.get(line.accountCode);
          row.debitMinor += line.debitMinor;
          row.creditMinor += line.creditMinor;
        }
      }
      const rows = [...totals.values()];
      const totalDebitMinor = rows.reduce((s, r) => s + r.debitMinor, 0);
      const totalCreditMinor = rows.reduce((s, r) => s + r.creditMinor, 0);
      return {
        rows,
        totalDebitMinor,
        totalCreditMinor,
        balanced: totalDebitMinor === totalCreditMinor,
      };
    },
  };
}
