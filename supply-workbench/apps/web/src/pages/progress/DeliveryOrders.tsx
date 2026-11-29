import { ProcurementStoreSchema, type ProcurementStore } from '@sw/contracts';
import { deliveryBuyerOf, deliveryStoreOf, homeDeliveryRiskOf, useFollowUpSearch } from '../../features/follow-up/index.js';
import { FilterSelect } from '../../shared/ui/filter-select.js';
import { DeliveryRiskOrders } from './delivery-risk-orders.js';
import { ProgressCurrent } from './progress-current.js';
import { storeLabels, withProgressScope, withProgressStore } from './store-query.js';

export function DeliveryOrders() {
  const [params, setParams] = useFollowUpSearch();
  const risk = homeDeliveryRiskOf(params);
  if (risk.kind !== 'daily') return <DeliveryRiskOrders risk={risk} />;

  const store = deliveryStoreOf(params);
  const buyer = deliveryBuyerOf(params);
  const filters = <DeliveryScopeFields store={store} buyer={buyer} onStore={(value) => {
    const next = withProgressStore(params.toString(), value);
    next.delete('lane');
    setParams(next);
  }} onBuyer={(isMine) => {
    const next = withProgressScope(params.toString(), isMine);
    next.delete('buyer');
    setParams(next);
  }} />;
  if (store !== null && buyer !== null) {
    return <ProgressCurrent store={store} isMine={buyer === 'mine'} filters={filters} origin="delivery" />;
  }

  return <div className="delivery-workspace">
    <section aria-label="店铺交付筛选" className="delivery-surface">
      <div className="delivery-controls-main">{filters}</div>
      <div className="delivery-empty">当前条件无法用于成品交付。请在上方选择店铺或事项范围。</div>
    </section>
  </div>;
}

function DeliveryScopeFields({ store, buyer, onStore, onBuyer }: {
  readonly store: ProcurementStore | null;
  readonly buyer: 'all' | 'mine' | null;
  readonly onStore: (store: ProcurementStore) => void;
  readonly onBuyer: (isMine: boolean) => void;
}) {
  return <>
    <label className="delivery-field">
      <span>店铺</span>
      <FilterSelect name="store" aria-label="店铺" value={store ?? ''} onChange={(event) => {
        const selection = ProcurementStoreSchema.safeParse(event.currentTarget.value);
        if (selection.success) onStore(selection.data);
      }}>
        {store === null ? <option value="" disabled>请选择店铺</option> : null}
        {Object.entries(storeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </FilterSelect>
    </label>
    <label className="delivery-field">
      <span>范围</span>
      <FilterSelect name="scope" aria-label="事项范围" value={buyer ?? ''} onChange={(event) => onBuyer(event.currentTarget.value === 'mine')}>
        {buyer === null ? <option value="" disabled>请选择事项范围</option> : null}
        <option value="all">全部事项</option>
        <option value="mine">我的事项</option>
      </FilterSelect>
    </label>
  </>;
}
