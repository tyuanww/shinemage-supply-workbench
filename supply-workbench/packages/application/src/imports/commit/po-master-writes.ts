import type { OrderLine, PurchaseOrder } from '@sw/domain';
import type { ImportedOrderLineChange } from '../../ports/order-line-repository.js';
import type { ProcurementRepository } from '../../ports/procurement-repository.js';
import { StateConflictError } from '../../shared/errors.js';
import type { CommitContext } from './context.js';

export class FinishedOrderAppeared extends StateConflictError {
  constructor() {
    super('po_master_preview');
  }
}

export class PoMasterWrites {
  private readonly tx: CommitContext['tx'];
  private orders: PurchaseOrder[] = [];
  private lines: OrderLine[] = [];
  private changes: ImportedOrderLineChange[] = [];

  constructor(tx: CommitContext['tx']) {
    this.tx = tx;
  }

  addOrder(order: PurchaseOrder) {
    this.orders.push(order);
  }

  async addLine(line: OrderLine) {
    this.lines.push(line);
    if (this.tx.procurement === undefined) await this.flushCreates();
  }

  update(change: ImportedOrderLineChange) {
    this.changes.push(change);
  }

  async flushCreates() {
    if (this.lines.length === 0) return;
    const { procurement, purchaseOrders, orderLines } = this.tx;
    if (procurement === undefined) {
      for (const order of this.orders) await purchaseOrders.save(order);
    } else if (this.orders.length > 0) {
      await procurement.insertFinishedOrders(this.orders);
    }
    await orderLines.insertImportedMany(this.lines);
    if (procurement !== undefined && this.orders.length > 0) await verifyNewOrders(procurement, this.orders);
    this.orders = [];
    this.lines = [];
  }

  async flush() {
    await this.flushCreates();
    if (this.changes.length === 0) return;
    await this.tx.orderLines.updateImportedMany(this.changes);
    this.changes = [];
  }
}

async function verifyNewOrders(repo: ProcurementRepository, orders: readonly PurchaseOrder[]) {
  const created = new Map(orders.flatMap((order) => order.poNorm === null ? [] : [[order.poNorm, order.id] as const]));
  if (created.size === 0) return;
  const current = await repo.finishedOrdersByNumber([...created.keys()]);
  if (current.some(({ poNorm, id }) => created.get(poNorm) !== id)) throw new FinishedOrderAppeared();
}
