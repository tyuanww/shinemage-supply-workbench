import type { Locator, Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';

export function sidebarNavigation(scope: Page | Locator): Locator {
  return scope.getByRole('navigation', { name: '主导航', exact: true });
}

export function sidebarGroup(sidebar: Locator, name: string): Locator {
  return sidebar.getByRole('button', { name, exact: true });
}

export function sidebarBack(sidebar: Locator): Locator {
  return sidebar.getByRole('button', { name: '返回主导航', exact: true });
}

export async function sidebarRoot(sidebar: Locator): Promise<void> {
  await sidebar.waitFor();
  const back = sidebarBack(sidebar);
  if (await back.isVisible()) await back.click();
}

export async function sidebarLink(sidebar: Locator, group: string, name: string): Promise<Locator> {
  await sidebar.waitFor();
  const link = sidebar.getByRole('link', { name, exact: true });
  if (await link.isVisible()) return link;
  await sidebarRoot(sidebar);
  await sidebarGroup(sidebar, group).click();
  return link;
}

export function sidebarEntries(sidebar: Locator): Locator {
  return sidebar.getByRole('listitem');
}
