import type { ApprovedCodeLink, BomUse, PartLink, Product, ProductContact, ProductImage, PurchaseLine, StockRow } from '@sw/domain';
import type { Page } from '../shared/page.js';
import type {
  ProductCard,
  ProductIdInput,
  ProductListQuery,
  ProductMaterials,
  ProductOverview,
  ProductPurchases,
  ProductPurchasesQuery,
  ProductStock,
} from '../product-archive/views.js';

type ProductStockSources = {
  readonly asOf: string;
  readonly stockRows: readonly StockRow[];
  readonly approvedLinks: readonly ApprovedCodeLink[];
};

/** 读模型只给事实。卡片和明细由用例调 D06。 */
export type ProductOverviewFacts = ProductStockSources & {
  readonly product: Product;
  readonly images: readonly ProductImage[];
  readonly contacts: readonly ProductContact[];
  readonly ownerName?: string | null;
  readonly purchaseLines: readonly PurchaseLine[];
  readonly parts: readonly PartLink[];
  readonly bomUses: readonly BomUse[];
  readonly handlingHints: ProductOverview['handlingHints'];
  readonly bomHeader: ProductOverview['bomHeader'];
};

export type ProductPurchaseFacts = {
  readonly product: Pick<Product, 'barcodeRaw'>;
  readonly purchaseRows: readonly (PurchaseLine & { readonly orderLine: ProductPurchases['rows'][number]['orderLine'] })[];
  readonly inTransitRows: readonly { readonly barcodeRaw: string; readonly row: ProductPurchases['inTransit'][number]['row'] }[];
};

export type ProductStockFacts = ProductStockSources & {
  readonly product: Pick<Product, 'barcodeRaw'>;
  readonly stockViews: ProductStock['factory']['rows'];
  readonly codeLinkViews: ProductStock['factory']['viaCodeLinks'];
};

export type ProductMaterialFacts = {
  readonly parts: readonly PartLink[];
  readonly materialParts: Extract<ProductMaterials, { readonly coverage: unknown }>['parts'];
};

export type ProductListSource = {
  readonly id: string;
  readonly skuName: string;
  readonly barcodeRaw: string;
  readonly barcodeBase: string;
  readonly filingName: string | null;
  readonly filingNo?: string | null;
  readonly netContent: string | null;
  readonly casePack: string | null;
  readonly thumbnail: ProductCard['thumbnail'];
  readonly packagingImages?: ProductCard['packagingImages'];
  readonly contactsAssigned: number;
  readonly ownerName?: string | null;
  readonly lines: readonly PurchaseLine[];
  readonly stockRows: readonly StockRow[];
  readonly approvedLinks: readonly ApprovedCodeLink[];
  readonly parts: readonly PartLink[];
};

export interface ProductQueries {
  listSources(query: ProductListQuery): Promise<{ readonly asOf: string; readonly sources: readonly ProductListSource[]; readonly page: Page }>;
  /** 找不到就抛 NotFoundError。 */
  loadOverview(input: ProductIdInput): Promise<ProductOverviewFacts>;
  loadPurchases(input: ProductPurchasesQuery): Promise<ProductPurchaseFacts>;
  loadStock(input: ProductIdInput): Promise<ProductStockFacts>;
  loadMaterials(input: ProductIdInput): Promise<ProductMaterialFacts>;
}
