import { can } from '@sw/domain';
import type { Clock } from '../../ports/clock.js';
import type { DeliveryRiskPage, DeliveryRiskRead, ListDeliveryRisks } from '../../ports/delivery-risk.js';
import { authorize } from '../../shared/authorize.js';

export function makeListDeliveryRisks({ clock, read }: {
  readonly clock: Pick<Clock, 'today'>;
  readonly read: (query: DeliveryRiskRead) => Promise<DeliveryRiskPage>;
}): ListDeliveryRisks {
  return async (query, actor) => {
    authorize(actor, 'data.read');
    return read({ ...query, asOf: clock.today(), ...(can(actor, 'dashboard.read') ? {} : { buyerId: actor.id }) });
  };
}
