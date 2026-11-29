import type { makeProductArchiveVersions, makeProductWorkbookImports, AddProductImage, CreateProduct, GetProductMaterials, GetProductOverview, GetProductPurchases, GetProductStock, HideProductImage, ListProducts, SetProductContacts, SetProductOwner, UpdateProduct } from '@sw/application';

export type ProductApi = {
  list: ListProducts;
  overview: GetProductOverview;
  purchases: GetProductPurchases;
  stock: GetProductStock;
  materials: GetProductMaterials;
  create: CreateProduct;
  update: UpdateProduct;
  addImage: AddProductImage;
  hideImage: HideProductImage;
  unhideImage: HideProductImage;
  contacts: SetProductContacts;
  setOwner: SetProductOwner;
  workbookMaxBytes: number;
  workbooks: ReturnType<typeof makeProductWorkbookImports>;
  versions: ReturnType<typeof makeProductArchiveVersions>;
};
