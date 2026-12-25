import type { GetPartyDetail, GetPartyDetailDeps } from '../boundary.js';
import { kpiFigures } from '../../shared/kpi-figures.js';

export const makeGetPartyDetail =
  (deps: GetPartyDetailDeps): GetPartyDetail =>
  async (input) => {
    const detail = await deps.master.getParty(input);
    const loaded = await deps.master.loadPartyKpi(input);
    const kpi = { ...loaded, from: input.from ?? loaded.from, to: input.to ?? loaded.to };
    return { ...detail, kpis: kpiFigures(kpi), kpiWindow: { from: kpi.from, to: kpi.to } };
  };
