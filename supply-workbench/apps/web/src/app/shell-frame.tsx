import { Button, Drawer, Layout } from 'antd';
import { CloseOutlined, MenuFoldOutlined, MenuUnfoldOutlined, SearchOutlined } from '@ant-design/icons';
import { useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router';
import { shellLayer, type NavRow, type ShellChrome, type ShellView } from '../features/shell/index.js';
import { searchShortcutHint } from '../shared/hooks/shortcuts.js';
import { AcceptanceLabel } from '../shared/ui/acceptance-label.js';
import { bg, border, navCollapsed, navWidth, navigationColor, space, topBar } from '../theme/tokens.js';
import { closeOnNavigate, ShellNavigation, useSidebarNavigation } from './shell-nav.js';
import { AccountMenu, ColorModeMenu } from './shell-session.js';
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
  '--shell-nav-foreground': navigationColor.foreground,
  '--shell-nav-muted': navigationColor.muted,
  '--shell-nav-border': navigationColor.border,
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

export function ShellSidebar({ chrome, nav, account, brandTo, onToggle, onClose }: {
  readonly chrome: ShellChrome;
  readonly nav: readonly NavRow[];
  readonly account: ShellView['account'];
  readonly brandTo: string;
  readonly onToggle: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const navigation = useSidebarNavigation(nav);
  if (chrome.kind === 'drawer') {
    return (
      <NavigationDrawer isOpen={chrome.isOpen} onClose={onClose} account={account} brandTo={brandTo}>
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
      <div className="shell-sider-header">
        <BrandLink variant={chrome.isCollapsed ? 'rail' : 'full'} to={brandTo} />
        <CollapseButton name={chrome.toggleName} hitPx={chrome.hitPx} isCollapsed={chrome.isCollapsed} onToggle={onToggle} />
      </div>
      <ShellNavigation navigation={navigation} isCollapsed={chrome.isCollapsed} onExpand={onToggle} />
      <div className="shell-sider-footer">
        <AccountMenu account={account} variant={chrome.isCollapsed ? 'rail' : 'sider'} />
      </div>
    </Layout.Sider>
  );
}

function NavigationDrawer({ isOpen, onClose, children, account, brandTo }: {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly account: ShellView['account'];
  readonly brandTo: string;
}) {
  const drawerStart = useRef<HTMLButtonElement>(null);
  return (
    <Drawer
      {...drawerFrame({ width: navWidth })}
      open={isOpen}
      onClose={onClose}
      closable={false}
      forceRender
      title="导航"
      extra={<DrawerCloseButton onClose={onClose} buttonRef={drawerStart} />}
      footer={<div className="shell-sider-footer">
        <AccountMenu account={account} variant="drawer" onNavigate={onClose} drawerStart={drawerStart} />
      </div>}
      styles={drawerChromeStyles()}
    >
      <BrandLink variant="full" to={brandTo} onNavigate={onClose} />
      {children}
    </Drawer>
  );
}

export function ShellTop(input: {
  readonly brandTo: string;
  readonly onSearch: () => void;
  readonly contentInset: 16 | 24;
  readonly menuButton: MenuButton | null;
  readonly startContent: ReactNode;
}): ReactNode {
  const isPhone = input.menuButton !== null;
  return (
    <Layout.Header className="shell-header" style={headerBarStyle({ contentInset: input.contentInset, isPhone })}>
      <HeaderStart brandTo={input.brandTo} menuButton={input.menuButton} startContent={input.startContent} />
      <SearchButton onSearch={input.onSearch} hitPx={input.menuButton?.hitPx} />
      <ColorModeMenu hitPx={input.menuButton?.hitPx} />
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
      aria-expanded={!isCollapsed} style={{ width: hitPx, height: hitPx }} onClick={onToggle}
      icon={<SidebarPanelIcon />} />
  );
}

function SidebarPanelIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18" />
    </svg>
  );
}

function HeaderStart(input: {
  readonly brandTo: string;
  readonly menuButton: MenuButton | null;
  readonly startContent: ReactNode;
}) {
  if (input.menuButton !== null) {
    return (
      <div className="shell-header-mobile-start">
        <HeaderMenuButton button={input.menuButton} />
        <BrandLink variant="mobile" to={input.brandTo} />
        <AcceptanceLabel compact />
      </div>
    );
  }
  return <div style={{ display: 'flex', minWidth: 0, gap: space[2], alignItems: 'center' }}>
    <AcceptanceLabel />
    <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>{input.startContent}</div>
  </div>;
}

function DrawerCloseButton({ onClose, buttonRef }: {
  readonly onClose: () => void;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <Button ref={buttonRef} type="text" htmlType="button" className="shell-nav-close" aria-label="关闭导航" onClick={onClose}>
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

function BrandLink({ variant, to, onNavigate }: {
  readonly variant: 'full' | 'rail' | 'mobile';
  readonly to: string;
  readonly onNavigate?: () => void;
}) {
  return (
    <Link className="shell-brand" data-variant={variant} to={to} aria-label="SHINE MAGE Supply" draggable={false}
      onClick={(event) => closeOnNavigate(event, onNavigate)}>
      <img className="shell-brand-symbol" src="/brand-symbol.png" alt="" draggable={false} />
      {variant === 'full' ? (
        <span className="shell-brand-copy" aria-hidden="true">
          <img className="shell-brand-wordmark" src="/brand-wordmark.png" alt="" draggable={false} />
          <span className="shell-brand-descriptor">Supply</span>
        </span>
      ) : null}
    </Link>
  );
}

function drawerChromeStyles(): { readonly header: CSSProperties; readonly body: CSSProperties; readonly footer: CSSProperties } {
  return {
    header: {
      ...sidebarPalette, background: navigationColor.background, padding: '0 4px 0 16px', minHeight: topBar,
      borderBottom: `1px solid ${navigationColor.border}`,
    },
    body: {
      ...sidebarPalette, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 0, background: navigationColor.background,
    },
    footer: { ...sidebarPalette, padding: 0, border: 0, background: navigationColor.background },
  };
}
