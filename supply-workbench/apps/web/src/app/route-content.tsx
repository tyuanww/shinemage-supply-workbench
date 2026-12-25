import { Button, Result, Skeleton } from 'antd';
import { Suspense, use, useSyncExternalStore, type ComponentType, type ReactElement, type ReactNode } from 'react';

type PageState<Props> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly View: ComponentType<Props> }
  | { readonly kind: 'failed' };

export function deferredPage<Props extends object>(load: () => Promise<ComponentType<Props>>): ComponentType<Props> {
  let state: PageState<Props> = { kind: 'loading' };
  let pending: Promise<PageState<Props>> | undefined;
  const listeners = new Set<() => void>();

  function loadPage() {
    pending ??= load()
      .then((View): PageState<Props> => ({ kind: 'ready', View }), (): PageState<Props> => ({ kind: 'failed' }))
      .then((next) => {
        state = next;
        for (const listener of listeners) listener();
        return next;
      });
    return pending;
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (state.kind === 'loading') void loadPage();
    return () => { listeners.delete(listener); };
  }

  function snapshot(): PageState<Props> | 'server' {
    return state;
  }

  return function DeferredPage(props: Props) {
    const observed = useSyncExternalStore(subscribe, snapshot, (): 'server' => 'server');
    const current = observed === 'server' ? use(loadPage()) : observed;
    switch (current.kind) {
      case 'loading': return <RouteLoading />;
      case 'failed': return <RouteImportFailure />;
      case 'ready': return <current.View {...props} />;
    }
  };
}

export function RouteLoading(): ReactElement {
  return <div role="status" aria-label="正在加载页面" style={{ padding: 24 }}><Skeleton active paragraph={{ rows: 8 }} /></div>;
}

export function RouteContent({ children }: { readonly children: ReactNode }): ReactElement {
  return <Suspense fallback={<RouteLoading />}>{children}</Suspense>;
}

export function RouteImportFailure(): ReactElement {
  return <div role="alert"><Result status="error" title="页面没有加载完成"
    subTitle="请重新加载当前页面。如果仍然失败，请联系管理员。"
    extra={<Button type="primary" onClick={() => window.location.reload()}>重新加载</Button>} /></div>;
}
