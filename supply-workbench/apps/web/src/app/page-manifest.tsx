import { ProductOriginReturn } from '../pages/products/product-journey.js';
import { catalogViewOf } from '../pages/products/product-catalog-url.js';
import { settingsSection, settingsSectionLabels } from '../pages/settings/settings-section.js';
import { productSection, productSectionLabels } from '../pages/products/product-section.js';
import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { orderLensOf } from '../features/follow-up/index.js';
import { isScheduleRiskAddress, legacyCurrentProgressPath, planningLabels, planningSectionForEntry, progressViewOf, scheduleRiskLabel, type PlanningEntry } from '../features/progress/index.js';
import { SETTINGS_PATH, type NavPath, type NavRoute, type PageGate } from '../shared/page-manifest.js';
import { COORDINATION_VIEW_LABELS, coordinationViewOf } from '../pages/dashboard/coordination-links.js';
import { masterBreadcrumb } from '../pages/master/master-tabs.js';
import { destinations } from './navigation-destinations.js';
import { deferredPage } from './route-content.js';
import { isPlanGroupMode, readGroup, readRiskInbox } from '../features/today/index.js';

const DashboardPage = deferredPage(() => import('../pages/dashboard/DashboardPage.js').then((page) => page.DashboardPage));
const DirectorHomePage = deferredPage(() => import('../pages/director-home/DirectorHomePage.js').then((page) => page.DirectorHomePage));
const ImportBatchPage = deferredPage(() => import('../pages/imports/ImportBatchPage.js').then((page) => page.ImportBatchPage));
const ImportCenter = deferredPage(() => import('../pages/imports/ImportCenter.js').then((page) => page.ImportCenter));
const LineDetailPage = deferredPage(() => import('../pages/lines/detail/LineDetailPage.js').then((page) => page.LineDetailPage));
const LineListPage = deferredPage(() => import('../pages/lines/list/LineListPage.js').then((page) => page.LineListPage));
const MasterPage = deferredPage(() => import('../pages/master/MasterPage.js').then((page) => page.MasterPage));
const PartyPage = deferredPage(() => import('../pages/master/MasterPage.js').then((page) => page.PartyPage));
const MembersPage = deferredPage(() => import('../pages/members/MembersPage.js').then((page) => page.MembersPage));
const ProductCreatePage = deferredPage(() => import('../pages/products/ProductCreatePage.js').then((page) => page.ProductCreatePage));
const ProductDetailPage = deferredPage(() => import('../pages/products/ProductPages.js').then((page) => page.ProductDetailPage));
const ProductListPage = deferredPage(() => import('../pages/products/ProductPages.js').then((page) => page.ProductListPage));
const ProgressPage = deferredPage(() => import('../pages/progress/ProgressPage.js').then((page) => page.ProgressPage));
const ReportDetailPage = deferredPage(() => import('../pages/reports/ReportPages.js').then((page) => page.ReportDetailPage));
const ReportPrintPage = deferredPage(() => import('../pages/reports/ReportPages.js').then((page) => page.ReportPrintPage));
const SettingsPage = deferredPage(() => import('../pages/settings/SettingsPage.js').then((page) => page.SettingsPage));
const TodayPage = deferredPage(() => import('../pages/today/TodayPage.js').then((page) => page.TodayPage));
const TodayRiskInbox = deferredPage(() => import('../pages/today/TodayRiskInbox.js').then((page) => page.TodayRiskInbox));
const PersonalWorkspacePage = deferredPage(() => import('../pages/personal-workspace/PersonalWorkspacePage.js').then((page) => page.PersonalWorkspacePage));

type NavPageEntry = {
  readonly path: NavPath;
  readonly nav: { readonly label: string };
  readonly gate: PageGate;
  readonly menuParent?: never;
  readonly standalone?: never;
  readonly element: ReactNode;
};

type OtherPageEntry = {
  readonly path: string;
  readonly nav: null;
  readonly element: ReactNode;
} & (
  | { readonly gate?: PageGate; readonly menuParent?: never; readonly standalone?: never }
  | { readonly gate: PageGate; readonly menuParent: NavPath; readonly standalone?: never }
  | { readonly gate: PageGate; readonly menuParent?: never; readonly standalone: true }
);

export type PageManifestEntry = (NavPageEntry | OtherPageEntry) & {
  readonly breadcrumb?: string | ((params: URLSearchParams) => readonly string[]);
};

export const PAGE_MANIFEST: readonly PageManifestEntry[] = [
  { path: '/home', nav: { label: '首页' }, gate: 'oversight', element: <DirectorHomePage /> },
  { path: '/today', nav: { label: '今日事项' }, gate: 'always', breadcrumb: todayBreadcrumb, element: <TodayEntry /> },
  { path: '/today/personal', nav: null, gate: 'always', menuParent: '/today', element: <PersonalWorkspacePage /> },
  { path: '/progress', nav: { label: planningLabels.orders }, gate: 'always', breadcrumb: progressBreadcrumb, element: <ProgressPage /> },
  { path: legacyCurrentProgressPath, nav: null, gate: 'always', element: <ProgressPage view="current" /> },
  { path: '/progress/schedule', nav: null, gate: 'always', menuParent: '/progress', breadcrumb: (params) => params.get('lens') === 'risk' ? [scheduleRiskLabel] : [planningBreadcrumb(params, 'orders')], element: <ProgressPage view="schedule" /> },
  { path: '/lines', nav: { label: '跟进中心' }, gate: 'always', breadcrumb: (params) => orderLensOf(params) === 'delivery' ? ['按店铺交付'] : [], element: <LineListPage /> },
  { path: '/lines/:id', nav: null, breadcrumb: '订单行详情', element: <ProductOriginReturn><LineDetailPage /></ProductOriginReturn> },
  { path: '/dashboard', nav: { label: '管理看板' }, gate: 'oversight', breadcrumb: dashboardBreadcrumb, element: <DashboardEntry /> },
  { path: '/members', nav: null, gate: 'oversight', menuParent: '/dashboard', breadcrumb: '成员', element: <MembersPage /> },
  { path: '/reports', nav: null, gate: 'oversight', element: <Navigate to="/dashboard" replace /> },
  { path: '/reports/:id', nav: null, breadcrumb: '周报详情', gate: 'oversight', element: <ReportDetailPage /> },
  { path: '/reports/:id/print', nav: null, gate: 'oversight', standalone: true, element: <ReportPrintPage /> },
  { path: '/progress/development', nav: { label: planningLabels.development }, gate: 'always', breadcrumb: (params) => [planningBreadcrumb(params, 'development')], element: <ProgressPage view="development" /> },
  { path: '/parties/:id', nav: null, breadcrumb: '主体详情', element: <PartyPage /> },
  { path: '/products', nav: { label: '产品档案' }, gate: 'always', breadcrumb: (params) => [catalogViewOf(params.get('view')).label], element: <ProductListPage /> },
  { path: '/products/new', nav: null, gate: 'product-maintenance', menuParent: '/products', breadcrumb: '新建产品', element: <ProductCreatePage /> },
  { path: '/products/:id', nav: null, breadcrumb: (params) => ['产品详情', productSectionLabels[productSection(params)]], element: <ProductDetailPage /> },
  { path: '/imports', nav: { label: '数据接入' }, gate: 'imports', element: <ProductOriginReturn><ImportCenter /></ProductOriginReturn> },
  { path: '/imports/:id', nav: null, breadcrumb: '导入批次', gate: 'imports', menuParent: '/imports', element: <ProductOriginReturn><ImportBatchPage /></ProductOriginReturn> },
  { path: '/master', nav: null, gate: 'review', menuParent: '/imports', breadcrumb: masterBreadcrumb, element: <ProductOriginReturn><MasterPage /></ProductOriginReturn> },
  { path: SETTINGS_PATH, nav: null, breadcrumb: (params) => ['系统设置', settingsSectionLabels[settingsSection(params).activeKey]], gate: 'admin', element: <SettingsPage /> },
];

function TodayEntry() {
  const [params] = useSearchParams();
  return params.get('view') === 'risk' ? <TodayRiskInbox location={readRiskInbox(params)} /> : <TodayPage />;
}

function DashboardEntry() {
  const [params] = useSearchParams();
  if (params.get('view') === 'meeting') return <Navigate to="/dashboard" replace />;
  return <DashboardPage />;
}

function dashboardBreadcrumb(params: URLSearchParams): readonly string[] {
  return [COORDINATION_VIEW_LABELS[coordinationViewOf(params.get('view'))]];
}

function progressBreadcrumb(params: URLSearchParams): readonly string[] {
  const view = progressViewOf(params.get('view'));
  if (view === 'current') return [];
  if (isScheduleRiskAddress('/progress', params.toString())) return [scheduleRiskLabel];
  return [planningBreadcrumb(params, view === 'development' ? 'development' : 'orders')];
}

function planningBreadcrumb(params: URLSearchParams, entry: PlanningEntry): string {
  return planningLabels[planningSectionForEntry(params, entry)];
}

function todayBreadcrumb(params: URLSearchParams): readonly string[] {
  const view = params.get('view');
  if (view === 'arrivals') return ['在途待收'];
  if (view === 'risk') return ['交期风险待处理'];
  return view === 'schedule' || isPlanGroupMode(readGroup(params.toString())) ? ['今日排期'] : ['个人工作台'];
}

export const NAV_ROUTES: readonly NavRoute[] = PAGE_MANIFEST.flatMap((entry) =>
  entry.nav === null ? [] : [{
    to: entry.path,
    label: entry.nav.label,
    gate: entry.gate,
    matchPaths: [entry.path, ...PAGE_MANIFEST.filter((page) => page.menuParent === entry.path).map((page) => page.path)],
    ...(destinations[entry.path] === undefined ? {} : { destinations: destinations[entry.path] }),
  }],
);
