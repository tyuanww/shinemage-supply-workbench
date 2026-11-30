BEGIN;

UPDATE delivery_batches
SET date_buyer_confirmed = (now() AT TIME ZONE 'Asia/Shanghai')::date + 1,
    date_factory_required = (now() AT TIME ZONE 'Asia/Shanghai')::date
WHERE id = 'home-overdue-layout:1:batch';

UPDATE order_lines
SET next_due_date = (now() AT TIME ZONE 'Asia/Shanghai')::date + 1
WHERE id = 'home-overdue-layout:1';

UPDATE delivery_batches
SET date_factory_required = date_buyer_confirmed - 1
WHERE id = 'home-overdue-layout:3:batch';

COMMIT;
