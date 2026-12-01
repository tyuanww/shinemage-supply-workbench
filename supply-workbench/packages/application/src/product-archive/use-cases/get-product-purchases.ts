import { matchChannel, purchaseDistribution, type PurchaseScope } from '@sw/domain';
import type { GetProductPurchases, GetProductPurchasesDeps } from '../boundary.js';

export const makeGetProductPurchases =
  (deps: GetProductPurchasesDeps): GetProductPurchases =>
  async (input) => {
    const scope: PurchaseScope = input.scope ?? 'all_channels';
    const facts = await deps.products.loadPurchases({ productId: input.productId, scope });
    return {
      scope,
      rows: facts.purchaseRows.flatMap((row) => {
        const channelMatch = matchChannel({ lineBarcode: row.barcodeRaw, product: facts.product, scope });
        return channelMatch === null ? [] : [{ orderLine: row.orderLine, channelMatch }];
      }),
      inTransit: facts.inTransitRows.flatMap((row) => {
        const channelMatch = matchChannel({ lineBarcode: row.barcodeRaw, product: facts.product, scope });
        return channelMatch === null ? [] : [{ row: row.row, channelMatch }];
      }),
      ...purchaseDistribution({ lines: facts.purchaseRows, product: facts.product, scope }),
    };
  };
