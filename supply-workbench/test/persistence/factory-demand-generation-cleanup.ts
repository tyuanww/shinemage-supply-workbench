import type { AppHandle } from '../../packages/persistence/src/client.js';
import type { Sample } from './factory-demand-generation-fixture.js';

export async function clearSample(handle: AppHandle, sample: Sample): Promise<void> {
  // 所有条件来自本次测试生成的 UUID，和同库的其他验证样本隔离。
  await handle.exec(`
    delete from audit_log where actor_user_id in ('${sample.buyer.id}', '${sample.reviewer.id}');
    delete from exceptions where order_line_id in ('${sample.lineId}', '${sample.id}-other');
    delete from shipments where batch_id in (select id from delivery_batches where order_line_id in ('${sample.lineId}', '${sample.id}-other'));
    delete from work_item_events where work_item_id in (select item.id from work_items item
      join delivery_batches batch on item.subject_type = 'delivery_batch' and item.subject_id = batch.id
      where batch.order_line_id = '${sample.lineId}');
    delete from work_items where subject_type = 'delivery_batch' and subject_id in (select id from delivery_batches where order_line_id = '${sample.lineId}');
    delete from batch_date_changes where batch_id in (select batch.id from delivery_batches batch
      join order_lines line on line.id = batch.order_line_id
      where line.item_code_raw = '${sample.code}' or line.id in ('${sample.lineId}', '${sample.id}-other'));
    delete from delivery_batches where order_line_id in (select id from order_lines where item_code_raw = '${sample.code}' or id in ('${sample.lineId}', '${sample.id}-other'));
    delete from owner_assignments where subject_id in ('${sample.lineId}', '${sample.id}-other') or owner_user_id = '${sample.buyer.id}';
    delete from line_factory_links where order_line_id = '${sample.lineId}';
    delete from order_lines where item_code_raw = '${sample.code}' or id in ('${sample.lineId}', '${sample.id}-other');
    delete from users where id in ('${sample.buyer.id}', '${sample.reviewer.id}');
    delete from purchase_orders where id = '${sample.orderId}' or po_norm in ('${sample.poRaw}', upper('ALT-${sample.id}'));
    delete from factory_material_demand_rows where import_batch_id = '${sample.importId}';
    delete from factory_shipment_rows where id = '0-${sample.id}-report';
    delete from factory_in_transit_rows where id = '0-${sample.id}-report';
    delete from factory_stock_rows where id = '0-${sample.id}-report';
    delete from import_rows where import_batch_id in ('${sample.importId}', '${sample.importId}-other');
    delete from import_batches where id in ('${sample.importId}', '${sample.importId}-other');
    delete from parties where id in ('${sample.factoryId}', '${sample.factoryId}-other');
  `);
}
