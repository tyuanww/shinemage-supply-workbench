import { Button, Result, Skeleton } from 'antd';
import { Component, Suspense, type ReactNode } from 'react';
import { useLocation } from 'react-router';

export function RouteLoading() {
  return <div role="status" aria-label="正在加载页面" style={{ padding: 24 }}><Skeleton active paragraph={{ rows: 8 }} /></div>;
}

export function RouteContent({ children }: { readonly children: ReactNode }) {
  const { key } = useLocation();
  return <RouteBoundary entryKey={key}><Suspense fallback={<RouteLoading />}>{children}</Suspense></RouteBoundary>;
}

type Props = { readonly children: ReactNode; readonly entryKey: string };
type State = { readonly entryKey: string; readonly hasError: boolean };

class RouteBoundary extends Component<Props, State> {
  override state: State = { entryKey: this.props.entryKey, hasError: false };

  static getDerivedStateFromProps({ entryKey }: Props, state: State): State | null {
    return entryKey === state.entryKey ? null : { entryKey, hasError: false };
  }

  static getDerivedStateFromError(): Pick<State, 'hasError'> {
    return { hasError: true };
  }

  override render() {
    if (!this.state.hasError) return this.props.children;
    return <RouteImportFailure />;
  }
}

export function RouteImportFailure() {
  return <div role="alert"><Result status="error" title="页面没有加载完成"
    subTitle="请重新加载当前页面。如果仍然失败，请联系管理员。"
    extra={<Button type="primary" onClick={() => window.location.reload()}>重新加载</Button>} /></div>;
}
