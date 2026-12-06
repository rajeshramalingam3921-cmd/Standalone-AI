import { randomUUID } from 'node:crypto';

/** All money values are integer minor units (e.g. paise/cents) to avoid floating-point drift. */
export function calculateReceipt(lines, taxBps = 0) {
  if (!Number.isInteger(taxBps) || taxBps < 0 || taxBps > 5000) {
    throw new Error('taxBps must be an integer between 0 and 5000 (0%–50%).');
  }
  const subtotalMinor = lines.reduce((sum, l) => sum + l.unitPriceMinor * l.qty, 0);
  const taxMinor = Math.round((subtotalMinor * taxBps) / 10_000);
  return { subtotalMinor, taxBps, taxMinor, totalMinor: subtotalMinor + taxMinor };
}

export function createPosStore() {
  const catalog = new Map([
    ['SKU-001', { sku: 'SKU-001', name: 'Filter Coffee', unitPriceMinor: 4500, stock: 50 }],
    ['SKU-002', { sku: 'SKU-002', name: 'Masala Tea', unitPriceMinor: 3000, stock: 40 }],
  ]);
  const receipts = [];

  return {
    listCatalog() {
      return [...catalog.values()].map((item) => ({ ...item }));
    },
    listReceipts() {
      return [...receipts];
    },
    checkout(rawItems, taxBps = 0) {
      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        throw new Error('At least one line item is required.');
      }
      const lines = [];
      for (const reqItem of rawItems) {
        const product = catalog.get(reqItem?.sku);
        if (!product) throw new Error(`Unknown SKU: ${reqItem?.sku}`);
        if (!Number.isInteger(reqItem?.qty) || reqItem.qty <= 0) {
          throw new Error(`Quantity for ${product.sku} must be a positive integer.`);
        }
        if (product.stock < reqItem.qty) {
          throw new Error(`Insufficient stock for ${product.sku}.`);
        }
        lines.push({
          sku: product.sku,
          name: product.name,
          unitPriceMinor: product.unitPriceMinor,
          qty: reqItem.qty,
        });
      }
      const totals = calculateReceipt(lines, taxBps);
      for (const line of lines) {
        catalog.get(line.sku).stock -= line.qty;
      }
      const receipt = {
        id: randomUUID(),
        lines,
        ...totals,
        createdAt: new Date().toISOString(),
      };
      receipts.unshift(receipt);
      return receipt;
    },
  };
}
