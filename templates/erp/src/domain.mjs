import { randomUUID } from 'node:crypto';

export function createErpStore() {
  const inventory = new Map([
    ['RAW-01', { sku: 'RAW-01', name: 'Steel Rod', onHand: 8, reorderPoint: 15 }],
    ['RAW-02', { sku: 'RAW-02', name: 'Copper Wire', onHand: 30, reorderPoint: 10 }],
  ]);
  const orders = new Map();

  return {
    listInventory() {
      return [...inventory.values()].map((item) => ({
        ...item,
        lowStock: item.onHand <= item.reorderPoint,
      }));
    },
    listOrders() {
      return [...orders.values()];
    },
    createPurchaseOrder(supplier, sku, qty) {
      const item = inventory.get(sku);
      if (!item) throw new Error(`Unknown SKU: ${sku}`);
      if (typeof supplier !== 'string' || !supplier.trim())
        throw new Error('Supplier is required.');
      if (!Number.isInteger(qty) || qty <= 0)
        throw new Error('Quantity must be a positive integer.');
      const po = {
        id: randomUUID(),
        supplier: supplier.trim(),
        sku,
        qty,
        status: 'draft',
        createdAt: new Date().toISOString(),
      };
      orders.set(po.id, po);
      return { ...po };
    },
    approveOrder(id) {
      const po = orders.get(id);
      if (!po) throw new Error('Order not found.');
      if (po.status !== 'draft') throw new Error(`Cannot approve order in status ${po.status}.`);
      po.status = 'approved';
      return { ...po };
    },
    receiveOrder(id) {
      const po = orders.get(id);
      if (!po) throw new Error('Order not found.');
      if (po.status !== 'approved') {
        throw new Error(`Order must be approved before receiving (current: ${po.status}).`);
      }
      po.status = 'received';
      inventory.get(po.sku).onHand += po.qty;
      return { ...po };
    },
  };
}
