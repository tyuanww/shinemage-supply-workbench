import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import type { Locator, Page, Route } from '../node_modules/.pnpm/node_modules/playwright/index.js';
import { sidebarEntries, sidebarLink, sidebarNavigation, sidebarRoot } from './sidebar.ts';

export const REVIEW_GROUP_LABEL = '关联待处理';
export const IMPORT_LABEL = '数据接入';
const MASTER_LABEL = '别名审核';
const REVIEW_DESTINATIONS = [
  [MASTER_LABEL, '/master?tab=aliases'],
  ['一号多名', '/master?tab=multi'],
  ['负责人映射', '/master?tab=owner-map'],
  ['工厂关联', '/master?tab=factory-link'],
] as const;
const HISTORY_PATH = '/imports?template=po-master-v1&status=committed';
const EMPTY_SCHEDULE = '/progress?view=schedule&scale=month&from=2030-01-01';
const SCHEDULE_EMPTY_TEXT = '当前店铺和日期内暂无排期。可切换店铺或日期。';
const SCHEDULE_IMPORT_LINK = '查看排产作业表来源';
const WORKBOOK = 'po-master-procurement.xlsx';
const SETTINGS_LABEL = '系统设置';
const SEARCH_LABEL = '搜索单号、品名、供应商';
const BUYER_NAV_ENTRIES = 4;
const ADMIN_NAV_ENTRIES = 5;
const REVIEWER_NAV_ENTRIES = 4;

export async function checkEmptyProductArchive(page: Page, origin: URL, canReadImports: boolean): Promise<void> {
  await page.goto(new URL('/products', origin).href);
  await page.getByText('还没有产品档案。', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: '去导入', exact: true }).count(), canReadImports ? 1 : 0);
}

export async function checkImportReviewNavigation({ admin, buyer, lead, manager, reviewer, origin }: {
  readonly admin: Page;
  readonly buyer: Page;
  readonly lead: Page;
  readonly manager: Page;
  readonly reviewer: Page;
  readonly origin: URL;
}) {
  await checkAdminSettings(admin, origin);
  const legacyBatch = await checkBuyerNavigation(buyer, origin);
  await checkAdminDataSources({ admin, buyer, origin, legacyBatch });
  await checkReviewNavigation(admin, origin, ADMIN_NAV_ENTRIES);
  await checkReviewNavigation(reviewer, origin, REVIEWER_NAV_ENTRIES);
  await checkReviewPhone(reviewer, origin);
  await checkLegacyBatch(admin, legacyBatch, origin);
  await checkLegacyBatch(reviewer, legacyBatch, origin);
  await checkWithoutImportAccess(manager, origin, legacyBatch);
  await checkWithoutImportAccess(lead, origin, legacyBatch);
  const settingsDeniedRoles = ['buyer', 'reviewer', 'manager', 'lead'] as const;
  const accounts = { buyer: [buyer, '采购甲'], reviewer: [reviewer, '审核人甲'], manager: [manager, '管理层甲'], lead: [lead, '负责人甲'] } as const;
  for (const role of settingsDeniedRoles) {
    const [page, name] = accounts[role];
    await checkWithoutSettingsAccess(page, origin, name);
  }
  return {
    buyerEntries: BUYER_NAV_ENTRIES, adminEntries: ADMIN_NAV_ENTRIES, reviewerEntries: REVIEWER_NAV_ENTRIES, legacyBatch,
    historyFocus: true, keyboardFilePicker: true, adminDataSourceHistory: true,
    reviewPhoneWidth: 320, reviewPhoneKeyboardTypeSwitch: true, deniedRoles: ['manager', 'lead'],
    settings: { soleAdminLanding: '/settings', keyboardLink: true, phoneWidth: 320, deniedRoles: settingsDeniedRoles },
    account: { sidebarFooterWidths: [1440, 320], phoneTargetPx: 44, phoneSearchLabel: '搜索', identityRoleLine: true, keyboardLogout: true },
  };
}

async function checkAdminSettings(page: Page, origin: URL): Promise<void> {
  const settingsUrl = new URL('/settings', origin).href;
  const homeUrl = new URL('/home', origin).href;
  const desktop = page.locator('aside[data-collapsed]');
  const brandName = 'SHINE MAGE Supply';
  const trigger = desktop.getByRole('button', { name: '管理员', exact: true });
  const settings = desktop.getByRole('menuitem', { name: SETTINGS_LABEL, exact: true });
  const heading = page.getByRole('heading', { name: '设置', exact: true });
  assert.equal(page.url(), settingsUrl);
  await heading.waitFor();
  const sidebar = sidebarNavigation(page);
  assert.equal(await sidebar.locator('a[href="/settings"]').count(), 0);
  const desktopBrand = desktop.getByRole('link', { name: brandName, exact: true });
  assert.equal(await desktopBrand.getAttribute('href'), '/home');
  await desktopBrand.click();
  await page.waitForURL(homeUrl);
  await page.goBack();
  await heading.waitFor();

  await (await sidebarLink(sidebar, '采购履约', '待处理')).click();
  await page.waitForURL(new URL('/today', origin).href);
  await trigger.press('Enter');
  await settings.waitFor();
  assert.equal(await settings.getAttribute('href'), '/settings');
  await settings.and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await page.waitForURL(settingsUrl);
  await heading.waitFor();
  await settings.waitFor({ state: 'hidden' });
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');

  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(new URL('/today', origin).href);
  await page.getByRole('button', { name: '打开菜单', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '导航', exact: true });
  await drawer.waitFor();
  const mobileSidebar = sidebarNavigation(drawer);
  await sidebarRoot(mobileSidebar);
  const entries = sidebarEntries(mobileSidebar);
  assert.equal(await entries.count(), ADMIN_NAV_ENTRIES);
  await entries.first().getByRole('link', { name: '首页', exact: true }).waitFor();
  assert.equal(await mobileSidebar.getByRole('link', { name: '成员', exact: true }).count(), 0);
  assert.equal(await mobileSidebar.locator('a[href="/settings"]').count(), 0);
  await (await sidebarLink(mobileSidebar, '采购履约', '待处理')).click();
  await drawer.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '打开菜单', exact: true }).click();
  await drawer.getByRole('button', { name: '管理员', exact: true }).click();
  const mobileSettings = drawer.getByRole('menuitem', { name: SETTINGS_LABEL, exact: true });
  await mobileSettings.click();
  await page.waitForURL(settingsUrl);
  await heading.waitFor();
  await drawer.waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: '打开菜单', exact: true }).click();
  const drawerBrand = drawer.getByRole('link', { name: brandName, exact: true });
  assert.equal(await drawerBrand.getAttribute('href'), '/home');
  await drawerBrand.click();
  await page.waitForURL(homeUrl);
  await drawer.waitFor({ state: 'hidden' });
  await page.goBack();
  await heading.waitFor();
  const headerBrand = page.getByRole('banner').getByRole('link', { name: brandName, exact: true });
  assert.equal(await headerBrand.getAttribute('href'), '/home');
  await headerBrand.click();
  await page.waitForURL(homeUrl);
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkAccountFocusExit(page, origin);
}

async function checkAdminDataSources({ admin, buyer, origin, legacyBatch }: {
  readonly admin: Page;
  readonly buyer: Page;
  readonly origin: URL;
  readonly legacyBatch: string;
}): Promise<void> {
  const previous = new URL('/settings?section=sources&source=po-master-v1', origin);
  const migrated = new URL('/imports?view=history&dataSource=po-master-v1', origin);
  await admin.goto(previous.href);
  await admin.waitForURL(migrated.href);
  const published = admin.getByRole('link', { name: '查看发布批次', exact: true });
  await published.waitFor();
  const href = await published.getAttribute('href');
  assert.ok(href);
  const publication = new URL(href, origin);
  assert.equal(publication.pathname, new URL(legacyBatch, origin).pathname);
  await published.press('Enter');
  await admin.waitForURL(publication.href);
  await admin.getByRole('heading', { name: '提交结果', exact: true }).waitFor();
  await admin.goBack();
  await published.and(admin.locator(':focus')).waitFor();
  assert.equal(admin.url(), migrated.href);

  await admin.goto(new URL('/settings', origin).href);
  await admin.getByRole('tab', { name: '用户', exact: true }).waitFor();
  assert.equal(await admin.getByRole('tab', { name: '数据源', exact: true }).count(), 0);
  assert.equal((await buyer.request.get(new URL('/api/v1/settings/data-sources', origin).href)).status(), 403);
  await buyer.goto(migrated.href);
  await buyer.getByRole('heading', { name: '导入批次历史', exact: true }).waitFor();
  assert.equal(await buyer.getByRole('link', { name: '查看发布批次', exact: true }).count(), 0);
}

async function checkAccountFocusExit(page: Page, origin: URL) {
  const header = page.getByRole('banner');
  const search = header.getByRole('button', { name: SEARCH_LABEL, exact: true });
  const navigation = header.getByRole('button', { name: '打开菜单', exact: true });
  const drawer = page.getByRole('dialog', { name: '导航', exact: true });
  const focused = page.locator(':focus');
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(new URL('/dashboard', origin).href);
    await page.getByRole('heading', { name: '协调总览', exact: true }).waitFor();
    assert.equal(await header.getByRole('button', { name: '管理员', exact: true }).count(), 0);
    const searchBox = await search.boundingBox();
    assert.ok(searchBox, '顶栏应显示搜索');
    const isPhone = width === 320;
    if (isPhone) {
      const navBox = await navigation.boundingBox();
      assert.ok(navBox, '手机顶栏应显示菜单入口');
      for (const box of [navBox, searchBox]) {
        assert.ok(box.width >= 44 && box.height >= 44, '手机顶栏的点击区应至少为 44 × 44');
      }
      await navigation.click();
    } else {
      const hint = search.getByText(/^(Ctrl\+K|⌘K)$/u);
      const hintBox = await hint.boundingBox();
      assert.ok(hintBox, '桌面应显示快捷键提示');
      const hintInset = searchBox.x + searchBox.width - hintBox.x - hintBox.width;
      assert.ok(hintInset >= 0 && hintInset <= 24, '桌面快捷键提示应贴近搜索按钮右侧');
    }
    const sidebar = isPhone ? drawer : page.locator('aside[data-collapsed]');
    const trigger = sidebar.getByRole('button', { name: '管理员', exact: true });
    const settings = sidebar.getByRole('menuitem', { name: SETTINGS_LABEL, exact: true });
    const logout = sidebar.getByRole('menuitem', { name: '退出', exact: true });
    const accountBox = await trigger.boundingBox();
    const sidebarBox = await sidebar.boundingBox();
    assert.ok(accountBox && sidebarBox, '侧栏应显示账户入口');
    assert.ok(sidebarBox.y + sidebarBox.height - accountBox.y - accountBox.height <= 20, '账户入口应位于侧栏底部');
    if (isPhone) assert.ok(accountBox.width >= 44 && accountBox.height >= 44);
    await trigger.press('Enter');
    await settings.waitFor();
    await logout.waitFor();
    const identity = sidebar.locator('.shell-account-identity');
    const identityName = identity.locator('.shell-account-label').filter({ hasText: /^管理员$/u });
    const identityRole = identity.locator('.shell-account-role-summary').filter({ hasText: /^管理员$/u });
    await identityName.waitFor();
    await identityRole.waitFor();
    assert.equal(await identityName.evaluate((name) => getComputedStyle(name).fontSize), '14px');
    assert.equal(await identityRole.evaluate((role) => getComputedStyle(role).fontSize), '12px');
    const avatarSize = await identity.locator('.shell-account-avatar').evaluate((avatar) => {
      const { width, height } = getComputedStyle(avatar);
      return { width, height };
    });
    assert.deepEqual(avatarSize, { width: '32px', height: '32px' });
    const [settingsHeight, logoutHeight] = await Promise.all([
      settings.evaluate((item) => 'offsetHeight' in item && item.offsetHeight),
      logout.evaluate((item) => 'offsetHeight' in item && item.offsetHeight),
    ]);
    assert.ok(settingsHeight && logoutHeight, '账户菜单应显示系统设置和退出');
    assert.equal(settingsHeight, logoutHeight, '系统设置和退出应等高');
    if (isPhone) assert.ok(logoutHeight >= 44, '手机账户菜单操作应至少 44 高');
    await settings.and(focused).waitFor();
    await page.keyboard.press('ArrowDown');
    await logout.and(focused).waitFor();
    await page.keyboard.press('Escape');
    await trigger.and(focused).waitFor();
    await logout.waitFor({ state: 'hidden' });
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    await checkAccountTabOrder(page, trigger, logout, isPhone ? drawer.getByRole('button', { name: '关闭导航' }) : undefined);
    if (isPhone) {
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
      await navigation.and(focused).waitFor();
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function checkAccountTabOrder(page: Page, trigger: Locator, logout: Locator, drawerStart: Locator | undefined): Promise<void> {
  for (const key of ['Tab', 'Shift+Tab']) {
    await trigger.focus();
    const firstInDrawer = key === 'Tab' ? drawerStart : undefined;
    if (firstInDrawer === undefined) await page.keyboard.press(key);
    const expected = firstInDrawer === undefined
      ? await page.evaluateHandle(() => document.activeElement)
      : await firstInDrawer.elementHandle();
    try {
      await trigger.press('Enter');
      await page.keyboard.press('End');
      await logout.and(page.locator(':focus')).waitFor();
      await page.keyboard.press(key);
      await logout.waitFor({ state: 'hidden' });
      await page.waitForFunction((target) => document.activeElement === target, expected);
    } finally {
      await expected.dispose();
    }
  }
  await trigger.focus();
}

async function checkWithoutSettingsAccess(page: Page, origin: URL, name: string): Promise<void> {
  await page.goto(new URL('/settings', origin).href);
  await page.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
  const isPhone = (page.viewportSize()?.width ?? 1440) < 768;
  const drawer = page.getByRole('dialog', { name: '导航', exact: true });
  const opener = page.getByRole('button', { name: '打开菜单', exact: true });
  if (isPhone) await opener.click();
  const sidebar = isPhone ? drawer : page.locator('aside[data-collapsed]');
  const trigger = sidebar.getByRole('button', { name, exact: true });
  const logout = sidebar.getByRole('menuitem', { name: '退出', exact: true });
  const focused = page.locator(':focus');
  await trigger.press('Enter');
  assert.equal(await sidebar.getByRole('menuitem', { name: SETTINGS_LABEL, exact: true }).count(), 0);
  assert.equal(await sidebar.locator('a[href="/settings"]').count(), 0);
  await logout.and(focused).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await trigger.and(focused).waitFor();
  await logout.waitFor({ state: 'hidden' });
  if (isPhone) {
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await opener.and(focused).waitFor();
  }
}

export async function checkAccountLogout(page: Page, origin: URL, expectFailure: (path: string) => void) {
  const today = new URL('/today', origin);
  const session = new URL('/api/v1/me', origin).href;
  const logoutUrl = new URL('/api/v1/auth/logout', origin);
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(today.href);
  await page.getByRole('button', { name: '打开菜单', exact: true }).click();
  const account = page.getByRole('dialog', { name: '导航', exact: true });
  const trigger = account.getByRole('button', { name: '采购甲', exact: true });
  const logout = account.getByRole('menuitem', { name: '退出', exact: true });
  const focused = page.locator(':focus');
  await trigger.press('Enter');
  await logout.and(focused).waitFor();

  expectFailure(logoutUrl.pathname);
  await page.route(logoutUrl.href, (route) => route.fulfill({
    status: 503,
    json: { error: { code: 'INTERNAL', message: '验收模拟退出失败', details: {} } },
  }), { times: 1 });
  const failed = page.waitForResponse((response) => response.url() === logoutUrl.href && response.request().method() === 'POST');
  await page.keyboard.press('Space');
  assert.equal((await failed).status(), 503);
  await page.getByText('退出没有完成', { exact: true }).waitFor();
  await trigger.and(focused).waitFor();
  assert.equal(page.url(), today.href);
  assert.equal((await page.request.get(session)).status(), 200);

  await page.keyboard.press('Enter');
  await logout.and(focused).waitFor();
  const retry = page.waitForResponse((response) => response.url() === logoutUrl.href && response.request().method() === 'POST');
  await page.keyboard.press('Enter');
  assert.equal((await retry).status(), 204);
  await page.waitForURL(new URL('/login', origin).href);
  await page.getByRole('heading', { name: '供应链工作台登录', exact: true }).waitFor();
  assert.equal((await page.request.get(session)).status(), 401);
  return { failedStatus: 503, sessionAfterFailure: 200, retryStatus: 204, sessionAfterLogout: 401, landing: '/login' };
}

async function checkBuyerNavigation(page: Page, origin: URL): Promise<string> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL('/today', origin).href);
  const sidebar = sidebarNavigation(page);
  await sidebarRoot(sidebar);
  const imports = sidebar.getByRole('link', { name: IMPORT_LABEL, exact: true });
  await imports.click();
  await page.waitForURL(new URL('/imports', origin).href);
  await page.getByRole('heading', { name: IMPORT_LABEL, exact: true }).waitFor();
  await page.getByRole('button', { name: '选择文件', exact: true }).waitFor();
  assert.equal(await sidebarEntries(sidebar).count(), BUYER_NAV_ENTRIES);
  assert.equal(await sidebar.getByRole('link', { name: REVIEW_GROUP_LABEL, exact: true }).count(), 0);
  assert.equal(await sidebar.locator('a[href^="/master"]').count(), 0);
  assert.equal(await page.getByRole('main').getByRole('link', { name: REVIEW_GROUP_LABEL, exact: true }).count(), 0);
  assert.equal(await imports.getAttribute('aria-current'), 'page');
  const historyFilters = page.getByRole('search', { name: '导入批次历史筛选' });
  await checkProcurementCutoff(page, historyFilters.getByText(/^\*数据截止/u), historyFilters.getByLabel('筛选批次状态'));
  await checkKeyboardFilePicker(page);

  await checkScheduleEmptyAndRetry(page, origin);
  await page.goto(new URL(HISTORY_PATH, origin).href);
  const historyLink = page.getByRole('link', { name: WORKBOOK, exact: true });
  await historyLink.waitFor();
  const legacyBatch = await historyLink.getAttribute('href');
  assert.ok(legacyBatch?.startsWith('/imports/'));
  await checkHistoryReturn(page, origin);
  await checkLegacyBatch(page, legacyBatch, origin);
  await page.goto(new URL('/master?tab=unlinked', origin).href);
  await page.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
  assert.equal((await page.request.get(new URL('/api/v1/master/review-queue/counts', origin).href)).status(), 403);
  return legacyBatch;
}

async function checkKeyboardFilePicker(page: Page): Promise<void> {
  const upload = page.getByRole('main').getByRole('button', { name: /^选择文件/ });
  assert.equal(await upload.count(), 1, '只能有一个键盘文件选择入口');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.press('Enter')]);
  await chooser.setFiles(fileURLToPath(new URL(`../fixtures/synthetic/${WORKBOOK}`, import.meta.url)));
  await page.waitForURL(/\/imports\/[^/]+$/u);
  await page.getByRole('link', { name: '查看原导入批次', exact: true }).or(page.getByRole('button', { name: '确认导入', exact: true })).waitFor();
}

async function checkHistoryReturn(page: Page, origin: URL): Promise<void> {
  const link = page.getByRole('link', { name: WORKBOOK, exact: true });
  for (const mode of ['link', 'breadcrumb', 'browser']) {
    await link.press('Enter');
    await page.getByText(/已提交 · 共 \d+ 行/).waitFor();
    if (mode === 'link') await page.getByRole('link', { name: '返回数据接入', exact: true }).press('Enter');
    else if (mode === 'breadcrumb') await page.getByRole('navigation', { name: '当前位置' })
      .getByRole('link', { name: IMPORT_LABEL, exact: true }).press('Enter');
    else await page.goBack();
    await page.waitForURL(new URL(HISTORY_PATH, origin).href);
    await link.and(page.locator(':focus')).waitFor();
    await page.getByRole('combobox', { name: '筛选批次状态', exact: true }).waitFor();
    await page.getByText('已提交', { exact: true }).first().waitFor();
  }
}

export async function checkImportFactoryDetail(page: Page, origin: URL) {
  const source = new URL('/imports?template=factory-progress-v1&status=committed', origin);
  await page.goto(source.href);
  const batch = page.getByRole('link', { name: 'ui-demo-stock-file', exact: true });
  await batch.waitFor();
  await page.getByText(/代工厂进度 · 演示包装工厂/).waitFor();
  await batch.press('Enter');
  await page.getByText('演示包装工厂', { exact: true }).waitFor();
  const ready = page.getByRole('heading', { name: '提交结果', exact: true });
  await ready.waitFor();
  const batchId = new URL(page.url()).pathname.split('/').at(-1);
  await page.getByRole('link', { name: '查看本批工厂待处理', exact: true }).press('Enter');
  await page.waitForURL((url) => url.pathname === '/master' && url.searchParams.get('tab') === 'factory-link' && url.searchParams.get('importBatchId') === batchId);
  await page.getByRole('heading', { name: '工厂待处理', exact: true }).waitFor();
  await page.goBack();
  await ready.waitFor();

  const detailApi = '/api/v1' + new URL(page.url()).pathname;
  const matchDetail = (url: URL) => url.pathname === detailApi;
  const read = Promise.withResolvers<void>();
  const holdRead = async (route: Route) => {
    await read.promise;
    await route.continue();
  };
  await page.route(matchDetail, holdRead);
  try {
    await page.reload();
    await page.getByRole('status').filter({ hasText: '正在读取导入批次' }).waitFor();
    const back = page.getByRole('link', { name: '返回数据接入', exact: true });
    await back.focus();
    read.resolve();
    await ready.waitFor();
    assert.equal(await back.evaluate((link) => link === document.activeElement), true);
    await page.keyboard.press('Enter');
    await page.waitForURL(source.href);
    await batch.and(page.locator(':focus')).waitFor();
  } finally {
    read.resolve();
    await page.unroute(matchDetail, holdRead);
  }
  return { factory: '演示包装工厂', status: '已提交', reviewQueueReached: true, historyFocus: true, backFocusAfterReload: true };
}

async function checkReviewNavigation(page: Page, origin: URL, expectedEntries: number): Promise<void> {
  const sidebar = sidebarNavigation(page);
  await sidebarRoot(sidebar);
  assert.equal(await sidebarEntries(sidebar).count(), expectedEntries);
  const imports = sidebar.getByRole('link', { name: IMPORT_LABEL, exact: true });
  const review = page.getByRole('main').getByRole('link', { name: REVIEW_GROUP_LABEL, exact: true });
  const selected = sidebar.locator('[aria-current="page"]');
  await imports.click();
  await page.waitForURL(new URL('/imports', origin).href);
  await page.getByRole('heading', { name: IMPORT_LABEL, exact: true }).waitFor();
  await imports.and(selected).waitFor();
  await review.click();
  await page.waitForURL(new URL('/master', origin).href);
  await imports.and(selected).waitFor();
  assert.equal(await sidebarEntries(sidebar).count(), expectedEntries);
  const main = page.getByRole('main');
  const filter = main.getByRole('navigation', { name: '待处理类型', exact: true });
  for (const [label, href] of REVIEW_DESTINATIONS) {
    assert.equal(await filter.getByRole('link', { name: label, exact: true }).getAttribute('href'), href);
    assert.equal(await sidebar.getByRole('link', { name: label, exact: true }).count(), 0);
  }
  const aliases = filter.getByRole('link', { name: MASTER_LABEL, exact: true });
  await aliases.press('Enter');
  await page.waitForURL(new URL('/master?tab=aliases', origin).href);
  await main.getByRole('heading', { name: MASTER_LABEL, exact: true, level: 1 }).waitFor();
  await aliases.and(page.locator(':focus')).and(page.locator('[aria-current="page"]')).waitFor();
  await page.reload();
  await imports.and(selected).waitFor();
  assert.equal(await aliases.getAttribute('aria-current'), 'page');
  await imports.click();
  await page.waitForURL(new URL('/imports', origin).href);
  await imports.and(selected).waitFor();
}

async function checkReviewPhone(page: Page, origin: URL): Promise<void> {
  await page.setViewportSize({ width: 320, height: 780 });
  const opener = page.getByRole('button', { name: '打开菜单', exact: true });
  await opener.click();
  const drawer = page.getByRole('dialog', { name: '导航', exact: true });
  const sidebar = sidebarNavigation(drawer);
  const imports = sidebar.getByRole('link', { name: IMPORT_LABEL, exact: true });
  await imports.press('Enter');
  await page.waitForURL(new URL('/imports', origin).href);
  await drawer.waitFor({ state: 'hidden' });
  await page.getByRole('main').getByRole('link', { name: REVIEW_GROUP_LABEL, exact: true }).press('Enter');
  await page.waitForURL(new URL('/master', origin).href);
  const filter = page.getByRole('navigation', { name: '待处理类型', exact: true });
  const factory = filter.getByRole('link', { name: '工厂关联', exact: true });
  const hitTarget = await factory.boundingBox();
  assert.ok(hitTarget && hitTarget.height >= 44, '手机待处理类型入口至少 44 px 高');
  await factory.press('Enter');
  await page.waitForURL(new URL('/master?tab=factory-link', origin).href);
  await factory.and(page.locator(':focus')).and(page.locator('[aria-current="page"]')).waitFor();
  await opener.click();
  await imports.press('Enter');
  await page.waitForURL(new URL('/imports', origin).href);
  await drawer.waitFor({ state: 'hidden' });

  const search = page.getByRole('banner').getByRole('button', { name: SEARCH_LABEL, exact: true });
  const label = search.getByText('搜索', { exact: true });
  await label.waitFor();
  assert.equal(await search.getByText(/Ctrl\+K|⌘K/u).count(), 0);
  const [labelBox, searchBox] = await Promise.all([label.boundingBox(), search.boundingBox()]);
  assert.ok(labelBox && searchBox, '手机应显示搜索按钮及文案');
  assert.ok(labelBox.x >= searchBox.x && labelBox.x + labelBox.width <= searchBox.x + searchBox.width
    && labelBox.y >= searchBox.y && labelBox.y + labelBox.height <= searchBox.y + searchBox.height,
  '320 px 下搜索文案应完整处于按钮内');
  await search.click();
  const dialog = page.getByRole('dialog', { name: '搜索', exact: true });
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await checkWithoutSettingsAccess(page, origin, '审核人甲');
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function checkLegacyBatch(page: Page, legacyBatch: string, origin: URL): Promise<void> {
  const batchUrl = new URL(legacyBatch, origin);
  await page.goto(batchUrl.href);
  const back = page.getByRole('link', { name: '返回数据接入', exact: true });
  await page.getByText(/已提交 · 共 \d+ 行/).waitFor();
  assert.equal(await back.getAttribute('href'), HISTORY_PATH);
  const breadcrumb = page.getByRole('navigation', { name: '当前位置', exact: true });
  assert.deepEqual(await breadcrumb.getByRole('listitem').allTextContents(), [IMPORT_LABEL, '导入批次']);
  assert.equal(await breadcrumb.getByRole('link', { name: IMPORT_LABEL, exact: true }).getAttribute('href'), HISTORY_PATH);
  assert.equal(await breadcrumb.getByRole('link', { name: '导入批次', exact: true }).getAttribute('aria-current'), 'page');
  const sidebar = sidebarNavigation(page);
  await sidebar.getByRole('link', { name: IMPORT_LABEL, exact: true }).and(sidebar.locator('[aria-current="page"]')).waitFor();
}

async function checkWithoutImportAccess(page: Page, origin: URL, legacyBatch: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkEmptySchedule(page, origin, false);
  await checkProcurementCutoff(page, page.getByText(/^\*数据截止/u), page.getByRole('group', { name: '排期筛选', exact: true }));
  const sidebar = sidebarNavigation(page);
  await sidebarRoot(sidebar);
  assert.equal(await sidebar.getByRole('link', { name: REVIEW_GROUP_LABEL, exact: true }).count(), 0);
  assert.equal(await sidebar.locator('a:is([href="/imports"], [href^="/master"])').count(), 0);
  assert.equal(await page.getByRole('navigation', { name: '当前位置' }).locator('a:is([href="/imports"], [href^="/imports?"])').count(), 0);

  const batchPath = new URL(legacyBatch, origin).pathname;
  for (const path of ['/imports', legacyBatch, '/master']) {
    await page.goto(new URL(path, origin).href);
    await page.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
  }
  for (const path of ['/imports', batchPath, '/master/review-queue/counts']) {
    assert.equal((await page.request.get(new URL('/api/v1' + path, origin).href)).status(), 403);
  }
}

async function checkProcurementCutoff(page: Page, cutoff: Locator, anchor: Locator) {
  await cutoff.getByText(/^\d{4}-\d{2}-\d{2}$/u).waitFor();
  const banner = page.getByRole('banner');
  assert.equal(await banner.getByText(/采购订单总表|数据截止/u).count(), 0);
  assert.equal(await banner.locator('a[href="/imports"]:not(.workspace-breadcrumb a)').count(), 0);
  const [date, control] = await Promise.all([cutoff.boundingBox(), anchor.boundingBox()]);
  assert.ok(date && control && date.x >= control.x + control.width);
  assert.ok(date.y < control.y + control.height && control.y < date.y + date.height, '截止日期与所在栏的控件在同一行');
}

async function checkEmptySchedule(page: Page, origin: URL, canReadImports: boolean): Promise<void> {
  await page.goto(new URL(EMPTY_SCHEDULE, origin).href);
  const results = page.getByRole('region', { name: '排期结果', exact: true });
  await results.getByText(SCHEDULE_EMPTY_TEXT, { exact: true }).waitFor();
  const link = results.getByRole('link', { name: SCHEDULE_IMPORT_LINK, exact: true });
  if (canReadImports) {
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), '/imports?view=history&template=planner-sheet-v1&status=committed');
  } else {
    assert.equal(await page.getByRole('link', { name: SCHEDULE_IMPORT_LINK, exact: true }).count(), 0);
  }
}

async function checkScheduleEmptyAndRetry(page: Page, origin: URL): Promise<void> {
  await checkEmptySchedule(page, origin, true);
  const results = page.getByRole('region', { name: '排期结果', exact: true });
  const importLink = page.getByRole('link', { name: SCHEDULE_IMPORT_LINK, exact: true });
  await page.goto(new URL(EMPTY_SCHEDULE + '&status=done', origin).href);
  const clearStatus = results.getByRole('button', { name: '清除状态筛选', exact: true });
  await clearStatus.waitFor();
  assert.equal(await importLink.count(), 0);
  await clearStatus.click();
  await importLink.waitFor();
  assert.equal(new URL(page.url()).searchParams.has('status'), false);

  await page.route('**/api/v1/plan/schedule?*', (route) => route.abort('failed'), { times: 1 });
  await page.goto(new URL(EMPTY_SCHEDULE, origin).href);
  await results.getByText('订单与任务排期读取失败', { exact: true }).waitFor();
  assert.equal(await results.getByText(SCHEDULE_EMPTY_TEXT, { exact: true }).count(), 0);
  assert.equal(await importLink.count(), 0);
  await results.getByRole('button', { name: '重试', exact: true }).click();
  await importLink.waitFor();

  await page.goto(new URL('/progress/schedule?from=2030-01-01&planDisplay=list&planSearch=HZ09-0001', origin).href);
  const carriedBatch = results.getByRole('button', { name: /HZ09-0001/u });
  await carriedBatch.locator('time[datetime="2025-01-01"]').waitFor();
  assert.equal(await importLink.count(), 0);
}
