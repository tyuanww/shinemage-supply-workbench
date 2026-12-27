import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { fileURLToPath, URLSearchParams } from 'node:url';
import type { Locator, Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';
import { browserFailureLocation, failureMessage, writeAcceptanceJson } from './acceptance-diagnostics.ts';
import { checkBatchProcessing } from './batch-processing-acceptance.ts';
import { checkConfirmedArrivalDownload } from './confirmed-arrival-acceptance.ts';
import { checkFactoryLinkBoard } from './factory-link-acceptance.ts';
import { checkFollowUpDelivery } from './follow-up-delivery-acceptance.ts';
import { checkFollowUpOrderQuery } from './follow-up-order-query-acceptance.ts';
import { checkCrossPageFulfillment } from './cross-page-fulfillment-acceptance.ts';
import { checkDashboardWorkspace } from './dashboard-workspace-acceptance.ts';
import { checkFactoryImportScope } from './factory-import-scope-acceptance.ts';
import { checkRecordSearch } from './record-search-acceptance.ts';
import { checkFrontendCloseout } from './frontend-closeout-acceptance.ts';
import { checkHomeOverdueLayout } from './home-overdue-layout-acceptance.ts';
import { checkHomeRiskInbox } from './home-risk-inbox-acceptance.ts';
import { checkHomeRiskInline } from './home-risk-inline-acceptance.ts';
import {
  checkAccountLogout, checkEmptyProductArchive, checkImportFactoryDetail, checkImportReviewNavigation, IMPORT_LABEL,
} from './import-review-navigation-acceptance.ts';
import { checkPersonalWorkspace } from './personal-workspace-acceptance.ts';
import { checkDirectorHome, checkManagementMeeting, checkOrderLineNote, checkProductDevelopment, checkStoreSchedule } from './procurement-mainline-acceptance.ts';
import { checkPoMasterTemplate } from './po-master-template-acceptance.ts';
import { checkProductFulfillmentRoundtrip } from './product-purchase-acceptance.ts';
import { checkChaseToday, checkFirstBatch, checkKeyboardReceipt, checkTodayDrawer, seedChaseSample, seedDemoFixture } from './procurement-today-acceptance.ts';
import { addStuckSecondBatch, checkStuckRoundTrip, openStuckSecondBatch } from './stuck-follow-up-acceptance.ts';
import { checkRedReview } from './red-review-acceptance.ts';
import { sidebarBack, sidebarGroup, sidebarLink, sidebarNavigation, sidebarRoot } from './sidebar.ts';

const workbook = new URL('../fixtures/synthetic/po-master-procurement.xlsx', import.meta.url);
const workbookName = 'po-master-procurement.xlsx';
const componentCode = '99010003';
const componentPo = 'PO20261117009103';
const importOrderPos = ['PO20261117009001', 'PO20261117009002', 'PO20261117009003', 'PO20261117009004',
  'PO20261117009005', componentPo, 'PO20261117009109', 'PO20261117009110'] as const;

const requireWeb = createRequire(new URL('../packages/report-renderers/package.json', import.meta.url));
const { chromium }: typeof import('../node_modules/.pnpm/node_modules/playwright/index.js') = requireWeb('playwright');
const xlsx: typeof import('../node_modules/.pnpm/node_modules/xlsx/types/index.js') = requireWeb('xlsx');
const origin = new URL(process.env.ACCEPT_API ?? 'http://127.0.0.1:8080');
assert.ok(origin.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname));
assert.equal(process.env.E2E_ALLOW_MUTATION, '1', '本用例创建合成订单行，只能使用隔离库');
const accessCode = process.env.DEV_ACCESS_CODE ?? '';
assert.ok(accessCode, '缺隔离库访问码');
const out = process.env.PREACCEPT_OUT ?? '';
assert.ok(out, '请设定证据目录 PREACCEPT_OUT');
const channel = process.env.ACCEPT_BROWSER ?? 'chrome';
assert.ok(['chrome', 'msedge'].includes(channel));
const users = {
  admin: '0199f0a0-0000-7000-8000-000000000001',
  buyer: '0199f0a0-0000-7000-8000-000000000002',
  buyerPeer: '0199f0a0-0000-7000-8000-000000000003',
  reviewer: '0199f0a0-0000-7000-8000-000000000004',
  manager: '0199f0a0-0000-7000-8000-000000000005',
  lead: '0199f0a0-0000-7000-8000-000000000006',
};
const warehouse = '0199f0a0-0000-7000-8000-000000000010';
const queuePath = '/api/v1/master/review-queue/counts';
const loginPath = '/api/v1/auth/dev/login';
const logoutPath = '/api/v1/auth/logout';
const todayReadPaths = new Set(['/api/v1/today', '/api/v1/today/badge']);
const searchLabel = '搜索单号、品名、供应商';
const headless = process.env.ACCEPT_HEADLESS !== '0';
const browser = await chromium.launch({ headless, channel });
type Role = keyof typeof users;
type BrowserElement = Element;
type ResponseRecord = { readonly role: Role; readonly session: number; readonly path: string; readonly status: number; readonly signedIn: boolean; readonly startedWithSession?: true };
type ExpectedFailure = Pick<ResponseRecord, 'role' | 'path' | 'status'>;
type AcceptanceResult = {
  readonly platform: typeof process.platform;
  readonly browser: string;
  readonly channel: string;
  readonly checks: Record<string, unknown>;
  readonly network: ResponseRecord[];
  readonly exceptions: { readonly role: Role; readonly text: string }[];
  result?: 'pass' | 'fail';
  failure?: string;
  failureAt?: string;
  cleanupFailure?: string;
};
const result: AcceptanceResult = { platform: process.platform, browser: browser.version(), channel, checks: {}, network: [], exceptions: [] };
const expectedFailures: ExpectedFailure[] = [];
let nextSession = 0;
await mkdir(out, { recursive: true });
const progressTimer = setInterval(() => {
  const checks = Object.keys(result.checks);
  console.log(JSON.stringify({ browserProgress: { elapsedMs: Math.round(process.uptime() * 1000),
    completedChecks: checks.length, lastCompleted: checks.at(-1) ?? null } }));
}, 30_000).unref();

try {
  if (process.env.PREACCEPT_NAVIGATION_ONLY === '1') await navigationAcceptance();
  else await procurementAcceptance();
  const errors = unexpectedResponses(result.network);
  assert.deepEqual(errors, []);
  assert.deepEqual(result.exceptions, []);
  result.result = 'pass';
} catch (error) {
  recordFailure(error);
  await saveResult().catch((saveError: unknown) => console.error('Unable to persist the acceptance failure:', failureMessage(saveError)));
}
try {
  await browser.close();
} catch (error) {
  result.result = 'fail';
  result.cleanupFailure = failureMessage(error);
  console.error('Unable to close the acceptance browser:', result.cleanupFailure);
  process.exitCode = 1;
} finally {
  clearInterval(progressTimer);
  await saveResult();
}
console.log(JSON.stringify({ platform: result.platform, checks: Object.keys(result.checks), result: result.result,
  elapsedMs: Math.round(process.uptime() * 1000), failure: result.failure, failureAt: result.failureAt }));

async function saveResult(): Promise<void> {
  await writeAcceptanceJson(join(out, 'result.json'), result);
}

function recordFailure(error: unknown): void {
  result.result = 'fail';
  result.failure = failureMessage(error);
  result.failureAt = browserFailureLocation(error);
  console.error(JSON.stringify({ failure: result.failure, failureAt: result.failureAt }));
  process.exitCode = 1;
}

function navigationVideo(viewport: 'desktop' | 'mobile') {
  const size = viewport === 'desktop' ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  return process.env.PREACCEPT_RECORD_NAVIGATION === '1' ? { recordVideo: { dir: join(out, 'recordings', viewport), size } } : {};
}

async function checkHomeRiskPages(includeOverdueLayout: boolean): Promise<void> {
  const { page: overdueHome } = await open('manager', '/', '/home', navigationVideo('desktop'));
  if (includeOverdueLayout) result.checks.homeOverdueLayout = await checkHomeOverdueLayout({ page: overdueHome, origin, out });
  const { page: touchHome } = await open('manager', '/', '/home', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...navigationVideo('mobile') });
  result.checks.homeRiskInbox = await checkHomeRiskInbox({ desktop: overdueHome, mobile: touchHome, origin, out });
  result.checks.homeRiskInline = await checkHomeRiskInline({ desktop: overdueHome, mobile: touchHome, origin, out });
  await touchHome.context().close();
  await overdueHome.context().close();
}

async function navigationAcceptance(): Promise<void> {
  await checkHomeRiskPages(false);
  const { page: manager } = await open('manager', '/', '/home');
  const { page: buyer, entry } = await open('buyer', '/', '/today');
  await checkShell(buyer, entry);
  const { page: lead } = await open('lead', '/', '/dashboard');
  const { page: reviewer } = await open('reviewer', '/', '/progress');
  const { page: admin } = await open('admin', '/', '/settings');
  await checkBuyerRiskEntry(buyer);
  await checkLegacyPlanningNavigation({ buyer, manager });
  await checkNavigation(buyer);
  await assertManagementEntry(sidebarNavigation(lead));
  const reviewMenu = sidebarNavigation(reviewer);
  await sidebarRoot(reviewMenu);
  await reviewMenu.getByRole('link', { name: IMPORT_LABEL, exact: true }).waitFor();
  await sidebarGroup(reviewMenu, '采购履约').click();
  assert.equal(await reviewMenu.getByRole('link', { name: '管理看板', exact: true }).count(), 0);
  const adminMenu = sidebarNavigation(admin);
  await sidebarGroup(adminMenu, '采购履约').click();
  await adminMenu.getByRole('link', { name: '管理看板', exact: true }).waitFor();
  result.checks.roleNavigation = { buyer: true, manager: true, lead: true, reviewer: true, admin: true };
}

async function procurementAcceptance(): Promise<void> {
  await checkHomeRiskPages(true);
  seedChaseSample();
  const { page: buyer, entry, devtools: buyerDevtools } = await open('buyer', '/', '/today');
  await checkShell(buyer, entry);
  await buyer.getByRole('heading', { name: '个人工作台', exact: true }).waitFor();
  await checkBuyerRiskEntry(buyer);
  result.checks.todayDrawer = await checkTodayDrawer(buyer, origin);
  result.checks.procurementChase = await checkChaseToday({ page: buyer, origin, out });
  result.checks.receipt = await checkKeyboardReceipt({ page: buyer, origin, out });
  const { page: manager, retiredReportRequests: managerRetiredRequests } = await open('manager', '/', '/home');
  await manager.getByRole('region', { name: '新品开发进度', exact: true }).waitFor();
  const directorMenu = sidebarNavigation(manager);
  const home = await directorMenu.getByRole('link', { name: '首页', exact: true }).boundingBox();
  const today = sidebarGroup(directorMenu, '采购履约');
  const todayBox = await today.boundingBox();
  assert.ok(home && todayBox && home.y < todayBox.y, '首页应在采购履约上方');
  await checkEmptyProductArchive(buyer, origin, true);
  await checkEmptyProductArchive(manager, origin, false);
  result.checks.productArchiveImportLink = { buyer: true, manager: false };
  await checkImportRecovery(buyer);
  const importPath = await checkProcurementImport(buyer);
  result.checks.procurementReplayReceipt = await checkProcurementReplayReceipt(buyer, importPath);
  result.checks.sharedImportScope = await checkSharedImportScope(manager, importPath);
  await checkMobileOrders(buyer);
  await checkLineColumns(buyer);
  await checkNavigation(buyer);
  result.checks.colorModes = await checkColorModes(buyer);
  result.checks.partyOrderNavigation = await checkPartyOrderNavigation(buyer);
  result.checks.firstBatch = await checkFirstBatch({ page: buyer, origin, buyer: users.buyer, warehouse });

  const deep = '/lines?lane=material&q=' + componentPo + '#batch';
  const { page: deepBuyer } = await open('buyer', deep);
  await deepBuyer.getByRole('heading', { name: '跟进中心', exact: true }).waitFor();
  await deepBuyer.getByRole('link', { name: componentPo, exact: true }).waitFor();
  await buyer.goto(new URL('/reports', origin).href);
  await buyer.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
  await buyer.goto(new URL('/home', origin).href);
  await buyer.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
  await buyer.goto(new URL('/dashboard', origin).href);
  await buyer.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
  const buyerMenu = sidebarNavigation(buyer);
  await sidebarRoot(buyerMenu);
  assert.equal(await buyerMenu.getByRole('link', { name: '首页', exact: true }).count(), 0);
  await sidebarGroup(buyerMenu, '采购履约').click();
  assert.equal(await buyerMenu.getByRole('link', { name: '管理看板', exact: true }).or(buyerMenu.locator('a[href="/dashboard"]')).count(), 0);
  result.checks.procurementHome = { buyer: '/today', manager: '/home', restoredDeepLink: deep, forbiddenReports: true, forbiddenHome: true, forbiddenDashboard: true };
  result.checks.orderLineNote = await checkOrderLineNote({ page: buyer, manager, origin, out });

  const { page: reviewer, devtools } = await open('reviewer', '/', '/master');
  await checkImportReviewLink(reviewer, importPath);
  result.checks.storeSchedule = await checkStoreSchedule({ page: buyer, manager, origin, out });
  result.checks.productDevelopment = await checkProductDevelopment({ buyer, reviewer, buyerId: users.buyer, reviewerId: users.reviewer, origin, out });
  const { page: lead, retiredReportRequests: leadRetiredRequests } = await open('lead', '/', '/dashboard');
  result.checks.managementNavigation = await checkManagementNavigation({ manager, lead, buyer, reviewer });
  assert.deepEqual([...managerRetiredRequests, ...leadRetiredRequests], [], '日常入口不应读取周会或周报');
  result.checks.dashboardWorkspace = await checkDashboardWorkspace({ page: manager, origin, out });
  const meeting = await checkManagementMeeting({ page: manager, origin, out, materialPo: componentPo });
  result.checks.managementMeeting = meeting;
  result.checks.historicalReport = await checkHistoricalReport({ lead, buyer, reviewer, reportPath: meeting.frozenReport });
  result.checks.pageStories = await checkPageStories({ buyer, manager });
  const reviewerMenu = sidebarNavigation(reviewer);
  await sidebarRoot(reviewerMenu);
  const badge = reviewerMenu.getByRole('link', { name: IMPORT_LABEL, exact: true }).getByText(/^[1-9]\d*\+?$/u);
  await badge.waitFor();
  const visibleCount = (await badge.innerText()).trim();
  assert.match(visibleCount, /^[1-9]\d*\+?$/);
  await devtools.send('Accessibility.enable');
  const { nodes } = await devtools.send('Accessibility.getFullAXTree');
  const importEntry = nodes.find((node) => node.role?.value === 'link' && node.name?.value === IMPORT_LABEL);
  assert.equal(importEntry?.description?.value, `${visibleCount} 项待办`);
  assert.equal(await reviewerMenu.getByRole('link', { name: '关联待处理', exact: true }).count(), 0);
  const queueReads = result.network.filter((row) => row.path === queuePath);
  assert.ok(queueReads.length > 0 && queueReads.every(({ role, status }) => role === 'reviewer' && status === 200));
  result.checks.reviewQueue = { home: '/master', accessibleName: IMPORT_LABEL, describedCount: visibleCount, reads: queueReads.length };
  const { page: admin } = await open('admin', '/', '/settings');
  result.checks.importReviewNavigation = await checkImportReviewNavigation({ admin, buyer, lead, manager, reviewer, origin });
  result.checks.poMasterTemplate = await checkPoMasterTemplate({ page: buyer, origin, out, xlsx });
  result.checks.confirmedArrivalDownload = await checkConfirmedArrivalDownload({ page: buyer, devtools: buyerDevtools, browser, headless, origin, out, warehouse,
    expectSourceFailure: (path, status) => { expectedFailures.push({ role: 'buyer', path, status }); },
  });
  result.checks.factoryLinkBoard = await checkFactoryLinkBoard({
    reviewer, openAdmin: async () => (await open('admin', '/master?tab=factory-link')).page, origin, out,
    expectConflict: (path) => { expectedFailures.push({ role: 'admin', path, status: 409 }); },
  });
  seedDemoFixture(new URL('../fixtures/demo/frontend-closeout.sql', import.meta.url));
  result.checks.importFactoryDetail = await checkImportFactoryDetail(admin, origin);
  result.checks.recordSearch = await checkRecordSearch(buyer, origin, out);
  result.checks.frontendCloseout = await checkFrontendCloseout({ page: admin, buyer, manager, origin, out });
  result.checks.redReview = await checkRedReview({ page: admin, origin, out });
  result.checks.crossPageFulfillment = await checkCrossPageFulfillment({ page: admin, origin, buyer: users.buyer, warehouse });
  result.checks.directorHome = await checkDirectorHome({ page: manager, buyer, lead, origin, out, materialPo: componentPo, weekStart: meeting.weekStart, warehouse });
  const { page: peer } = await open('buyerPeer', '/', '/today');
  result.checks.personalWorkspace = await checkPersonalWorkspace({ buyer, peer, origin,
    expectReceiptFailure: (path) => { expectedFailures.push({ role: 'buyer', path, status: 503 }); },
  });
  result.checks.followUpOrderQuery = await checkFollowUpOrderQuery({ page: buyer, origin, out, po: componentPo, materialCode: componentCode, warehouse });
  result.checks.followUpDelivery = await checkFollowUpDelivery({ page: manager, buyer, origin, out, warehouse });
  result.checks.importArrivalEvidence = await checkImportedArrivalEvidence(buyer, importPath);
  result.checks.factoryImportScope = await checkFactoryImportScope({ buyer, manager, origin });
  result.checks.batchProcessing = await checkBatchProcessing({ buyer, manager, origin, buyerId: users.buyer, warehouse, supplier: 'ui-demo-factory', out, input: 'desktop' });
  result.checks.accountLogout = await checkAccountLogout(buyer, origin, (path) => {
    expectedFailures.push({ role: 'buyer', path, status: 503 });
  });
  const { page: productMobile } = await open('manager', '/products?view=showcase', '/products?view=showcase',
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    result.checks.productFulfillmentRoundtrip = await checkProductFulfillmentRoundtrip({
      admin, desktop: manager, mobile: productMobile, buyer: users.buyer, origin, out, warehouse,
    });
  } finally {
    await productMobile.context().close();
  }
}

async function checkBuyerRiskEntry(buyer: Page): Promise<void> {
  const navigation = sidebarNavigation(buyer);
  await navigation.getByRole('link', { name: '待处理', exact: true, current: 'page' }).waitFor();
  assert.equal(await navigation.getByRole('link', { name: '管理看板', exact: true }).count(), 0);
  const risks = buyer.getByRole('main').getByRole('link', { name: '交期风险', exact: true });
  await risks.press('Enter');
  await buyer.waitForURL(new URL('/today?view=risk', origin).href);
  await buyer.getByRole('region', { name: '交期风险待处理', exact: true }).waitFor();
  await buyer.getByRole('link', { name: '查看今日事项', exact: true }).press('Enter');
  await buyer.waitForURL(new URL('/today', origin).href);
}

async function checkLegacyPlanningNavigation({ buyer, manager }: { readonly buyer: Page; readonly manager: Page }) {
  await buyer.goto(new URL('/progress?view=development&store=dafuyan', origin).href);
  const progress = sidebarNavigation(buyer);
  const development = progress.getByRole('link', { name: '新品开发', exact: true });
  await development.and(progress.locator('[aria-current="page"]')).waitFor();
  const trail = buyer.getByRole('navigation', { name: '当前位置' });
  assert.deepEqual(await trail.getByRole('link').allTextContents(), ['新品开发']);
  assert.equal(await progress.getByRole('link', { name: '当前进度', exact: true }).count(), 0);
  const scheduling = await sidebarLink(progress, '采购履约', '订单与任务排期');
  assert.equal(await scheduling.getAttribute('href'), '/progress/schedule?store=dafuyan');
  await scheduling.click();
  await trail.getByRole('link', { name: '订单与任务排期', exact: true, current: 'page' }).waitFor();
  assert.deepEqual(await trail.getByRole('link').allTextContents(), ['采购履约', '订单与任务排期']);
  const main = buyer.getByRole('main');
  for (const legacy of ['/progress/current?', '/progress?view=current&']) {
    const search = 'store=dafuyan&oa=OA%2B01&scope=mine&drill=overdue&stay=15%2B&page=2&pageSize=100&openLine=first&openLine=second&focusLine=second';
    await buyer.goto(new URL(legacy + search, origin).href);
    await buyer.waitForURL(new URL(`/lines?${search}&lens=delivery`, origin).href);
    await main.getByRole('radio', { name: '按店铺交付', checked: true }).waitFor({ state: 'attached' });
    await progress.getByRole('link', { name: '按店铺交付', exact: true, current: 'page' }).waitFor();
  }
  const heading = main.getByRole('heading', { name: '跟进中心', level: 1, exact: true });
  assert.equal(await heading.evaluate((node) => getComputedStyle(node).clipPath), 'inset(50%)');

  const protectedRisk = new URL('/progress/schedule?lens=risk', origin);
  await buyer.goto(protectedRisk.href);
  await buyer.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
  await manager.goto(protectedRisk.href);
  await sidebarNavigation(manager).getByRole('link', { name: '管理看板', exact: true, current: 'page' }).waitFor();

}

async function checkPageStories({ buyer, manager }: { readonly buyer: Page; readonly manager: Page }) {
  await checkLegacyPlanningNavigation({ buyer, manager });
  const batchId = await addStuckSecondBatch(buyer, origin, warehouse);
  const stuckUrl = new URL('/dashboard?view=legacy&preset=custom&from=2025-01-01&to=2025-02-28&lane=finished&card=overdue', origin);
  await manager.goto(stuckUrl.href);
  const stuckTrigger = manager.getByRole('button', { name: '查看卡点明细 HZ09-0001 第 2 批', exact: true });
  await manager.getByRole('button', { name: '查看卡点明细 HZ09-0001 第 1 批', exact: true }).waitFor();
  const stuck = manager.getByRole('dialog', { name: '卡点批次明细', exact: true });
  await openStuckSecondBatch(manager, stuckTrigger, stuck);
  const opened = new URL(stuckUrl);
  opened.searchParams.set('stuckBatch', batchId);
  assert.equal(manager.url(), opened.href);
  await manager.reload();
  await stuck.getByText('第 2 批', { exact: true }).waitFor();
  const sharedOrder = await checkStuckRoundTrip(manager, stuck, batchId, false);
  await checkStuckRoundTrip(manager, stuck, batchId, true);
  await manager.keyboard.press('Escape');
  await stuck.waitFor({ state: 'hidden' });
  await manager.waitForURL(stuckUrl.href);
  await stuckTrigger.and(manager.locator(':focus')).waitFor();

  await buyer.goto(sharedOrder.href);
  await buyer.getByRole('heading', { name: 'HZ09-0001', exact: true }).waitFor();
  assert.equal(await buyer.getByRole('link', { name: '返回管理看板', exact: true }).count(), 0);
  await buyer.goto(opened.href);
  await buyer.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();

  await checkDashboardAnalyses(manager, stuckUrl);
  await manager.setViewportSize({ width: 320, height: 780 });
  await manager.goto(stuckUrl.href);
  await manager.getByRole('search', { name: '看板筛选' }).getByText(/^\*数据截止/u).waitFor();
  const firstStuck = manager.getByRole('button', { name: /^查看卡点明细/u }).first();
  await firstStuck.waitFor();
  const firstBatch = await firstStuck.boundingBox();
  assert.ok(firstBatch && firstBatch.y >= 0 && firstBatch.y + firstBatch.height <= 780, `手机首屏应能查看第一批卡点 ${JSON.stringify(firstBatch)}`);
  assert.equal(await manager.getByRole('radiogroup', { name: '期间', exact: true }).count(), 0);
  await openStuckSecondBatch(manager, stuckTrigger, stuck);
  await checkStuckRoundTrip(manager, stuck, batchId, false);
  await manager.keyboard.press('Escape');
  await stuck.waitFor({ state: 'hidden' });
  await manager.waitForURL(stuckUrl.href);
  await stuckTrigger.and(manager.locator(':focus')).waitFor();
  await manager.setViewportSize({ width: 1440, height: 900 });
  await openStuckSecondBatch(manager, stuckTrigger, stuck);
  const batchLink = stuck.getByRole('link', { name: '核对本批记录', exact: true });
  await batchLink.press('Enter');
  await manager.waitForURL(sharedOrder.href);
  const removed = await buyer.request.delete(new URL(`/api/v1/batches/${batchId}`, origin).href);
  assert.equal(removed.status(), 204, '清理看板新增的合成批次');
  await manager.getByRole('link', { name: '返回管理看板', exact: true }).press('Enter');
  await manager.waitForURL(opened.href);
  const list = manager.getByRole('region', { name: '卡点明细', exact: true });
  await list.getByText('原批次已不在当前卡点清单，原筛选已保留。', { exact: true }).waitFor();
  await list.and(manager.locator(':focus')).waitFor();
  return { legacyDevelopment: true, scope: 'dafuyan', hiddenPageBanner: true, localDetails: ['卡点', '供应商表现'], dashboardHistoryFilters: true, focusedStuckBatch: true, phoneWidth: 320 };
}

async function checkDashboardAnalyses(manager: Page, stuckUrl: URL): Promise<void> {
  const sidebar = sidebarNavigation(manager);
  const dashboardEntry = sidebar.getByRole('link', { name: '管理看板', exact: true, current: 'page' });
  await dashboardEntry.waitFor();
  const navigation = manager.getByRole('navigation', { name: '管理看板视图' });
  const suppliers = navigation.getByRole('link', { name: '供应商表现', exact: true });
  await suppliers.click();
  await navigation.getByRole('link', { name: '供应商表现', exact: true, current: 'page' }).waitFor();
  assertDashboardPeriod(manager, stuckUrl);
  const supplier = manager.getByRole('button', { name: '合成催货甲厂', exact: true });
  await supplier.click();
  const supplierDetails = manager.getByRole('dialog', { name: '合成催货甲厂 · 期间样本', exact: true });
  await supplierDetails.getByRole('columnheader', { name: '最后实收日', exact: true }).waitFor();
  assert.equal(new URL(manager.url()).searchParams.get('view'), 'suppliers');
  await manager.keyboard.press('Escape');
  await supplierDetails.waitFor({ state: 'hidden' });
  const workload = navigation.getByRole('link', { name: '采购负荷', exact: true });
  await workload.click();
  const workloadHeading = manager.getByRole('heading', { name: '采购负荷', level: 1, exact: true });
  await workloadHeading.waitFor();
  assertDashboardPeriod(manager, stuckUrl);
  await navigation.getByRole('link', { name: '协调总览', exact: true }).click();
  const risk = manager.getByRole('link', { name: '查看排期', exact: true });
  await risk.waitFor();
  const overview = manager.url();
  await risk.click();
  const riskHeading = manager.getByRole('heading', { name: '排期任务进度', level: 1, exact: true });
  await riskHeading.waitFor();
  await dashboardEntry.waitFor();
  const allLaneSchedule = new URL(stuckUrl);
  allLaneSchedule.searchParams.delete('lane');
  assertDashboardPeriod(manager, allLaneSchedule);
  await manager.goBack();
  await manager.waitForURL(overview);
  await risk.and(manager.locator(':focus')).waitFor();
  assertDashboardPeriod(manager, stuckUrl);
  await manager.goForward();
  await riskHeading.waitFor();
  assertDashboardPeriod(manager, allLaneSchedule);
}

function assertDashboardPeriod(page: Page, expected: URL): void {
  const current = new URL(page.url());
  for (const key of ['preset', 'from', 'to', 'lane']) assert.equal(current.searchParams.get(key), expected.searchParams.get(key));
}

function unexpectedResponses(network: readonly ResponseRecord[]): ResponseRecord[] {
  const signedOutSessionReads = new Set<number>();
  const pending = [...expectedFailures];
  const unexpected = network.filter((response) => {
    if (response.path === logoutPath && response.status === 204) signedOutSessionReads.delete(response.session);
    if (response.status < 400) return false;
    if (response.signedIn) {
      const match = pending.findIndex((expected) => expected.role === response.role && expected.path === response.path && expected.status === response.status);
      if (match === -1) return true;
      pending.splice(match, 1);
      return false;
    }
    if (todayReadPaths.has(response.path) && response.status === 401 && response.startedWithSession === true) return false;
    if (response.path !== '/api/v1/me' || response.status !== 401 || signedOutSessionReads.has(response.session)) return true;
    signedOutSessionReads.add(response.session);
    return false;
  });
  assert.deepEqual(pending, [], '确认浏览器观测到了刻意触发的失败响应');
  return unexpected;
}

async function open(role: Role, path: string, landing = path, options?: Parameters<typeof browser.newContext>[0]) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const devtools = await context.newCDPSession(page);
  let signedIn = false;
  const session = ++nextSession;
  const signedInTodayReads = new Set<string>();
  const retiredReportRequests: string[] = [];
  devtools.on('Network.requestWillBeSent', ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== origin.origin) return;
    if (signedIn && todayReadPaths.has(url.pathname) && request.method === 'GET') signedInTodayReads.add(requestId);
    if (/^\/api\/v1\/(?:dashboard\/management-meeting|reports)(?:\/|$)/u.test(url.pathname)) retiredReportRequests.push(url.pathname);
  });
  devtools.on('Network.loadingFailed', ({ requestId }) => { signedInTodayReads.delete(requestId); });
  devtools.on('Network.responseReceived', ({ requestId, response }) => {
    const url = new URL(response.url);
    if (url.origin !== origin.origin) return;
    if (url.pathname === loginPath && response.status === 200) signedIn = true;
    if (url.pathname === logoutPath && response.status === 204) signedIn = false;
    const startedWithSession = signedInTodayReads.delete(requestId);
    result.network.push({ role, session, path: url.pathname, status: response.status, signedIn,
      ...(startedWithSession ? { startedWithSession } : {}) });
  });
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    result.exceptions.push({ role, text: exceptionDetails.text });
  });
  await devtools.send('Network.enable');
  await devtools.send('Runtime.enable');
  await page.goto(new URL(path, origin).href);
  const submit = page.getByRole('button', { name: '登录', exact: true });
  await submit.waitFor();
  assert.equal(await submit.getAttribute('type'), 'submit');
  await page.getByLabel('用户').fill(users[role]);
  await page.getByLabel('访问码').fill(accessCode);
  const loggedIn = page.waitForResponse((response) =>
    new URL(response.url()).pathname === loginPath && response.request().method() === 'POST');
  const loadedEntry = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === origin.origin && /^\/assets\/index-[\w-]+\.js$/.test(url.pathname)
      && response.request().resourceType() === 'script';
  }).then(async (response) => {
    assert.ok(response.ok());
    return { asset: new URL(response.url()).pathname, sha256: createHash('sha256').update(await response.body()).digest('hex') };
  });
  const reviewQueue = role === 'reviewer' ? page.waitForResponse((response) => new URL(response.url()).pathname === queuePath) : undefined;
  const [login, entry, queue] = await Promise.all([loggedIn, loadedEntry, reviewQueue, page.getByLabel('访问码').press('Enter')]);
  assert.equal(login.status(), 200);
  await page.waitForURL(new URL(landing, origin).href);
  if (queue) assert.equal(queue.status(), 200);
  return { page, entry, devtools, retiredReportRequests };
}

async function checkManagementNavigation({ manager, lead, buyer, reviewer }: {
  readonly manager: Page;
  readonly lead: Page;
  readonly buyer: Page;
  readonly reviewer: Page;
}) {
  const dashboard = new URL('/dashboard', origin).href;
  const retired = ['/dashboard?view=meeting&store=dafuyan&weekStart=2026-11-23#previous', '/reports?weekStart=2026-11-23#history'] as const;
  const modules = ['协调总览', '供应商表现', '采购负荷'];
  await lead.getByRole('heading', { name: '协调总览', exact: true }).waitFor();
  for (const path of retired) {
    await manager.goto(new URL(path, origin).href);
    await manager.waitForURL(dashboard);
    await manager.getByRole('heading', { name: '协调总览', exact: true }).waitFor();
    await assertManagementEntry(sidebarNavigation(manager));
    await assertDashboardViews(manager, modules);
  }
  await lead.setViewportSize({ width: 320, height: 780 });
  await lead.getByRole('button', { name: '打开菜单', exact: true }).click();
  await assertManagementEntry(sidebarNavigation(lead.getByRole('dialog', { name: '导航', exact: true })));
  await lead.keyboard.press('Escape');
  await assertDashboardViews(lead, modules);

  for (const [page, path] of [[buyer, retired[0]], [reviewer, retired[1]]] as const) {
    const denied = new URL(path, origin).href;
    await page.goto(denied);
    await page.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
    assert.equal(page.url(), denied);
  }
  return { manager: ['/home', '/dashboard'], leadHome: '/dashboard', modules, retired, phoneWidth: 320 };
}

async function assertManagementEntry(menu: Locator): Promise<void> {
  await menu.getByRole('link', { name: '管理看板', exact: true, current: 'page' }).waitFor();
  assert.equal(await menu.getByRole('button', { name: '管理看板', exact: true }).count(), 0);
}

async function assertDashboardViews(page: Page, expected: readonly string[]): Promise<void> {
  const links = page.getByRole('navigation', { name: '管理看板视图' }).getByRole('link');
  assert.deepEqual(await links.allTextContents(), expected);
}

async function checkHistoricalReport({ lead, buyer, reviewer, reportPath }: {
  readonly lead: Page;
  readonly buyer: Page;
  readonly reviewer: Page;
  readonly reportPath: string;
}) {
  await lead.goto(new URL(reportPath, origin).href);
  await lead.getByRole('heading', { name: '周报详情', exact: true }).waitFor();
  const breadcrumb = lead.getByRole('navigation', { name: '当前位置' });
  assert.deepEqual(await breadcrumb.getByRole('link').allTextContents(), ['周报详情']);
  const download = lead.waitForEvent('download');
  await lead.getByRole('button', { name: '导出 Excel', exact: true }).click();
  assert.match((await download).suggestedFilename(), /\.xlsx$/);
  await lead.goto(new URL(reportPath + '/print', origin).href);
  await lead.getByRole('heading', { name: '管理周会 · 达肤妍', exact: true }).waitFor();
  assert.equal(await sidebarNavigation(lead).count(), 0);
  await checkReportPaper(lead);

  const forbidden = { name: '这个角色看不到这页。', exact: true };
  await buyer.goto(new URL(reportPath + '/print', origin).href);
  await buyer.getByRole('heading', forbidden).waitFor();
  await reviewer.goto(new URL(reportPath, origin).href);
  await reviewer.getByRole('heading', forbidden).waitFor();
  await reviewer.goto(new URL('/progress', origin).href);
  return { reportPath, export: 'xlsx', printed: true, deniedRoles: ['buyer', 'reviewer'] };
}

async function checkReportPaper(page: Page) {
  await page.emulateMedia({ colorScheme: 'dark' });
  try {
    await page.locator('html[data-color-mode="dark"]').waitFor();
    assert.equal(await page.locator('html').evaluate((html) => getComputedStyle(html).colorScheme), 'dark');
    await page.emulateMedia({ media: 'print' });
    const main = page.locator('main.report-print');
    const paper = await main.evaluate((main) => ({
      background: getComputedStyle(main).backgroundColor,
      scheme: getComputedStyle(main).colorScheme,
      title: getComputedStyle(main.querySelector('h1') ?? main).color,
    }));
    assert.deepEqual(paper, { background: 'rgb(255, 255, 255)', scheme: 'light', title: 'rgb(61, 60, 79)' });
    const dataTable = main.getByRole('table').filter({ has: page.getByRole('columnheader', { name: '采购事项', exact: true }) })
      .filter({ has: page.locator('tbody > tr[data-row-key]') }).first();
    const table = await dataTable.evaluate((element) => {
      const header = element.querySelector(':scope > thead');
      const row = element.querySelector(':scope > tbody > tr[data-row-key]');
      if (header === null || row === null) throw new Error('周报采购事项表缺少表头或数据行');
      return { header: getComputedStyle(header).display, row: getComputedStyle(row).breakInside };
    });
    assert.deepEqual(table, { header: 'table-header-group', row: 'avoid' });
    await page.screenshot({ path: join(out, 'weekly-print-320.png'), animations: 'disabled' });
    if (headless) {
      const pdf = await page.pdf({ path: join(out, 'weekly-print-a4.pdf'), preferCSSPageSize: true });
      assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    }
  } finally {
    await page.emulateMedia({ media: null, colorScheme: null });
  }
}

async function checkShell(page: Page, entry: { readonly asset: string; readonly sha256: string }) {
  const header = page.getByRole('banner');
  await header.getByRole('navigation', { name: '当前位置' }).getByText('个人工作台', { exact: true }).and(page.locator('[aria-current="page"]')).waitFor();
  assert.equal(await header.getByText('开发登录', { exact: true }).count(), 0);
  const search = page.getByRole('button', { name: searchLabel });
  const mac = process.platform === 'darwin';
  const label = mac ? '⌘K' : 'Ctrl+K';
  await search.getByText(searchLabel, { exact: true }).waitFor();
  assert.equal(await search.getAttribute('aria-keyshortcuts'), mac ? 'Meta+K' : 'Control+K');
  await page.keyboard.press(mac ? 'Meta+k' : 'Control+k');
  await page.getByRole('dialog', { name: '搜索' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: '搜索' }).waitFor({ state: 'hidden' });

  const icon = page.locator('link[rel="icon"]');
  const iconHref = await icon.getAttribute('href');
  assert.ok(iconHref);
  const iconUrl = new URL(iconHref, origin);
  assert.equal(iconUrl.pathname, '/favicon.png');
  assert.equal(await icon.getAttribute('sizes'), '64x64');
  const iconResponse = await page.request.get(iconUrl.href);
  assert.equal(iconResponse.status(), 200);
  assert.match(iconResponse.headers()['content-type'] ?? '', /^image\/png/);
  const iconSize = await page.evaluate(async (href) => {
    const image = document.createElement('img');
    image.src = href;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, iconUrl.href);
  assert.deepEqual(iconSize, [64, 64]);
  const brand = page.getByRole('link', { name: 'SHINE MAGE Supply', exact: true });
  await brand.waitFor();
  assert.equal(await brand.getAttribute('href'), '/');
  const brandAssets = await brand.locator('img').evaluateAll(async (images) => Promise.all(images.map(async (image) => {
    if (!(image instanceof globalThis.HTMLImageElement)) throw new Error('品牌资源需要为可解码的图片');
    await image.decode();
    return new URL(image.src).pathname;
  })));
  assert.deepEqual(brandAssets, ['/brand-symbol.png', '/brand-wordmark.png']);
  const asset = await page.locator('script[type="module"][src]').getAttribute('src');
  assert.match(asset ?? '', /^\/assets\/[^/]+\.js$/);
  assert.equal(entry.asset, asset);
  result.checks.shell = { shortcut: label, favicon: iconHref, iconSize, brandAssets, ...entry };
}

async function checkMobileOrders(page: Page) {
  const po = 'PO' + Date.now();
  const rows = [
    { nameRaw: '验收同单甲款温和洁面净润规格一百毫升', itemCodeRaw: 'PREACCEPT-A1', duplicate: true },
    { nameRaw: '验收同单甲款温和洁面净润规格一百毫升', itemCodeRaw: 'PREACCEPT-A1', duplicate: true },
    { nameRaw: '验收同单乙款温和洁面净润规格一百毫升', itemCodeRaw: 'PREACCEPT-B2', duplicate: false },
  ];
  const orderRows = [];
  for (const line of rows) {
    const response = await page.request.post(new URL('/api/v1/lines', origin).href, {
      data: { nameRaw: line.nameRaw, itemCodeRaw: line.itemCodeRaw, poRaw: po, lane: 'finished', qtyOrdered: 90_000, unit: '件', receiverPartyId: warehouse, buyerUserId: users.buyer },
    });
    assert.ok(response.ok(), '建立同 PO 夹具 HTTP ' + response.status());
    const body = await response.json();
    assert.ok(typeof body.line?.id === 'string' && body.line.id.length > 0);
    orderRows.push({ ...line, id: body.line.id });
  }
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(new URL('/lines?lane=finished&q=' + po, origin).href);
  const checks = [];
  for (const line of orderRows) {
    const detail = page.locator('a[href="/lines/' + encodeURIComponent(line.id) + '"]');
    const row = page.getByRole('row').filter({ has: detail });
    await row.waitFor();
    const fields = [
      row.getByRole('link', { name: po, exact: true }),
      row.getByText(line.nameRaw, { exact: true }),
      row.getByText('商品编码 ' + line.itemCodeRaw, { exact: true }),
    ];
    if (line.duplicate) {
      fields.push(row.getByText('订单行 ' + line.id, { exact: true }));
      const checkbox = row.getByRole('checkbox', { name: new RegExp(line.id) });
      await checkbox.check();
      assert.ok(await checkbox.isChecked());
      await checkbox.uncheck();
    }
    for (const field of fields) assert.equal(await textClipping(field), null, '320 像素下识别订单的字段必须完整在单元格内');
    checks.push({ po, code: line.itemCodeRaw, distinguishedByLineId: line.duplicate });
  }
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  await page.screenshot({ path: join(out, 'mobile-orders.png'), animations: 'disabled' });
  result.checks.mobile = checks;

  const queryBeforePreview = new URL(page.url()).search;
  await page.getByRole('button', { name: '预览', exact: true }).first().click();
  const preview = page.getByRole('dialog', { name: po + ' 预览', exact: true });
  await preview.getByRole('heading', { name: '订单行资料', exact: true }).waitFor();
  const quantity = preview.locator('dl > div').filter({ has: page.getByText('订单量', { exact: true }) });
  const amount = quantity.getByText('90,000 件', { exact: true });
  const amounts: { viewport: number; lines: number }[] = [];
  for (const viewport of [320, 390]) {
    await page.setViewportSize({ width: viewport, height: 780 });
    await page.screenshot({ path: join(out, 'mobile-order-preview-' + viewport + '.png'), animations: 'disabled' });
    assert.equal(await textClipping(amount), null, viewport + ' 像素下手机预览里的数量需要完整可见');
    const lines = await amount.evaluate((element: BrowserElement) => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      return new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.y))).size;
    });
    assert.equal(lines, 1, viewport + ' 像素下数量必须一行可读');
    amounts.push({ viewport, lines });
  }
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'hidden' });
  assert.equal(new URL(page.url()).search, queryBeforePreview);
  result.checks.orderPreview = { amounts, filterPreserved: true };
}

async function checkLineColumns(page: Page) {
  const address = new URL(page.url());
  address.searchParams.set('hide', 'stage');
  await page.goto(address.href);
  const phaseHeader = page.getByRole('columnheader', { name: '阶段', exact: true }).first();
  const dueHeader = page.getByRole('columnheader', { name: '到货', exact: true });
  const display = page.getByRole('button', { name: '显示设置', exact: true });
  const listActions = page.getByRole('button', { name: '清单操作', exact: true });
  const menu = page.getByRole('menu', { name: '显示设置', exact: true });
  const exportLink = page.getByRole('link', { name: '导出 Excel', exact: true });
  const mobile = [];
  for (const width of [320, 340, 341, 390, 767]) {
    await page.setViewportSize({ width, height: 720 });
    await phaseHeader.waitFor();
    await dueHeader.waitFor({ state: width > 340 ? 'visible' : 'hidden' });
    await listActions.waitFor();
    if (await listActions.getAttribute('aria-expanded') === 'false') await listActions.press('Enter');
    await display.click();
    await menu.getByRole('menuitemradio', { name: '舒适', exact: true }).waitFor();
    assert.equal(await menu.getByRole('menuitemcheckbox').count(), 0, `${width} 像素手机显示菜单使用固定列`);
    await page.keyboard.press('Escape');
    const headers = await downloadLineHeaders(page, exportLink);
    assert.deepEqual(headers, width > 340
      ? ['采购单号', '品名', '阶段', '下一到货', '卡了几天']
      : ['采购单号', '品名', '阶段', '卡了几天']);
    mobile.push({ width, headers });
  }

  await page.setViewportSize({ width: 768, height: 720 });
  await listActions.waitFor({ state: 'hidden' });
  await display.press('ArrowDown');
  const phase = menu.getByRole('menuitemcheckbox', { name: '阶段', exact: true });
  await phase.waitFor();
  assert.equal(await phase.getAttribute('aria-checked'), 'false');
  await phaseHeader.waitFor({ state: 'hidden' });
  await phase.press('Space');
  await page.waitForURL((url) => !url.searchParams.has('hide'));
  await phaseHeader.waitFor();
  assert.equal(await phase.getAttribute('aria-checked'), 'true');
  await page.keyboard.press('Escape');
  await phase.waitFor({ state: 'hidden' });
  await display.and(page.locator(':focus')).waitFor();
  const shown = await downloadLineHeaders(page, exportLink);
  assert.ok(shown.includes('阶段'));
  await display.click();
  await phase.click();
  await page.waitForURL((url) => url.searchParams.get('hide') === 'stage');
  await phaseHeader.waitFor({ state: 'hidden' });
  assert.equal(await phase.getAttribute('aria-checked'), 'false');
  await page.keyboard.press('Escape');
  const hidden = await downloadLineHeaders(page, exportLink);
  assert.deepEqual(hidden, shown.filter((header) => header !== '阶段'));
  assert.ok(hidden.includes('采购单号'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await phaseHeader.waitFor({ state: 'hidden' });
  assert.deepEqual(await downloadLineHeaders(page, exportLink), hidden);
  result.checks.lineColumns = { mobile, desktop: { widths: [768, 1440], hidden, shown } };
}

async function downloadLineHeaders(page: Page, link: Locator): Promise<string[]> {
  const pending = page.waitForEvent('download');
  await link.click();
  const download = await pending;
  const book = xlsx.read(await readFile(await download.path()));
  const sheet = book.Sheets['订单行'];
  assert.ok(sheet);
  const [headers, firstRow] = xlsx.utils.sheet_to_json<string[]>(sheet, { header: 1 });
  assert.ok(headers && firstRow);
  assert.equal(firstRow[0], new URL(page.url()).searchParams.get('q'));
  return headers;
}

async function checkNavigation(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL('/products?view=showcase', origin).href);
  const desktopSidebar = sidebarNavigation(page);
  const focused = page.locator(':focus');
  await sidebarBack(desktopSidebar).press('Enter');
  const planning = sidebarGroup(desktopSidebar, '产品档案');
  await planning.and(focused).waitFor();
  assert.equal(await planning.getAttribute('aria-current'), 'true');
  const desktopItem = await planning.boundingBox();
  assert.ok(desktopItem && desktopItem.height >= 40);
  const desktopPaint = await sidebarItemPaint(planning);
  assert.deepEqual(desktopPaint, {
    height: '32px', radius: '12px', background: 'rgb(230, 165, 184)',
    selectionBorder: '0px', focusStyle: 'solid', focusRing: '3px', focusColor: 'rgb(105, 89, 133)',
  });
  const followUp = desktopSidebar.getByRole('link', { name: '数据接入', exact: true });
  const location = page.url();
  const navItem = await followUp.boundingBox();
  assert.ok(navItem);
  await followUp.focus();
  assert.equal((await sidebarItemPaint(followUp)).focusStyle, 'solid');
  await page.mouse.move(navItem.x + navItem.width / 2, navItem.y + navItem.height / 2);
  await page.mouse.down();
  await page.mouse.move(navItem.x + navItem.width + 28, navItem.y + navItem.height + 16, { steps: 8 });
  await page.mouse.up();
  assert.equal(page.url(), location);
  assert.equal((await sidebarItemPaint(followUp)).focusStyle, 'none');
  assert.equal((await sidebarItemPaint(planning)).selectionBorder, '0px');
  assert.equal(await followUp.getAttribute('draggable'), 'false');
  await planning.press('Enter');
  await sidebarBack(desktopSidebar).and(focused).waitFor();
  const back = sidebarBack(desktopSidebar);
  assert.equal((await sidebarItemPaint(back)).focusStyle, 'solid');
  await back.hover();
  assert.equal((await sidebarItemPaint(back)).focusStyle, 'solid');
  await desktopSidebar.getByRole('link', { name: '橱窗', exact: true }).hover();
  await back.and(focused).waitFor();
  assert.equal((await sidebarItemPaint(back)).focusStyle, 'solid');
  assert.equal((await sidebarItemPaint(back)).selectionBorder, '0px');
  await back.click();
  await planning.and(focused).waitFor();
  const pointerReturn = await sidebarItemPaint(planning);
  assert.equal(pointerReturn.focusStyle, 'none');
  assert.equal(pointerReturn.selectionBorder, '0px');
  assert.equal(pointerReturn.background, desktopPaint.background);
  await page.setViewportSize({ width: 320, height: 780 });
  const toggle = page.getByRole('button', { name: '打开菜单', exact: true });
  await toggle.waitFor();
  const target = await toggle.boundingBox();
  assert.ok(target && target.width >= 44 && target.height >= 44);
  await toggle.press('Enter');
  const navigation = page.getByRole('dialog', { name: '导航', exact: true });
  const mobileSidebar = sidebarNavigation(navigation);
  await sidebarRoot(mobileSidebar);
  await mobileSidebar.getByRole('link', { name: '新品开发', exact: true }).waitFor();
  assert.equal(await mobileSidebar.getByRole('link', { name: '当前进度', exact: true }).count(), 0);
  const link = await sidebarLink(mobileSidebar, '采购履约', '订单查询');
  await link.waitFor();
  const item = await link.boundingBox();
  assert.ok(item && item.width >= 44 && item.height >= 44);
  await link.hover();
  const mobilePaint = await sidebarItemPaint(link);
  assert.equal(mobilePaint.height, desktopPaint.height);
  assert.equal(mobilePaint.radius, desktopPaint.radius);
  assert.notEqual(mobilePaint.background, desktopPaint.background);
  assert.notEqual(mobilePaint.background, 'rgba(0, 0, 0, 0)');
  assert.equal(mobilePaint.selectionBorder, '0px');
  await page.screenshot({ path: join(out, 'mobile-navigation.png'), animations: 'disabled' });
  const hasFocus = () => link.evaluate((node: BrowserElement) => node.ownerDocument.activeElement === node);
  for (let step = 0; step < 24 && !await hasFocus(); step++) await page.keyboard.press('Tab');
  assert.ok(await hasFocus(), 'Tab 可聚焦手机菜单中的订单查询');
  await page.keyboard.press('Enter');
  await page.waitForURL(new URL('/lines', origin).href);
  await page.getByRole('heading', { name: '跟进中心', exact: true }).waitFor();
  await navigation.waitFor({ state: 'hidden' });
  const brand = page.getByRole('banner').getByRole('link', { name: 'SHINE MAGE Supply', exact: true });
  await brand.click();
  await page.waitForURL(new URL('/today', origin).href);
  result.checks.navigation = { accessibleName: '订单查询', touch: [target.width, target.height], itemTouch: [item.width, item.height], desktopPaint, mobilePaint, keyboardNavigated: true, desktopGroupFocusRestored: true, hoverPreservesFocusRing: true, pointerDragRingSuppressed: true, mobileBrandHome: '/today' };
}

function sidebarItemPaint(item: Locator) {
  return item.evaluate((node) => {
    const style = getComputedStyle(node, '::before');
    return {
      height: style.height, radius: style.borderTopLeftRadius, background: style.backgroundColor,
      selectionBorder: style.borderTopWidth, focusStyle: style.outlineStyle, focusRing: style.outlineWidth, focusColor: style.outlineColor,
    };
  });
}

async function checkColorModes(page: Page) {
  const themeMenu = page.getByRole('button', { name: '颜色模式', exact: true });
  const choose = async (label: '浅色' | '深色' | '跟随系统') => {
    await themeMenu.click();
    await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  };
  const expectMode = async (mode: 'light' | 'dark') => {
    await page.locator(`html[data-color-mode="${mode}"]`).waitFor();
    assert.equal(await page.locator('html').evaluate((element) => getComputedStyle(element).colorScheme), mode);
  };
  await choose('深色');
  await expectMode('dark');
  await page.reload();
  await expectMode('dark');
  await choose('浅色');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await expectMode('light');
  assert.equal(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches), true);
  await choose('跟随系统');
  await expectMode('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expectMode('light');

  const focused = page.locator(':focus');
  const system = page.getByRole('menuitemradio', { name: '跟随系统', exact: true });
  await system.waitFor({ state: 'hidden' });
  await themeMenu.press('Enter');
  await system.focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  const search = page.getByRole('dialog', { name: '搜索', exact: true });
  await search.getByRole('combobox').and(focused).waitFor();
  await page.locator('button[aria-label="颜色模式"][aria-expanded="false"]').waitFor({ state: 'attached' });
  await system.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await search.waitFor({ state: 'hidden' });
  await themeMenu.and(focused).waitFor();

  return { explicitThemeSurvivesReload: true, explicitLightOverridesDarkSystem: true, systemChangesWithoutReload: true, searchShortcutDismissesMenu: true };
}

async function checkPartyOrderNavigation(page: Page) {
  const partyId = 'hz09-factory-b';
  const partyName = '合成催货乙厂';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL('/parties/' + partyId, origin).href);
  await page.getByRole('heading', { name: '主体 ' + partyName, exact: true }).waitFor();
  await page.getByRole('heading', { name: '别名', exact: true }).waitFor();
  await page.getByRole('heading', { name: '指标', exact: true }).waitFor();
  await page.getByText(/近一个月/).waitFor();
  assert.equal(await page.getByRole('main').getByRole('tab').count(), 0);

  await page.getByRole('link', { name: '查看供应商订单', exact: true }).press('Enter');
  await page.waitForURL((url) => url.pathname === '/lines'
    && url.searchParams.get('lane') === 'all' && url.searchParams.get('supplierPartyId') === partyId);
  await page.getByRole('link', { name: 'HZ09-0250', exact: true }).waitFor();

  await page.goBack();
  await page.setViewportSize({ width: 320, height: 780 });
  await page.getByRole('link', { name: '查看代工厂相关订单', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/lines'
    && url.searchParams.get('lane') === 'all' && url.searchParams.get('factoryPartyId') === partyId);
  await page.getByRole('heading', { name: '跟进中心', exact: true }).waitFor();
  await page.getByRole('link', { name: 'HZ09-0251', exact: true }).waitFor();
  const factoryOrders = await page.getByRole('link', { name: /^HZ09-\d{4}$/ }).allTextContents();
  assert.deepEqual(factoryOrders, ['HZ09-0251']);
  await page.setViewportSize({ width: 1440, height: 900 });
  return { supplierPartyId: partyId, supplierOrder: 'HZ09-0250', factoryPartyId: partyId, factoryOrders, phoneWidth: 320 };
}

async function checkImportRecovery(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL('/imports', origin).href);
  const path = '/api/v1/imports/detect';
  const input = page.locator('input[type="file"]');
  const goodWorkbook = await readFile(workbook);
  const malformed = [
    { name: '误标为工作簿.xlsx', buffer: Buffer.from('not an Excel workbook') },
    { name: '截断工作簿.xlsx', buffer: goodWorkbook.subarray(0, goodWorkbook.length - 22) },
  ];
  const detect = (response: { url(): string; request(): { method(): string } }) =>
    new URL(response.url()).pathname === path && response.request().method() === 'POST';
  for (const file of malformed) {
    const [response] = await Promise.all([
      page.waitForResponse(detect),
      input.setInputFiles({ ...file, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    ]);
    assert.equal(response.status(), 400, '不可读取的工作簿应返回文件校验错误');
    expectedFailures.push({ role: 'buyer', path, status: 400 });
    const alert = page.getByRole('alert').filter({ hasText: '无法解析文件' });
    await alert.waitFor();
    assert.match(await alert.innerText(), /更换文件.*重新导出/);
    assert.equal(await page.getByRole('button', { name: '预览变更', exact: true }).count(), 0);
  }
  const wrong = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wrong, xlsx.utils.aoa_to_sheet([['说明', '备注'], ['合成', '错表']]), '备注');
  const format = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  await input.setInputFiles({ name: '错误表头.xlsx', buffer: xlsx.write(wrong, { type: 'buffer', bookType: 'xlsx' }), mimeType: format });
  await page.getByText('未识别到可用的导入模板', { exact: true }).waitFor();
  await page.getByRole('button', { name: '更换文件', exact: true }).waitFor();
  await page.screenshot({ path: join(out, 'import-recovery.png'), animations: 'disabled' });
  await checkUploadReplacement(page, goodWorkbook, format);
  result.checks.importRecovery = { rejectedWorkbooks: malformed.length, unrecognizedHeaders: true, replacedWithValidWorkbook: true, latePreviewIgnored: true };
}

async function checkUploadReplacement(page: Page, goodWorkbook: Buffer, mimeType: string) {
  const staleBook = xlsx.read(goodWorkbook);
  xlsx.utils.book_append_sheet(staleBook, xlsx.utils.aoa_to_sheet([['测试过期响应']]), '备注');
  const oldFile = { name: '过时采购表.xlsx', buffer: xlsx.write(staleBook, { type: 'buffer', bookType: 'xlsx' }), mimeType };
  const start = new URL('/api/v1/imports', origin).href;
  const oldResponse = Promise.withResolvers<string>();
  const release = Promise.withResolvers<void>();
  const routed = Promise.withResolvers<void>();
  let requests = 0;
  await page.route(start, async (route) => {
    if (route.request().method() !== 'POST' || ++requests !== 1) return route.continue();
    try {
      const response = await route.fetch();
      assert.ok(response.ok());
      oldResponse.resolve((await response.json()).id);
      await release.promise;
      await route.fulfill({ response }).catch(() => {});
    } catch (error) {
      oldResponse.reject(error);
    } finally {
      routed.resolve();
    }
  });
  try {
    const input = page.locator('input[type="file"]');
    await input.setInputFiles(oldFile);
    const oldId = await oldResponse.promise;
    await input.setInputFiles(fileURLToPath(workbook));
    await page.waitForURL((url) => /^\/imports\/[^/]+$/u.test(url.pathname) && !url.pathname.endsWith(oldId));
    const active = page.url();
    release.resolve();
    await routed.promise;
    await page.getByText(workbookName, { exact: true }).waitFor();
    assert.equal(page.url(), active);
    assert.equal(requests, 2);
  } finally {
    release.resolve();
    await page.unroute(start);
  }
}

async function checkProcurementImport(page: Page): Promise<string> {
  await page.waitForURL(/\/imports\/[^/]+$/);
  const importPath = new URL(page.url()).pathname;
  await page.getByText('采购事项关联预览', { exact: true }).waitFor();
  const finished = page.getByRole('table', { name: '总表成品明细' });
  await finished.getByText('采购订单总表 第 2 行', { exact: true }).waitFor();
  const component = page.getByRole('table', { name: '采购子件明细' }).getByRole('row').filter({ hasText: componentCode });
  await component.getByText(componentPo, { exact: true }).waitFor();
  assert.equal(await component.getByText('共用子件', { exact: true }).count(), 2);
  const rowSource = component.getByRole('button', { name: /^查看来源/u });
  const sourceDrawer = page.getByRole('dialog', { name: '核对导入记录来源', exact: true });
  const implicitOaReturn = await checkProcurementGroupReturn(page, { importPath, previousOa: null });
  await checkDefaultProcurementSource({ page, rowSource, sourceDrawer, importPath });
  const explicitOaReturn = await checkProcurementGroupReturn(page, { importPath, previousOa: 'XPKA(CN)9901' });
  await page.screenshot({ path: join(out, 'procurement-preview.png'), animations: 'disabled' });

  await page.getByRole('button', { name: '确认导入', exact: true }).click();
  await page.getByText(/已提交 · 共 \d+ 行/).waitFor();
  result.checks.importOrderScope = await checkImportOrderScope(page, importPath);
  const procurement = await page.request.get(new URL(`/api/v1${importPath}/procurement`, origin).href);
  assert.ok(procurement.ok());
  const { oa } = await procurement.json();
  assert.equal(typeof oa, 'string');
  const sourceFilters = new URLSearchParams({ template: 'po-master-v1', status: 'committed', previewOa: oa === '' ? '~' : oa });
  await page.goto(new URL(`${importPath}?${sourceFilters}`, origin).href);
  await page.getByText('采购事项关联', { exact: true }).waitFor();
  await checkLocalImportSources({ page, importPath, drawer: sourceDrawer });
  const requestedLines: string[] = [];
  const recordLines = (request: { url: () => string }) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/v1/lines')) requestedLines.push(url.pathname + url.search);
  };
  page.on('request', recordLines);
  await rowSource.press('Enter');
  const order = sourceDrawer.getByRole('link', { name: '查看关联订单', exact: true });
  await order.waitFor();
  const sourceUrl = page.url();
  assert.equal(new URL(sourceUrl).pathname, importPath);
  assert.equal(new URL(sourceUrl).searchParams.get('previewOa'), sourceFilters.get('previewOa'));
  page.off('request', recordLines);
  assert.equal(requestedLines.length, 1);
  const verified = new URL(requestedLines[0] ?? '', origin);
  assert.equal(verified.pathname, '/api/v1/lines');
  assert.ok(verified.searchParams.has('lineIds'));
  const accessibleSource = await sourceDrawer.ariaSnapshot();
  assert.match(accessibleSource, /核对导入记录来源.*\n/u);
  assert.match(accessibleSource, /第 5 行/u);
  assert.match(accessibleSource, /PO20261117009103/u);
  await writeFile(join(out, 'procurement-import-source-a11y.yml'), accessibleSource);
  await page.screenshot({ path: join(out, 'procurement-import-source-1440.png'), animations: 'disabled' });
  await order.press('Enter');
  await page.waitForURL((url) => decodeURIComponent(url.pathname) === `/lines/${verified.searchParams.get('lineIds')}`
    && url.searchParams.get('importBatchId') === importPath.slice('/imports/'.length));
  await page.goBack();
  await page.waitForURL(sourceUrl);
  await order.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await rowSource.and(page.locator(':focus')).waitFor();
  await checkImportSourceRetry({
    page, drawer: sourceDrawer, order, sourceUrl, reopen: () => rowSource.press('Enter'),
    match: (url) => url.searchParams.get('lineIds') === verified.searchParams.get('lineIds'),
  });
  await page.keyboard.press('Escape');
  await rowSource.and(page.locator(':focus')).waitFor();
  await page.setViewportSize({ width: 320, height: 667 });
  await rowSource.click();
  await order.waitFor();
  const box = await sourceDrawer.boundingBox();
  assert.ok(box);
  assert.equal(Math.round(box.width), 320);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.screenshot({ path: join(out, 'procurement-import-source-320.png'), animations: 'disabled' });
  await order.click();
  const source = page.getByRole('region', { name: '采购事项来源' });
  await source.getByRole('heading', { name: '关联成品', exact: true }).waitFor();
  const related = source.locator('a[href^="/lines/"]');
  await related.nth(2).waitFor();
  assert.equal(await related.count(), 3);
  await source.getByRole('button', { name: '来源版本（1）', exact: true }).click();
  const sourceLink = source.getByRole('link', { name: /第 5 行$/ });
  assert.equal(await sourceLink.getAttribute('href'), importPath);
  await source.getByText(workbookName, { exact: false }).waitFor();
  const componentPath = new URL(page.url()).pathname;
  await page.getByRole('link', { name: '返回导入批次', exact: true }).click();
  await page.waitForURL(sourceUrl);
  await order.and(page.locator(':focus')).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await order.press('Enter');
  const memo = '合成验收跟进记录';
  const note = page.getByRole('region', { name: '订单行备注', exact: true });
  await note.getByRole('textbox', { name: '订单行备注', exact: true }).fill(memo);
  await note.getByRole('button', { name: '保存备注', exact: true }).click();
  await note.getByText(memo, { exact: true }).waitFor();
  await page.reload();
  await note.getByText(memo, { exact: true }).waitFor();
  await page.screenshot({ path: join(out, 'procurement-component.png'), animations: 'disabled' });

  await page.goto(new URL('/imports?template=po-master-v1&status=committed', origin).href);
  await page.getByRole('link', { name: workbookName, exact: true }).click();
  await page.waitForURL(`**${importPath}?template=po-master-v1&status=committed`);
  result.checks.procurementImport = { workbookName, importPath, componentPath, componentCode, componentPo, linkedFinished: 3, followUp: memo,
    sourceUrl, previewStaysLocal: true, drawerEscapeFocus: true, browserBackFocus: true, explicitBackFocus: true,
    widths: [1440, 320], sourceRequests: requestedLines, sourceRetry: true, unmatchedStaysLocal: true, completedSourceKeepsAssociation: true,
    candidateDeepLinkFocus: true, oaReturns: { implicit: implicitOaReturn, explicit: explicitOaReturn } };
  return importPath;
}

async function checkProcurementReplayReceipt(page: Page, originalPath: string) {
  const filters = 'template=po-master-v1&status=committed';
  await page.goto(new URL(`/imports?${filters}`, origin).href);
  await page.locator('input[type="file"]').setInputFiles({
    name: '采购总表-原样重传.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await readFile(workbook),
  });
  await page.waitForURL((url) => /^\/imports\/[^/]+$/.test(url.pathname) && url.pathname !== originalPath);
  const replayPath = new URL(page.url()).pathname;
  await page.getByRole('button', { name: '确认导入', exact: true }).click();
  const replayStatus = page.getByRole('status').filter({ hasText: '已复用原批次的发布结果' });
  await replayStatus.waitFor();
  await page.reload();
  await replayStatus.waitFor();
  const link = page.getByRole('link', { name: '查看原导入批次', exact: true });
  await link.press('Enter');
  await page.waitForURL((url) => url.pathname === originalPath && url.searchParams.get('template') === 'po-master-v1'
    && url.searchParams.get('status') === 'committed');
  await page.getByText(/已提交 · 共 \d+ 行/).waitFor();
  return { originalPath, replayPath, persistedStatus: true, originalReachedByKeyboard: true, historyFiltersPreserved: true };
}

async function checkDefaultProcurementSource({ page, rowSource, sourceDrawer, importPath }: {
  readonly page: Page; readonly rowSource: Locator; readonly sourceDrawer: Locator; readonly importPath: string;
}) {
  const before = new URL(page.url());
  assert.equal(before.searchParams.has('previewOa'), false);
  const previewReads: string[] = [];
  const record = (request: { url: () => string; method: () => string }) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === `/api/v1${importPath}/procurement`) previewReads.push(url.search);
  };
  page.on('request', record);
  try {
    await rowSource.press('Enter');
    await sourceDrawer.getByText(workbookName, { exact: true }).waitFor();
    const address = new URL(page.url());
    assert.equal(address.pathname, importPath);
    assert.equal(address.searchParams.get('previewOa'), 'XPKA(CN)9901');
    assert.equal(await sourceDrawer.getByRole('link').count(), 0);
    await page.keyboard.press('Escape');
    await rowSource.and(page.locator(':focus')).waitFor();
    assert.deepEqual(previewReads, []);
  } finally {
    page.off('request', record);
  }
}

async function checkProcurementGroupReturn(page: Page, { importPath, previousOa }: { readonly importPath: string; readonly previousOa: string | null }) {
  assert.equal(new URL(page.url()).searchParams.get('previewOa'), previousOa);
  const finished = page.getByRole('table', { name: '总表成品明细' });
  const reads: (string | null)[] = [];
  const path = `/api/v1${importPath}/procurement`;
  const record = (request: { url: () => string; method: () => string }) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === path) reads.push(url.searchParams.get('oa'));
  };
  const readGroup = (oa: string | null) => page.waitForResponse((response) => {
    const address = new URL(response.url());
    return response.request().method() === 'GET' && address.pathname === path && address.searchParams.get('oa') === oa;
  });
  page.on('request', record);
  try {
    await page.getByRole('combobox', { name: 'OA 需求编号' }).click();
    const [switched] = await Promise.all([
      readGroup('XPKA(CN)9902'),
      page.getByText(/^XPKA\(CN\)9902（\d+ 条）$/u).click(),
    ]);
    assert.ok(switched.ok());
    await finished.getByText('采购订单总表 第 6 行', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('previewOa'), 'XPKA(CN)9902');
    const [returned] = await Promise.all([readGroup(previousOa), page.goBack()]);
    assert.ok(returned.ok());
    await finished.getByText('采购订单总表 第 2 行', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('previewOa'), previousOa);
    assert.deepEqual(reads, ['XPKA(CN)9902', previousOa]);
    return { reads, returnedQuery: new URL(returned.url()).search, previewOa: previousOa };
  } finally {
    page.off('request', record);
  }
}

async function checkImportSourceRetry({ page, drawer, order, sourceUrl, match, reopen }: {
  readonly page: Page; readonly drawer: Locator; readonly order: Locator; readonly sourceUrl: string;
  readonly match: (url: URL) => boolean; readonly reopen: () => Promise<unknown>;
}) {
  const matchesRead = (url: URL) => url.pathname === '/api/v1/lines' && url.searchParams.get('pageSize') === '1' && match(url);
  const waitRead = () => page.waitForResponse((response) => matchesRead(new URL(response.url())));
  expectedFailures.push({ role: 'buyer', path: '/api/v1/lines', status: 503 });
  await page.route(matchesRead, (route) => route.fulfill({
    status: 503, json: { error: { code: 'INTERNAL', message: '验收模拟来源读取失败', details: {} } },
  }), { times: 1 });
  const [failed] = await Promise.all([waitRead(), reopen()]);
  assert.equal(failed.status(), 503);
  await drawer.getByText('关联记录没有读出来。', { exact: true }).waitFor();
  assert.equal(await order.count(), 0);
  assert.equal(page.url(), sourceUrl);
  const retry = drawer.getByRole('button', { name: '重试', exact: true });
  await retry.click({ trial: true });
  const retryRegion = drawer.getByRole('region', { name: '关联记录', exact: true }).and(page.locator(':focus'));
  let continueRead = () => {};
  const loadingObserved = new Promise<void>((resolve) => { continueRead = resolve; });
  await page.route(matchesRead, async (route) => {
    await loadingObserved;
    await route.continue();
  }, { times: 1 });
  const [recovered] = await Promise.all([waitRead(), (async () => {
    try {
      await retry.press('Enter');
      await drawer.getByRole('status', { name: '正在核对关联记录', exact: true }).waitFor();
      await retryRegion.waitFor();
    } finally {
      continueRead();
    }
  })()]);
  assert.ok(recovered.ok());
  await order.waitFor();
  await page.evaluate(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))));
  await retryRegion.waitFor();
  await page.keyboard.press('Tab');
  await order.and(page.locator(':focus')).waitFor();
  assert.equal(page.url(), sourceUrl);
}

async function checkLocalImportSources({ page, importPath, drawer }: {
  readonly page: Page;
  readonly importPath: string;
  readonly drawer: Locator;
}) {
  await page.getByRole('button', { name: /^待核对的子件/u }).click();
  const candidate = page.getByRole('button', { name: /查看来源.*99010007/u });
  await candidate.press('Enter');
  await drawer.getByText('缺少已确认的成品关联', { exact: false }).waitFor();
  assert.equal(new URL(page.url()).pathname, importPath);
  assert.equal(await drawer.locator('a[href^="/lines"]').count(), 0);
  const stale = new URL(page.url());
  stale.searchParams.delete('candidates');
  stale.searchParams.set('candidatePage', '2');
  await page.goto(stale.href);
  await page.waitForURL((url) => url.searchParams.has('candidates') && !url.searchParams.has('candidatePage'));
  await drawer.getByText('缺少已确认的成品关联', { exact: false }).waitFor();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await candidate.and(page.locator(':focus')).waitFor();
  const recovered = page.url();
  stale.searchParams.set('previewOa', '合成失效 OA');
  await page.goto(stale.href);
  await page.getByText('找不到链接中的来源记录。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '清除来源定位', exact: true }).click();
  await page.waitForURL((url) => !url.searchParams.has('source') && !url.searchParams.has('drawer'));
  await page.goto(recovered);
  await checkCompletedImportSource(page, drawer);
}

async function checkCompletedImportSource(page: Page, drawer: Locator) {
  const trigger = page.getByRole('button', { name: /查看来源.*99010009/u });
  await trigger.press('Enter');
  await drawer.getByText('已完结表', { exact: true }).waitFor();
  const order = drawer.getByRole('link', { name: '查看关联订单', exact: true });
  await order.waitFor();
  const source = page.url();
  const { pathname, searchParams } = new URL(await order.getAttribute('href') ?? '', origin);
  assert.match(decodeURIComponent(pathname), /^\/lines\/procurement-component:.*:99010009$/u);
  assert.equal(searchParams.get('importBatchId'), new URL(source).pathname.slice('/imports/'.length));
  await order.press('Enter');
  await page.waitForURL((url) => url.pathname === pathname);
  await page.getByRole('link', { name: '返回导入批次', exact: true }).press('Enter');
  await page.waitForURL(source);
  await order.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await trigger.and(page.locator(':focus')).waitFor();
}

async function checkImportOrderScope(page: Page, importPath: string) {
  const main = page.getByRole('main');
  await main.getByText(/\d+ 个供应商别名/u).waitFor();
  assert.equal(await main.getByRole('link', { name: '查看本批可追溯的待审别名', exact: true }).count(), 0);
  assert.equal(await main.getByRole('link', { name: '按总表首批生成待确认批次', exact: true }).count(), 0);
  const trigger = main.getByRole('button', { name: '核对本次导入来源', exact: true });
  await trigger.click();
  const drawer = page.getByRole('dialog', { name: '核对本次导入来源', exact: true });
  const orderLink = drawer.getByRole('link', { name: '查看本次实际关联的订单', exact: true });
  await orderLink.waitFor();
  assert.equal(new URL(page.url()).pathname, importPath);
  const sourceUrl = page.url();

  const importBatchId = decodeURIComponent(importPath.slice('/imports/'.length));
  const matchesScope = (url: URL) => url.searchParams.get('importBatchId') === importBatchId;
  const batchCountBefore = readDeliveryBatchCount();
  const [list] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/lines'),
    orderLink.click(),
  ]);
  await page.waitForURL((url) => url.pathname === '/lines' && url.searchParams.get('lane') === 'all' && matchesScope(url));
  const summary = await openOrderSummary(page);
  for (const response of [list, summary]) {
    assert.ok(response.ok() && matchesScope(new URL(response.url())));
    assert.equal(response.request().method(), 'GET');
  }
  const { total } = await summary.json();
  assert.equal(total, 8);
  await page.getByRole('link', { name: 'PO20261117009001', exact: true }).waitFor();
  await page.getByRole('link', { name: componentPo, exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'HZ09-0501', exact: true }).count(), 0);
  const batchCountAfter = readDeliveryBatchCount();
  assert.equal(batchCountAfter, batchCountBefore);

  const exportLink = page.getByRole('link', { name: '导出 Excel', exact: true });
  const exportUrl = new URL(await exportLink.getAttribute('href') ?? '', origin);
  assert.ok(matchesScope(exportUrl));
  const [download] = await Promise.all([page.waitForEvent('download'), exportLink.click()]);
  const path = join(out, 'procurement-import-lines.xlsx');
  await download.saveAs(path);
  const book = xlsx.read(await readFile(path));
  const rows = xlsx.utils.sheet_to_json<string[]>(book.Sheets['订单行'], { header: 1 }).slice(1);
  assert.equal(rows.length, total);
  assert.ok(rows.some((row) => row[0] === componentPo));
  assert.ok(rows.every((row) => row[0] !== 'HZ09-0501'));
  await page.getByRole('link', { name: '返回导入批次', exact: true }).click();
  await page.waitForURL(sourceUrl);
  await orderLink.and(page.locator(':focus')).waitFor();
  await orderLink.click();
  await page.waitForURL((url) => url.pathname === '/lines' && matchesScope(url));
  await page.getByRole('link', { name: '返回导入批次', exact: true }).waitFor();
  await checkImportSourceRetry({
    page, drawer, order: orderLink, sourceUrl, reopen: async () => {
      await page.goBack();
      await page.waitForURL(sourceUrl);
    },
    match: matchesScope,
  });
  await orderLink.press('Enter');
  await page.waitForURL((url) => url.pathname === '/lines' && matchesScope(url));
  await checkImportedNoBatchView(page, matchesScope);
  const scopedNavigation = await checkScopedImportNavigation({ page, importPath, importBatchId });
  return { importBatchId, total, batchCountBefore, batchCountAfter, exported: rows.length, noBatchViewKeepsScope: true, sourceRetryAfterBack: true, scopedNavigation };
}

async function checkScopedImportNavigation({ page, importPath, importBatchId }: {
  readonly page: Page; readonly importPath: string; readonly importBatchId: string;
}) {
  const savedView = await saveOtherBatchView(page);
  const historyUrl = new URL('/imports?template=po-master-v1&status=committed', origin).href;
  await page.goto(historyUrl);
  const historyLink = page.getByRole('link', { name: workbookName, exact: true }).and(page.locator(`a[href^="${importPath}?"]`));
  await historyLink.press('Enter');
  const sourceTrigger = page.getByRole('button', { name: '核对本次导入来源', exact: true });
  const source = page.getByRole('dialog', { name: '核对本次导入来源', exact: true });
  const sourceLink = source.getByRole('link', { name: '查看本次实际关联的订单', exact: true });
  await sourceTrigger.press('Enter');
  await sourceLink.waitFor();
  await page.keyboard.press('Escape');
  await sourceTrigger.and(page.locator(':focus')).waitFor();
  await page.goBack();
  await page.waitForURL(historyUrl);
  await historyLink.and(page.locator(':focus')).waitFor();
  await historyLink.press('Enter');
  await sourceTrigger.press('Enter');
  await sourceLink.waitFor();
  await page.getByLabel('OA 需求编号', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await page.getByText('找不到链接中的来源记录。', { exact: true }).count(), 0);
  const sourceUrl = page.url();
  await sourceLink.press('Enter');
  await page.waitForURL((url) => url.pathname === '/lines' && url.searchParams.get('importBatchId') === importBatchId);
  const scoped = new URL(page.url());
  const row = page.getByRole('link', { name: componentPo, exact: true }).and(page.locator('a[href]'));
  await checkCopiedImportLine({ page, row, sourceUrl });
  await row.press('Enter');
  await page.getByRole('link', { name: '返回跟进中心', exact: true }).press('Enter');
  await page.waitForURL(scoped.href);
  await row.and(page.locator(':focus')).waitFor();
  await checkArrivalDrawerKeepsScope(page, scoped.href);

  const search = page.getByLabel('搜索单号、品名或编码', { exact: true });
  await search.fill(componentPo);
  await search.press('Enter');
  await page.waitForURL((url) => url.searchParams.get('q') === componentPo);
  await row.waitFor();
  assert.equal(await search.evaluate((input) => input === document.activeElement), true, '筛选完成后焦点应留在搜索框');
  const [list] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/lines' && url.searchParams.get('stages') === 'no_batch';
    }),
    page.getByRole('radiogroup', { name: '常用视图' }).getByText(savedView, { exact: true }).click(),
  ]);
  await page.waitForURL((url) => url.searchParams.get('view') === savedView);
  assert.ok(list.ok());
  assert.equal(new URL(list.url()).searchParams.get('importBatchId'), importBatchId);
  const exportHref = await page.getByRole('link', { name: '导出 Excel', exact: true }).getAttribute('href');
  assert.equal(new URL(exportHref ?? '', origin).searchParams.get('importBatchId'), importBatchId);
  await page.getByRole('link', { name: '返回导入批次', exact: true }).press('Enter');
  await page.waitForURL(sourceUrl);
  await sourceLink.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await sourceTrigger.and(page.locator(':focus')).waitFor();
  await page.getByRole('link', { name: '返回数据接入', exact: true }).press('Enter');
  await page.waitForURL(historyUrl);
  await historyLink.and(page.locator(':focus')).waitFor();
  await checkImportScopeRouteForms({ page, importPath, importBatchId, savedView });
  return { savedViewKeepsScope: true, filterKeepsFocus: true, sourceAndHistoryFocus: true,
    receiptDrawerKeepsOrigin: true, copiedDetailReturnsToBatch: true, trailingSlashKeepsScope: true, escapeThenBrowserBack: true };
}

async function checkArrivalDrawerKeepsScope(page: Page, scoped: string) {
  await page.getByRole('button', { name: '到仓待归单', exact: true }).press('Enter');
  const drawer = page.getByRole('dialog', { name: '到仓待归单', exact: true });
  await drawer.getByRole('button', { name: '登记到仓', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await page.waitForURL(scoped);
}

async function checkCopiedImportLine({ page, row, sourceUrl }: { readonly page: Page; readonly row: Locator; readonly sourceUrl: string }) {
  const href = await row.getAttribute('href');
  assert.ok(href);
  const detached = await page.context().newPage();
  try {
    await detached.goto(new URL(href, origin).href);
    await detached.getByRole('heading', { name: componentPo, exact: true }).waitFor();
    await detached.getByRole('link', { name: '返回导入批次', exact: true }).press('Enter');
    await detached.waitForURL(sourceUrl);
    await detached.getByRole('dialog', { name: '核对本次导入来源' })
      .getByRole('link', { name: '查看本次实际关联的订单', exact: true }).and(detached.locator(':focus')).waitFor();
    const conflicting = new URL(href, origin);
    conflicting.searchParams.set('backToImport', '/imports/another-synthetic-batch?drawer=import-source&source=batch');
    await detached.goto(conflicting.href);
    await detached.getByRole('heading', { name: componentPo, exact: true }).waitFor();
    const fallback = detached.getByRole('link', { name: '返回本批订单', exact: true });
    await fallback.waitFor();
    assert.equal(await detached.getByRole('link', { name: '返回导入批次', exact: true }).count(), 0);
    await fallback.press('Enter');
    await detached.waitForURL((url) => url.pathname === '/lines'
      && url.searchParams.get('importBatchId') === conflicting.searchParams.get('importBatchId'));
    await checkRejectedProcurementSources({ detached, copied: new URL(href, origin), sourceUrl });
  } finally {
    await detached.close();
  }
}

async function checkRejectedProcurementSources({ detached, copied, sourceUrl }: {
  readonly detached: Page; readonly copied: URL; readonly sourceUrl: string;
}) {
  const canonical = new URL(sourceUrl);
  const summaryPath = '/api/v1' + canonical.pathname;
  const show = detached.getByRole('link', { name: '返回导入批次', exact: true });
  const missingSource = new URL(canonical);
  missingSource.searchParams.set('source', JSON.stringify(['component', '合成的不存在的来源页', 999]));
  copied.searchParams.set('backToImport', missingSource.pathname + missingSource.search);
  const [preview] = await Promise.all([
    detached.waitForResponse((response) => new URL(response.url()).pathname === summaryPath + '/procurement'),
    detached.goto(copied.href),
  ]);
  assert.ok(preview.ok(), '真实采购预览须完成复查');
  await detached.getByRole('region', { name: '订单详情' }).and(detached.locator('[aria-busy="false"]')).waitFor();
  await detached.getByRole('link', { name: '返回本批订单', exact: true }).waitFor();
  assert.equal(await show.count(), 0);

  canonical.searchParams.set('source', 'batch');
  canonical.searchParams.set('store', 'dafuyan');
  const wrongStore = new URL('/lines', copied);
  wrongStore.searchParams.set('importBatchId', copied.searchParams.get('importBatchId') ?? '');
  wrongStore.searchParams.set('store', 'dafuyan');
  wrongStore.searchParams.set('backToImport', canonical.pathname + canonical.search);
  const [summary] = await Promise.all([
    detached.waitForResponse((response) => new URL(response.url()).pathname === summaryPath),
    detached.goto(wrongStore.href),
  ]);
  assert.ok(summary.ok());
  assert.equal((await summary.json()).template, 'po-master-v1');
  await detached.getByRole('region', { name: '订单查询结果', exact: true }).waitFor();
  assert.equal(await show.count(), 0);
}

async function checkImportScopeRouteForms({ page, importPath, importBatchId, savedView }: {
  readonly page: Page; readonly importPath: string; readonly importBatchId: string; readonly savedView: string;
}) {
  for (const path of [importPath.replace(/^\/imports/u, '/Imports'), `${importPath}//`, importPath.replace(/^\/imports/u, '/%69mports')]) {
    const address = new URL(`${path}?template=po-master-v1&status=committed`, origin);
    await page.goto(address.href);
    await page.getByRole('button', { name: '核对本次导入来源', exact: true }).press('Enter');
    const source = page.getByRole('dialog', { name: '核对本次导入来源', exact: true });
    const sourceLink = source.getByRole('link', { name: '查看本次实际关联的订单', exact: true });
    await sourceLink.waitFor();
    const sourceUrl = new URL(page.url());
    assert.equal(sourceUrl.pathname, address.pathname);
    for (const [key, value] of address.searchParams) assert.equal(sourceUrl.searchParams.get(key), value);
    await sourceLink.press('Enter');
    await page.waitForURL((url) => url.pathname === '/lines' && url.searchParams.get('importBatchId') === importBatchId);
    const [list] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === '/api/v1/lines' && url.searchParams.get('stages') === 'no_batch';
      }),
      page.getByRole('radiogroup', { name: '常用视图' }).getByText(savedView, { exact: true }).click(),
    ]);
    assert.equal(new URL(list.url()).searchParams.get('importBatchId'), importBatchId);
    assert.ok(list.ok());
    await page.waitForURL((url) => url.searchParams.get('view') === savedView);
    await assertImportOrdersAndExport(page);
    const back = page.getByRole('link', { name: '返回导入批次', exact: true });
    const destination = new URL(await back.getAttribute('href') ?? '', origin);
    assert.equal(destination.pathname.replace(/\/+$/u, ''), sourceUrl.pathname.replace(/\/+$/u, ''));
    assert.deepEqual(destination.searchParams, sourceUrl.searchParams);
    await back.press('Enter');
    await page.waitForURL(destination.href);
    await sourceLink.and(page.locator(':focus')).waitFor();
    await page.keyboard.press('Escape');
    await source.waitFor({ state: 'hidden' });
  }
}

async function assertImportOrdersAndExport(page: Page) {
  const orders = page.getByRole('region', { name: '订单查询结果' });
  await orders.getByRole('link', { name: importOrderPos[0], exact: true }).and(page.locator('a[href]')).waitFor();
  assert.deepEqual((await orders.locator('th[scope="row"] a').allTextContents()).sort(), importOrderPos);
  const exportLink = page.getByRole('link', { name: '导出 Excel', exact: true });
  const href = new URL(await exportLink.getAttribute('href') ?? '', origin);
  const exported = await page.request.get(href.href);
  assert.ok(exported.ok());
  const book = xlsx.read(await exported.body());
  const rows = xlsx.utils.sheet_to_json<string[]>(book.Sheets['订单行'], { header: 1 }).slice(1);
  assert.deepEqual(rows.map((row) => row[0]).sort(), importOrderPos);
}

async function checkSharedImportScope(page: Page, importPath: string) {
  assert.equal((await page.request.get(new URL('/api/v1' + importPath, origin).href)).status(), 403);
  const source = `${importPath}?template=po-master-v1&status=committed&drawer=import-source&source=batch`;
  const query = new URLSearchParams({ lane: 'all', importBatchId: importPath.slice('/imports/'.length), backToImport: source });
  const scoped = new URL(`/lines?${query}`, origin);
  for (const lens of ['', 'delivery']) {
    if (lens !== '') scoped.searchParams.set('lens', lens);
    await page.goto(scoped.href);
    await assertImportOrdersAndExport(page);
    assert.equal(await page.getByRole('radiogroup', { name: '订单查法' }).count(), 0);
    assert.equal(await page.getByRole('link', { name: '返回导入批次', exact: true }).count(), 0);
  }
  const order = page.getByRole('link', { name: importOrderPos[0], exact: true });
  const href = await order.getAttribute('href');
  assert.ok(href);
  await page.goto(new URL(href, origin).href);
  await page.getByRole('heading', { name: importOrderPos[0], exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: '返回导入批次', exact: true }).count(), 0);
  await page.getByRole('link', { name: '返回本批订单', exact: true }).press('Enter');
  await assertImportOrdersAndExport(page);
  return { importStatus: 403, scopedOrderCount: importOrderPos.length, deliverySwitchHidden: true, copiedDetailCanReturnToOrders: true };
}

async function checkImportedArrivalEvidence(page: Page, importPath: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const history = new URL('/imports?template=po-master-v1&status=committed', origin).href;
  await page.goto(history);
  const historyLink = page.getByRole('link', { name: workbookName, exact: true }).and(page.locator(`a[href^="${importPath}?"]`));
  await historyLink.press('Enter');
  const trigger = page.getByRole('button', { name: '核对本次导入来源', exact: true });
  await trigger.press('Enter');
  const source = page.getByRole('link', { name: '查看本次实际关联的订单', exact: true });
  await source.press('Enter');
  await page.waitForURL((url) => url.pathname === '/lines' && url.searchParams.has('importBatchId'));
  const scoped = page.url();
  const order = page.getByRole('link', { name: 'PO20261117009004', exact: true }).and(page.locator('a[href]'));
  await order.press('Enter');
  await page.getByRole('heading', { name: 'PO20261117009004', exact: true }).waitFor();
  const arrivalId = await seedImportedArrival(page);
  const detail = page.url();
  await page.reload();
  await page.getByRole('link', { name: '查看到仓凭据', exact: true }).press('Enter');
  const drawer = page.getByRole('dialog', { name: '到仓待归单', exact: true });
  await drawer.getByText(/SW-IMPORT-GUARD/u).first().waitFor();
  const opened = new URL(scoped);
  opened.searchParams.set('arrival', arrivalId);
  assert.equal(page.url(), opened.href);
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await page.waitForURL(scoped);
  await assertImportOrdersAndExport(page);
  await page.getByRole('link', { name: '返回导入批次', exact: true }).press('Enter');
  await source.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await trigger.and(page.locator(':focus')).waitFor();
  await page.getByRole('link', { name: '返回数据接入', exact: true }).press('Enter');
  await page.waitForURL(history);
  await historyLink.and(page.locator(':focus')).waitFor();
  const copied = await page.context().newPage();
  try {
    await copied.goto(detail);
    await copied.getByRole('link', { name: '查看到仓凭据', exact: true }).press('Enter');
    await copied.waitForURL(opened.href);
    const copiedDrawer = copied.getByRole('dialog', { name: '到仓待归单', exact: true });
    await copiedDrawer.getByText(/SW-IMPORT-GUARD/u).first().waitFor();
    await copied.keyboard.press('Escape');
    await copiedDrawer.waitFor({ state: 'hidden' });
    await copied.waitForURL(scoped);
    await assertImportOrdersAndExport(copied);
  } finally {
    await copied.close();
  }
  return { drawerAndExportScoped: true, historyFocus: true, copiedDetailKeepsScope: true };
}

async function seedImportedArrival(page: Page): Promise<string> {
  const create = async (path: string, data: Record<string, unknown>) => {
    const response = await page.request.post(new URL(path, origin).href, { data });
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  const line = new URL(page.url()).pathname;
  const day = '2026-11-20';
  const { id: batchId } = await create(`/api/v1${line}/batches`, { plannedQty: 20, receiverPartyId: warehouse, dateBuyerConfirmed: day });
  const unit = '件';
  const patch = await page.request.patch(new URL(`/api/v1/batches/${batchId}`, origin).href, { data: { plannedUnit: unit, reason: '合成复审批次单位' } });
  assert.ok(patch.ok(), await patch.text());
  const base = '/api/v1/receipts/arrivals';
  const number = 'SW-IMPORT-GUARD';
  const { id: arrivalId } = await create(base, {
    source: { kind: 'ledger', source: '合成导入台账', number, row: '001' },
    warehouseId: warehouse, receivedOn: day, itemCode: '9900000000004', qty: 2, unit,
  });
  await create(`${base}/${arrivalId}/revise`, {
    kind: 'allocate', expectedRevision: 0, reason: null,
    count: { document: { kind: 'document', source: '合成仓库点收', number, row: '001' }, qty: 2, unit, conversionEvidence: null },
    allocations: [{ batchId, poNumber: 'PO20261117009004', poLine: '明细001', evidence: '合成复审到仓凭据', qty: 2, category: 'finished' }],
  });
  return arrivalId;
}

async function saveOtherBatchView(page: Page): Promise<string> {
  const otherBatchId = '0199f0a0-0000-7000-8000-000000000019';
  const viewName = '另一导入批次的未建要货';
  await page.goto(new URL(`/lines?lane=all&stage=no_batch&importBatchId=${otherBatchId}`, origin).href);
  await page.getByRole('button', { name: '保存当前视图', exact: true }).click();
  const save = page.getByRole('dialog', { name: '保存当前视图', exact: true });
  await save.getByRole('textbox', { name: '视图名称', exact: true }).fill(viewName);
  await save.getByRole('button', { name: '保存', exact: true }).click();
  await save.waitFor({ state: 'hidden' });
  await page.waitForURL((url) => url.searchParams.get('view') === viewName && url.searchParams.get('importBatchId') === otherBatchId);
  return viewName;
}

async function openOrderSummary(page: Page) {
  const [response] = await Promise.all([
    page.waitForResponse((item) => new URL(item.url()).pathname === '/api/v1/lines/summary'),
    page.getByRole('button', { name: '查看分布', exact: true, expanded: false }).click(),
  ]);
  await page.getByRole('group', { name: '跟进中心筛选结果指标', exact: true }).waitFor();
  return response;
}

async function checkImportedNoBatchView(page: Page, matchesScope: (url: URL) => boolean) {
  const noBatch = page.getByRole('radiogroup', { name: '常用视图' }).getByText('未建要货', { exact: true });
  const [list] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/api/v1/lines'
        && matchesScope(url) && url.searchParams.get('stages') === 'no_batch';
    }),
    noBatch.click(),
  ]);
  await page.waitForURL((url) => url.searchParams.get('view') === 'no-batch' && matchesScope(url));
  const summary = await openOrderSummary(page);
  for (const response of [list, summary]) assert.ok(response.ok() && matchesScope(new URL(response.url())));
  const exportLink = page.getByRole('link', { name: '导出 Excel', exact: true });
  assert.ok(matchesScope(new URL(await exportLink.getAttribute('href') ?? '', origin)));
  await page.getByRole('button', { name: '退出视图', exact: true }).click();
  await page.waitForURL((url) => !url.searchParams.has('view') && matchesScope(url));
  await page.getByRole('button', { name: '退出本次导入范围', exact: true }).click();
  await page.waitForURL((url) => !url.searchParams.has('importBatchId'));
}

async function checkImportReviewLink(page: Page, importPath: string): Promise<void> {
  await page.goto(new URL(importPath, origin).href);
  const link = page.getByRole('main').getByRole('link', { name: '查看本批可追溯的待审别名', exact: true });
  const [queue] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/master/aliases'),
    link.click(),
  ]);
  assert.ok(queue.ok());
  const batchId = new URL(importPath, origin).pathname.split('/').at(-1);
  assert.equal(new URL(queue.url()).searchParams.get('importBatchId'), batchId);
  await page.waitForURL((url) => url.pathname === '/master' && url.searchParams.get('importBatchId') === batchId);
  result.checks.importReviewLink = { target: '/master', aliasesStatus: queue.status(), batchId };
}

function readDeliveryBatchCount(): number {
  const { DATABASE_URL: database, PGBIN: pgBin } = process.env;
  assert.ok(database && /^postgresql:\/\/sw_accept@127\.0\.0\.1:\d+\/sw_accept_[0-9a-f]+$/u.test(database));
  const executable = process.platform === 'win32' ? 'psql.exe' : 'psql';
  const output = execFileSync(pgBin === undefined ? executable : join(pgBin, executable), [
    database, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', 'select count(*) from delivery_batches',
  ], { encoding: 'utf8' }).trim();
  assert.match(output, /^\d+$/u);
  return Number(output);
}

async function textClipping(field: Locator) {
  await field.waitFor();
  return field.evaluate((node: BrowserElement) => {
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node);
    const cell = node.closest('th, td, dd');
    if (cell === null) return '没有找到文本字段的单元格';
    const bounds = cell.getBoundingClientRect();
    // Range 字体盒可以越过 dd 的行盒而不被裁切；纵向检查真正的裁切边界。
    let top = cell.tagName === 'DD' ? 0 : bounds.top;
    let bottom = cell.tagName === 'DD' ? node.ownerDocument.documentElement.clientHeight : bounds.bottom;
    let left = Math.max(0, bounds.left);
    let right = Math.min(node.ownerDocument.documentElement.clientWidth, bounds.right);
    for (let element: BrowserElement | null = node; element !== null; element = element.parentElement) {
      const style = globalThis.getComputedStyle(element);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        const rect = element.getBoundingClientRect();
        if (style.overflowX !== 'visible') {
          left = Math.max(left, rect.left + element.clientLeft);
          right = Math.min(right, rect.left + element.clientLeft + element.clientWidth);
        }
        if (style.overflowY !== 'visible') {
          top = Math.max(top, rect.top + element.clientTop);
          bottom = Math.min(bottom, rect.top + element.clientTop + element.clientHeight);
        }
      }
      // 门户抽屉固定在视口上，不受外层页面的滚动锁裁切。
      if (style.position === 'fixed') break;
    }
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    if (rects.length === 0) return '文本没有可见边界';
    const outside = rects.find((rect) => rect.left < left - 1 || rect.right > right + 1
      || rect.top < top - 1 || rect.bottom > bottom + 1);
    return outside ? JSON.stringify({ text: node.textContent, outside: outside.toJSON(), allowed: { left, right, top, bottom } }) : null;
  });
}
