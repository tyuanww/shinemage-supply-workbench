import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ProductVersionDetailSchema,
  ProductVersionListSchema,
  type ProductVersionDetail,
  type ProductVersionImage,
  type ProductVersionList,
  type ProductVersionSnapshot,
} from '@sw/contracts';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { failureText, readFailureOf } from '../../shared/api/reads.js';

type Load<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'error'; readonly message: string };

export const versionFields = [
  ['skuName', 'SKU 名称'],
  ['barcodeRaw', '条码'],
  ['filingName', '备案名称'],
  ['filingNo', '备案编号'],
  ['productLine', '产品线'],
  ['netContent', '净含量'],
  ['casePack', '箱规'],
  ['outerSize', '外包装尺寸（mm）'],
] satisfies readonly (readonly [Exclude<keyof ProductVersionSnapshot, 'images'>, string])[];

export const packagingSlots: readonly ProductVersionImage['slot'][] = ['outer', 'inner'];

export function slotImages(images: readonly ProductVersionImage[], slot: ProductVersionImage['slot']) {
  return images.filter(image => image.slot === slot).sort((left, right) => left.order - right.order);
}

export function sameVersionImages(before: readonly ProductVersionImage[], after: readonly ProductVersionImage[]) {
  return before.length === after.length && before.every((image, index) => image.id === after[index]?.id);
}

export function versionImagePath({ path, version, image }: {
  readonly path: string;
  readonly version: number;
  readonly image: ProductVersionImage;
}) {
  return `${path}/${version}/images/${encodeURIComponent(image.id)}`;
}

export function versionReadError(error: unknown): string {
  const failure = readFailureOf(error);
  return failure === null ? '请重试。' : failureText(failure);
}

export function useProductVersions(path: string) {
  const [state, setState] = useState<Load<ProductVersionList>>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const [paging, setPaging] = useState<Load<null>>({ kind: 'ready', value: null });
  const moreRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void apiGetWithSignal({ path, schema: ProductVersionListSchema, signal: controller.signal }).then(
      value => { if (!controller.signal.aborted) setState({ kind: 'ready', value }); },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ kind: 'error', message: versionReadError(error) });
      },
    );
    return () => { controller.abort(); abortPaging(moreRequest); };
  }, [path, revision]);

  function reload() {
    abortPaging(moreRequest);
    setPaging({ kind: 'ready', value: null });
    setState({ kind: 'loading' });
    setRevision(value => value + 1);
  }

  function loadMore() {
    if (state.kind !== 'ready' || state.value.nextBefore === null || moreRequest.current !== null) return;
    const controller = new AbortController();
    moreRequest.current = controller;
    const { signal } = controller;
    setPaging({ kind: 'loading' });
    void apiGetWithSignal({ path: `${path}?before=${state.value.nextBefore}`, schema: ProductVersionListSchema, signal }).then(
      page => {
        if (signal.aborted) return;
        setState({ kind: 'ready', value: { items: [...state.value.items, ...page.items], nextBefore: page.nextBefore } });
        setPaging({ kind: 'ready', value: null });
      },
      (error: unknown) => { if (!signal.aborted) setPaging({ kind: 'error', message: versionReadError(error) }); },
    ).finally(() => { if (moreRequest.current === controller) moreRequest.current = null; });
  }

  return { state, paging, loadMore, reload };
}

function abortPaging(request: RefObject<AbortController | null>) {
  request.current?.abort();
  request.current = null;
}

export type ProductVersionDetails = {
  readonly path: string;
  readonly read: (version: ProductVersionDetail['version']) => Promise<ProductVersionDetail>;
};

export function useProductVersionDetails(path: string): ProductVersionDetails {
  const [details] = useState(() => createProductVersionDetails(path));
  useEffect(() => details.clear, [details]);
  return details;
}

function createProductVersionDetails(path: string) {
  const reads = new Map<ProductVersionDetail['version'], Promise<ProductVersionDetail>>();
  let controller = new AbortController();

  function read(version: ProductVersionDetail['version']): Promise<ProductVersionDetail> {
    const existing = reads.get(version);
    if (existing !== undefined) return existing;

    const request = apiGetWithSignal({ path: `${path}/${version}`, schema: ProductVersionDetailSchema, signal: controller.signal })
      .catch((error: unknown) => {
        if (reads.get(version) === request) reads.delete(version);
        throw error;
      });
    reads.set(version, request);
    return request;
  }

  function clear() {
    reads.clear();
    controller.abort();
    controller = new AbortController();
  }

  return { path, read, clear };
}

type Comparison = { readonly selected: ProductVersionDetail; readonly current: ProductVersionDetail };

export function useProductVersionComparison({ details, selected, current }: {
  readonly details: ProductVersionDetails;
  readonly selected: number;
  readonly current: number;
}) {
  const [attempt, setAttempt] = useState(0);
  const key = `${selected}/${current}/${attempt}`;
  const [read, setRead] = useState<{ readonly key: string; readonly state: Load<Comparison> } | null>(null);

  useEffect(() => {
    let isActive = true;
    void Promise.all([details.read(selected), details.read(current)]).then(
      ([selected, current]) => { if (isActive) setRead({ key, state: { kind: 'ready', value: { selected, current } } }); },
      (error: unknown) => { if (isActive) setRead({ key, state: { kind: 'error', message: versionReadError(error) } }); },
    );
    return () => { isActive = false; };
  }, [details, key, selected, current]);

  return {
    state: read?.key === key ? read.state : { kind: 'loading' } satisfies Load<Comparison>,
    reload: () => setAttempt(value => value + 1),
  };
}
