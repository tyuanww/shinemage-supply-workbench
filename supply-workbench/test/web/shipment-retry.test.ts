import { expect, it, vi } from 'vitest';
import { postShipment } from '../../apps/web/src/features/follow-up/record-forms/commands.js';

it('手工发货回执丢失后沿用请求键，保存成功后同样的发货内容使用新键', async () => {
  const shipment = { batchId: 'retry-shipment-batch', qty: 2, shippedOn: '2026-11-26' };
  const attempts: (string | null)[] = [];
  vi.stubGlobal('fetch', (_path: string, init?: RequestInit) => {
    attempts.push(new Headers(init?.headers).get('idempotency-key'));
    if (attempts.length === 1) return Promise.reject(new TypeError('连接已断开'));
    return Promise.resolve(Response.json({
      ...shipment, id: 'shipment-created', source: 'manual', createdBy: 'buyer', factoryShipmentRowId: null,
      note: null, voidedAt: null, voidedBy: null, voidReason: null,
    }));
  });
  try {
    await expect(postShipment(shipment)).rejects.toThrow('连接已断开');
    await postShipment(shipment);
    await postShipment(shipment);
    expect(attempts[0]).toBeTruthy();
    expect(attempts[1]).toBe(attempts[0]);
    expect(attempts[2]).not.toBe(attempts[0]);
  } finally {
    vi.unstubAllGlobals();
  }
});
