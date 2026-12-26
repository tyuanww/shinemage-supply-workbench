import { expect } from 'vitest';
import { TodayChaseResponseSchema, TodayPageResponseSchema } from '@sw/contracts';
import { FixedClock } from '../../../../packages/testkit/src/index.js';
import { loginAs } from './server.js';
import { open, TODAY } from './today.js';

export const BUYER = '0199f0a0-0000-7000-8000-000000000002';
export const OTHER_BUYER = '0199f0a0-0000-7000-8000-000000000003';
export const WAREHOUSE = '0199f0a0-0000-7000-8000-000000000010';
export const MIXED_REMINDER = '2099-01-10T18:30:00.000Z';

export async function fixture() {
  const clock = new FixedClock(TODAY);
  const opened = await open(clock);
  try {
    await opened.exec(inboxFixture);
    const buyer = await loginAs(opened.app, 'buyer');
    const get = async (url: string, cookie = buyer) => {
      const response = await opened.app.inject({ url, headers: { cookie } });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    const page = async (query: string, cookie = buyer) => {
      const params = new URLSearchParams({ scope: 'mine', includePending: 'true' });
      for (const [key, value] of new URLSearchParams(query)) params.set(key, value);
      return TodayPageResponseSchema.parse(await get(`/api/v1/today?${params}`, cookie));
    };
    const chase = async (query: string) => TodayChaseResponseSchema.parse(await get(`/api/v1/today/chase?${query}`));
    return { ...opened, buyer, clock, get, page, chase };
  } catch (error) {
    await opened.close();
    throw error;
  }
}

const inboxFixture = `
  INSERT INTO parties (id, created_at, updated_at, display_name, is_supplier, is_factory, is_own_warehouse)
  VALUES ('inbox-factory-a', now(), now(), '合成甲厂', true, true, false),
         ('inbox-factory-b', now(), now(), '合成乙厂', true, true, false);
  INSERT INTO purchase_orders (id, created_at, updated_at, po_raw, po_format, related_po_raws, lane, supplier_party_id)
  SELECT 'inbox-po-' || n, now(), now(), 'INBOX-' || n, 'OTHER', array[]::text[], 'finished',
         CASE n WHEN 13 THEN 'inbox-factory-b' ELSE 'inbox-factory-a' END
  FROM generate_series(1, 14) AS n;
  INSERT INTO order_lines (id, created_at, updated_at, purchase_order_id, lane, name_raw, qty_ordered, unit,
    buyer_user_id, receiver_party_id, origin, missing_in_latest_import, latest_import_presence, stage, stage_changed_at)
  SELECT 'inbox-line-' || n, now(), now(), 'inbox-po-' || n, 'finished', '合成工作台 ' || n, 100, '件',
         CASE n WHEN 6 THEN '${OTHER_BUYER}' WHEN 7 THEN NULL ELSE '${BUYER}' END,
         '${WAREHOUSE}', 'manual', false, 'not_applicable', 'awaiting_shipment', now()
  FROM generate_series(1, 14) AS n;
  INSERT INTO delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id,
    date_buyer_confirmed, first_confirmed_date, status, status_changed_at, closed_at, cancelled_at, origin)
  SELECT 'inbox-' || n, now(), now(), 'inbox-line-' || n, 1, 100, '件', '${WAREHOUSE}', due, due,
         state, now(), CASE WHEN state = 'closed' THEN now() END, CASE WHEN state = 'cancelled' THEN now() END, 'manual'
  FROM (VALUES (1, DATE '2099-01-01', 'shipped'), (2, DATE '2099-01-10', 'shipped'), (3, DATE '2099-01-10', 'shipped'),
    (4, DATE '2099-03-01', 'confirmed'), (5, DATE '2099-03-01', 'confirmed'), (6, DATE '2099-01-10', 'shipped'),
    (7, DATE '2099-01-10', 'shipped'), (8, NULL, 'shipped'), (9, DATE '2099-03-01', 'shipped'),
    (10, DATE '2099-01-01', 'closed'), (11, DATE '2099-01-01', 'cancelled'), (13, NULL, 'awaiting_date'), (14, DATE '2099-03-01', 'shipped')) AS sample(n, due, state);
  INSERT INTO shipments (id, created_at, updated_at, batch_id, qty, shipped_on, fulfillment, source, created_by)
  SELECT 'ship-inbox-' || n, now(), now(), 'inbox-' || n, qty, DATE '2099-01-09',
         '{"kind":"verified","unit":"件","evidence":"合成发货凭据","reviewReason":null}'::jsonb, 'manual', '${BUYER}'
  FROM (VALUES (1, 40), (2, 100), (3, 40), (6, 40), (7, 100), (8, 100), (9, 100), (10, 40), (11, 40), (14, 40)) AS shipments(n, qty);
  INSERT INTO delivery_notes (id, created_at, updated_at, batch_id, status, returned_on, created_by)
  SELECT 'note-inbox-' || n, now(), now(), 'inbox-' || n, 'returned', DATE '2099-01-09', '${BUYER}'
  FROM unnest(ARRAY[1, 2, 6, 7, 8, 9]) AS n;
  INSERT INTO follow_ups (id, created_at, updated_at, order_line_id, batch_id, kind, text, reminder, created_by)
  SELECT 'follow-inbox-' || n, now(), now(), 'inbox-line-' || n, 'inbox-' || n, 'message', '合成提醒',
         jsonb_build_object('nextAt', reminder), '${BUYER}'
  FROM (VALUES (3, '${MIXED_REMINDER}'), (4, '2099-01-10T16:30:00.000Z'), (6, '2099-01-10T19:00:00.000Z'),
               (10, '2099-01-11T05:00:00.000Z'), (14, '2099-01-12T05:00:00.000Z')) AS follows(n, reminder);
  INSERT INTO exceptions (id, created_at, updated_at, order_line_id, batch_id, type, note, status, opened_by)
  VALUES ('inbox-own', now(), now(), 'inbox-line-1', 'inbox-1', 'quality', '合成异常', 'open', '${BUYER}'),
         ('inbox-foreign', now(), now(), 'inbox-line-6', 'inbox-6', 'quality', '合成其他人异常', 'open', '${BUYER}');
  INSERT INTO party_aliases (id, created_at, updated_at, raw_name, norm_name, status, seen_count)
  VALUES ('inbox-review', now(), now(), '合成别名', '合成别名', 'pending', 1);
`;
