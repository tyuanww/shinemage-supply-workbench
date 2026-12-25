import { CreateProductResponseSchema } from '@sw/contracts';
import { parseBarcode } from '@sw/domain';
import { FileSpreadsheet } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useCan } from '../../shared/actor.js';
import { ApiError, apiErrorMessage, apiUpload } from '../../shared/api/client.js';
import { usePageTitle } from '../../shared/ui/page.js';
import { ProductEditDrawer } from './ProductEditDrawer.js';
import { productCatalogReturn } from './product-catalog-url.js';
import './dossier-review.css';
import { ProductCreateMedia } from './product-create-media.js';
import { readProductEdit, writeProductEdit, writeWorkbookBatch } from './product-edit-url.js';
import './product-create.css';

type Packaging = { readonly outer?: File | undefined; readonly inner?: File | undefined };

export function ProductCreatePage() {
  usePageTitle('新建产品');
  const formId = useId();
  const location = useLocation();
  const back = productCatalogReturn({ detailPath: location.pathname, locationState: location.state });
  const [params, setParams] = useSearchParams();
  const setExcel = (isOpen: boolean) => setParams(writeProductEdit({ search: params.toString(), isOpen }));
  const canImport = useCan('imports.write');
  const form = useCreateProduct(back.to.search);
  return <section className="shell-page product-create">
    <header className="product-create-header">
      <div><h1>新建产品</h1><p>填写档案资料，可分别上传内外包装图。</p></div>
      <div className="product-create-actions">
        <Link {...back} className="product-create-button">返回产品档案</Link>
        {canImport && <button className="product-create-button" type="button" disabled={form.isSaving} onClick={() => setExcel(true)}>
          <FileSpreadsheet aria-hidden />通过 Excel 新建
        </button>}
        <button className="product-create-button" data-variant="primary" form={formId} disabled={form.isSaving}>
          {form.isSaving ? '保存中…' : '保存产品'}
        </button>
      </div>
    </header>
    {form.error !== null && <p role="alert" className="product-create-error">{form.error}</p>}
    <form id={formId} className="product-create-layout" onSubmit={form.submit} aria-label="新建产品资料">
      <fieldset className="product-create-fields" disabled={form.isSaving}><ProductCreateFields /></fieldset>
      <ProductCreateMedia onChange={form.setImage} disabled={form.isSaving} />
    </form>
    {canImport && <ProductEditDrawer product={null} isOpen={readProductEdit(params.toString())}
      batchId={params.get('workbookBatch')}
      setBatchId={batchId => setParams(writeWorkbookBatch({ search: params.toString(), batchId }), { replace: true })}
      onClose={() => setExcel(false)} onCommitted={() => {}}
      receiptDestination={id => productReceipt({ id, catalogSearch: back.to.search })} />}
  </section>;
}

function productReceipt({ id, catalogSearch }: { readonly id: string; readonly catalogSearch: string }) {
  return { to: `/products/${encodeURIComponent(id)}`, state: { catalogSearch } };
}

function useCreateProduct(catalogSearch: string) {
  const navigate = useNavigate();
  const images = useRef<Packaging>({});
  const pending = useRef(false);
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const body = new FormData(event.currentTarget);
    for (const [slot, file] of Object.entries(images.current)) {
      if (file instanceof File) body.set(slot, file);
    }
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      const { id } = await apiUpload({ path: '/api/v1/products', body, schema: CreateProductResponseSchema });
      const { to, state } = productReceipt({ id, catalogSearch });
      void navigate(to, { state, replace: true });
    } catch (failure) {
      setError(createProductError(failure));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return { isSaving, error, submit, setImage(slot: keyof Packaging, file: File | undefined) {
    images.current = { ...images.current, [slot]: file };
  } };
}

function createProductError(failure: unknown): string {
  if (failure instanceof ApiError && failure.code === 'STATE_CONFLICT' && typeof failure.details === 'object'
    && failure.details !== null && 'state' in failure.details && failure.details.state === 'barcode_raw')
    return '该完整条码已建档。可在产品档案中搜索这条条码。';
  return apiErrorMessage(failure) ?? '产品保存失败，请重试。';
}

function ProductCreateFields() {
  return <>
    <section data-slot="card" className="product-create-card" aria-label="产品信息">
      <header data-slot="card-header"><h2>产品信息</h2><p>用 SKU 名称和完整条码识别商品。</p></header>
      <div data-slot="card-content" className="product-create-field-group">
        <ProductCreateField name="skuName" label="SKU 名称" required />
        <ProductCreateField name="barcodeRaw" label="完整条码" hint="13 位数字，可带渠道后缀，如 -2。" required />
        <ProductCreateField name="filingName" label="备案名称" />
        <ProductCreateField name="filingNo" label="备案编号" />
        <ProductCreateField name="productLine" label="产品线" />
      </div>
    </section>
    <section data-slot="card" className="product-create-card" aria-label="包装规格">
      <header data-slot="card-header"><h2>包装规格</h2></header>
      <div data-slot="card-content" className="product-create-field-group">
        <ProductCreateField name="netContent" label="净含量" />
        <ProductCreateField name="casePack" label="装箱数" />
        <ProductCreateField name="outerSize" label="外箱尺寸" />
      </div>
    </section>
  </>;
}

function ProductCreateField({ name, label, hint, required }: {
  readonly name: string; readonly label: string; readonly hint?: string; readonly required?: boolean;
}) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const [error, setError] = useState('');
  const describedBy = [hint === undefined ? '' : hintId, error === '' ? '' : errorId].filter(Boolean).join(' ');
  return <div data-slot="field">
    <label htmlFor={inputId}>{label}{required && <span aria-hidden> *</span>}</label>
    <input data-slot="input" id={inputId} name={name} required={required} aria-invalid={error !== ''}
      aria-describedby={describedBy || undefined} spellCheck={name === 'barcodeRaw' ? false : undefined}
      onInput={event => {
        const input = event.currentTarget;
        const message = fieldError({ input, label });
        input.setCustomValidity(message);
        if (error !== '') setError(message);
      }}
      onBlur={event => { if (event.currentTarget.value !== '') setError(fieldError({ input: event.currentTarget, label })); }}
      onInvalid={event => setError(fieldError({ input: event.currentTarget, label }))} />
    {hint !== undefined && <p id={hintId}>{hint}</p>}
    {error !== '' && <p id={errorId} className="product-create-field-error">{error}</p>}
  </div>;
}

function fieldError({ input, label }: { readonly input: HTMLInputElement; readonly label: string }): string {
  const value = input.value.trim();
  if (value === '') return input.required ? `请填写${label}。` : '';
  if (input.name !== 'barcodeRaw') return '';
  const parsed = parseBarcode(value);
  return parsed.value === null || parsed.issues.some(issue => issue.code === 'BARCODE_LENGTH') ? '请输入有效的完整条码。' : '';
}
