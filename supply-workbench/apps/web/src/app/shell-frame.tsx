import { Button, Drawer, Layout } from 'antd';
import { CloseOutlined, MenuFoldOutlined, MenuUnfoldOutlined, SearchOutlined } from '@ant-design/icons';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router';
import { shellLayer, type NavRow, type ShellChrome, type ShellView } from '../features/shell/index.js';
import { searchShortcutHint } from '../shared/hooks/shortcuts.js';
import { bg, border, navCollapsed, navWidth, navigationColor, space, topBar } from '../theme/tokens.js';
import { closeOnNavigate, ShellNavigation, useSidebarNavigation } from './shell-nav.js';
import { AccountMenu } from './shell-session.js';
import './shell-nav.css';

export const searchTrackPx = 280;
const searchLabel = '搜索单号、品名、供应商';

export function headerGridColumns(input: { readonly isPhone: boolean }): string {
  if (input.isPhone) return 'auto minmax(0, 1fr) auto';
  return `minmax(0, 1fr) minmax(0, ${searchTrackPx}px) auto`;
}

export function headerBarStyle(input: { readonly contentInset: 16 | 24; readonly isPhone: boolean }): CSSProperties {
  return {
    position: 'sticky',
    top: 0,
    zIndex: shellLayer.header,
    height: topBar,
    lineHeight: `${topBar}px`,
    display: 'grid',
    gridTemplateColumns: headerGridColumns({ isPhone: input.isPhone }),
    alignItems: 'center',
    columnGap: input.isPhone ? space[1] : space[2],
    padding: `0 ${input.contentInset}px`,
    background: bg.surface,
    borderBottom: `1px solid ${border}`,
  };
}

const sidebarPalette = {
  '--shell-nav-background': navigationColor.background,
  '--shell-nav-foreground': navigationColor.foreground,
  '--shell-nav-muted': navigationColor.muted,
  '--shell-nav-border': navigationColor.border,
  '--shell-nav-hover': navigationColor.hover,
  '--shell-nav-selected-bg': navigationColor.selectedBg,
  '--shell-nav-selected-text': navigationColor.selectedText,
  '--shell-nav-focus': navigationColor.focus,
};

export function siderBarStyle(): CSSProperties {
  return {
    ...sidebarPalette,
    position: 'sticky',
    top: 0,
    zIndex: shellLayer.sider,
    height: '100vh',
    alignSelf: 'flex-start',
    background: navigationColor.background,
  };
}

export function drawerFrame(input: { readonly width: typeof navWidth }): {
  readonly placement: 'left';
  readonly size: typeof navWidth;
} {
  return { placement: 'left', size: input.width };
}

export function searchButtonStyle(): CSSProperties {
  return {
    width: searchTrackPx,
    maxWidth: '100%',
    minWidth: 0,
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    overflow: 'hidden',
  };
}

export function searchTextStyle(): CSSProperties {
  return { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
}

export type MenuButton = {
  readonly toggleName: '打开菜单' | '关闭菜单';
  readonly hitPx: 44;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
};

export function ShellSidebar({ chrome, nav, onToggle, onClose }: {
  readonly chrome: ShellChrome;
  readonly nav: readonly NavRow[];
  readonly onToggle: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const navigation = useSidebarNavigation(nav);
  if (chrome.kind === 'drawer') {
    return (
      <NavigationDrawer isOpen={chrome.isOpen} onClose={onClose}>
        <ShellNavigation navigation={navigation} isCollapsed={false} onNavigate={onClose} />
      </NavigationDrawer>
    );
  }

  return (
    <Layout.Sider
      width={navWidth}
      collapsedWidth={navCollapsed}
      collapsed={chrome.isCollapsed}
      trigger={null}
      className="shell-sider"
      data-collapsed={chrome.isCollapsed}
      style={siderBarStyle()}
      classNames={{ body: 'shell-sider-body' }}
    >
      <BrandLink variant={chrome.isCollapsed ? 'rail' : 'full'} />
      <ShellNavigation navigation={navigation} isCollapsed={chrome.isCollapsed} onExpand={onToggle} />
      <div className="shell-sider-footer">
        <CollapseButton name={chrome.toggleName} hitPx={chrome.hitPx} isCollapsed={chrome.isCollapsed} onToggle={onToggle} />
      </div>
    </Layout.Sider>
  );
}

function NavigationDrawer({ isOpen, onClose, children }: {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Drawer
      {...drawerFrame({ width: navWidth })}
      open={isOpen}
      onClose={onClose}
      closable={false}
      title="导航"
      extra={<DrawerCloseButton onClose={onClose} />}
      styles={drawerChromeStyles()}
    >
      <BrandLink variant="full" onNavigate={onClose} />
      {children}
    </Drawer>
  );
}

export function ShellTop(input: {
  readonly account: ShellView['account'];
  readonly onSearch: () => void;
  readonly contentInset: 16 | 24;
  readonly menuButton: MenuButton | null;
  readonly startContent: ReactNode;
}): ReactNode {
  const isPhone = input.menuButton !== null;
  return (
    <Layout.Header className="shell-header" style={headerBarStyle({ contentInset: input.contentInset, isPhone })}>
      <HeaderStart menuButton={input.menuButton} startContent={input.startContent} />
      <SearchButton onSearch={input.onSearch} hitPx={input.menuButton?.hitPx} />
      <AccountMenu account={input.account} hitPx={input.menuButton?.hitPx} />
    </Layout.Header>
  );
}

export const searchButtonLabel = searchLabel;

function CollapseButton({ name, hitPx, isCollapsed, onToggle }: {
  readonly name: '收起侧栏' | '展开侧栏';
  readonly hitPx: 40;
  readonly isCollapsed: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <Button type="text" htmlType="button" className="shell-sider-collapse" aria-label={name} title={isCollapsed ? name : undefined}
      style={{ minBlockSize: hitPx }} onClick={onToggle}>
      {isCollapsed ? <MenuUnfoldOutlined aria-hidden="true" /> : <MenuFoldOutlined aria-hidden="true" />}
      <span className="shell-nav-copy">{name}</span>
    </Button>
  );
}

function HeaderStart(input: {
  readonly menuButton: MenuButton | null;
  readonly startContent: ReactNode;
}) {
  if (input.menuButton !== null) {
    return (
      <div className="shell-header-mobile-start">
        <HeaderMenuButton button={input.menuButton} />
        <BrandLink variant="mobile" />
      </div>
    );
  }
  return <div style={{ minWidth: 0, overflow: 'hidden' }}>{input.startContent}</div>;
}

function DrawerCloseButton({ onClose }: { readonly onClose: () => void }) {
  return (
    <Button type="text" htmlType="button" className="shell-nav-close" aria-label="关闭导航" onClick={onClose}>
      <CloseOutlined aria-hidden="true" />
    </Button>
  );
}

function HeaderMenuButton({ button }: { readonly button: MenuButton }) {
  return (
    <Button
      type="text"
      aria-label={button.toggleName}
      aria-expanded={button.isOpen}
      aria-haspopup="dialog"
      onClick={(event) => {
        if (!button.isOpen) event.currentTarget.focus();
        button.onToggle();
      }}
      icon={button.isOpen ? <MenuFoldOutlined aria-hidden="true" /> : <MenuUnfoldOutlined aria-hidden="true" />}
      style={{ width: button.hitPx, height: button.hitPx, flexShrink: 0 }}
    />
  );
}

function SearchButton({ onSearch, hitPx }: { readonly onSearch: () => void; readonly hitPx: number | undefined }) {
  const hint = searchShortcutHint();
  const isPhone = hitPx !== undefined;
  return (
    <Button
      aria-label={searchLabel}
      aria-haspopup="dialog"
      aria-keyshortcuts={hint.ariaKeys}
      onClick={onSearch}
      style={isPhone
        ? {
          ...searchButtonStyle(),
          minHeight: hitPx,
          minWidth: hitPx,
          justifyContent: 'center',
          paddingInline: space[2],
          lineHeight: 'var(--ant-line-height, 1.5)',
        }
        : searchButtonStyle()}
    >
      <span className="shell-search-label">
        <SearchOutlined aria-hidden="true" />
        <span style={searchTextStyle()}>{isPhone ? '搜索' : searchLabel}</span>
      </span>
      {isPhone ? null : <kbd className="shell-search-shortcut" aria-hidden="true">{hint.label}</kbd>}
    </Button>
  );
}

function BrandLink({ variant, onNavigate }: {
  readonly variant: 'full' | 'rail' | 'mobile';
  readonly onNavigate?: () => void;
}) {
  return (
    <Link className="shell-brand" data-variant={variant} to="/" aria-label="SHINE MAGE Supply"
      onClick={(event) => closeOnNavigate(event, onNavigate)}>
      <img className="shell-brand-symbol" src="/brand-symbol.png" alt="" />
      {variant === 'full' ? (
        <span className="shell-brand-copy" aria-hidden="true">
          <img className="shell-brand-wordmark" src="/brand-wordmark.png" alt="" />
          <span className="shell-brand-descriptor">Supply</span>
        </span>
      ) : null}
    </Link>
  );
}

function drawerChromeStyles(): { readonly header: CSSProperties; readonly body: CSSProperties } {
  return {
    header: {
      ...sidebarPalette, background: navigationColor.background, padding: '0 4px 0 16px', minHeight: topBar,
      borderBottom: `1px solid ${navigationColor.border}`,
    },
    body: {
      ...sidebarPalette, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 0, background: navigationColor.background,
    },
  };
}
