import { App, Button, Dropdown } from 'antd';
import { CheckOutlined, DesktopOutlined, LogoutOutlined, MoonOutlined, SettingOutlined, SunOutlined, UserOutlined } from '@ant-design/icons';
import { Fragment, useCallback, useId, useRef, useState, type FocusEvent, type KeyboardEvent, type Ref } from 'react';
import { Link } from 'react-router';
import { SETTINGS_PATH } from '../shared/page-manifest.js';
import {
  endSession,
  type AccountEntry,
  type ShellView,
} from '../features/shell/index.js';
import { rowCompact } from '../theme/tokens.js';
import { useColorMode, type ColorModePreference } from '../theme/color-mode.js';
import { closeOnNavigate } from './shell-nav.js';
import './shell-account.css';

export function AccountMenu({ account, variant, onNavigate }: {
  readonly account: ShellView['account'];
  readonly variant: 'sider' | 'rail' | 'drawer';
  readonly onNavigate?: () => void;
}) {
  const { isOpen, setOpen, trigger, panel, close, handleBlur, handleKeyDown } = useAccountDisclosure();
  const { message } = App.useApp();
  const panelId = useId();
  const label = account.entries.find((entry) => entry.kind === 'name')?.label ?? '';
  const roleSummary = account.entries.filter((entry) => entry.kind === 'role').map((entry) => entry.label).join(' · ');
  const isDrawer = variant === 'drawer';
  const isRail = variant === 'rail';
  return (
    <div className="shell-account" data-variant={variant} onBlur={handleBlur} onKeyDown={handleKeyDown}>
      <Dropdown
        trigger={['click']}
        open={isOpen}
        onOpenChange={setOpen}
        destroyOnHidden
        placement={isDrawer ? 'topLeft' : 'rightBottom'}
        getPopupContainer={(node) => node.parentElement ?? node.ownerDocument.body}
        popupRender={() => (
          <AccountPanel id={panelId} panelRef={panel} label={label} roleSummary={roleSummary} entries={account.entries}
            hitPx={isDrawer ? 44 : rowCompact} isOpen={isOpen} onClose={close} onNavigate={onNavigate}
            onFail={() => { void message.error('退出没有完成'); }} />
        )}
      >
        <Button ref={trigger} type="text" className="shell-account-trigger" title={isRail ? label : undefined}
          aria-label={label} aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined}>
          <AccountAvatar />
          {isRail ? null : <AccountSummary label={label} roleSummary={roleSummary} />}
          {isRail ? null : <AccountIndicator />}
        </Button>
      </Dropdown>
    </div>
  );
}

function AccountAvatar() {
  return <span className="shell-account-avatar" aria-hidden="true"><UserOutlined /></span>;
}

function AccountSummary({ label, roleSummary }: {
  readonly label: string;
  readonly roleSummary: string;
}) {
  return (
    <span className="shell-account-copy">
      <span className="shell-account-label">{label}</span>
      {roleSummary === '' ? null : <span className="shell-account-role-summary">{roleSummary}</span>}
    </span>
  );
}

function AccountIndicator() {
  return (
    <svg className="shell-account-indicator" width="16" height="16" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m8 9 4-4 4 4M8 15l4 4 4-4" />
    </svg>
  );
}

function useAccountDisclosure() {
  const [isOpen, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  function close(): void {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function handleBlur({ relatedTarget }: FocusEvent<HTMLDivElement>): void {
    if (isOpen && !trigger.current?.contains(relatedTarget) && !panel.current?.contains(relatedTarget)) setOpen(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (!isOpen || (event.key !== 'Tab' && event.key !== 'Escape')) return;
    // Allow native Tab navigation through the disclosure actions.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  }

  return { isOpen, setOpen, trigger, panel, close, handleBlur, handleKeyDown };
}

function AccountPanel(input: {
  readonly id: string;
  readonly panelRef: Ref<HTMLDivElement>;
  readonly label: string;
  readonly roleSummary: string;
  readonly entries: readonly AccountEntry[];
  readonly hitPx: number;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onNavigate: (() => void) | undefined;
  readonly onFail: () => void;
}) {
  const actions = input.entries.filter((entry) => entry.kind === 'settings' || entry.kind === 'logout');
  return (
    <div ref={input.panelRef} id={input.id} className="shell-account-panel" inert={!input.isOpen}>
      <div className="shell-account-identity">
        <AccountAvatar />
        <AccountSummary label={input.label} roleSummary={input.roleSummary} />
      </div>
      <hr className="shell-account-divider" />
      <div className="shell-account-actions">
        {actions.map((entry, index) => (
          <Fragment key={entry.key}>
            {entry.kind === 'logout' && index > 0 ? <hr className="shell-account-divider" /> : null}
            <AccountAction entry={entry} hitPx={input.hitPx} onClose={input.onClose} onNavigate={input.onNavigate} onFail={input.onFail} />
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function AccountAction({ entry, hitPx, onClose, onNavigate, onFail }: {
  readonly entry: AccountEntry;
  readonly hitPx: number;
  readonly onClose: () => void;
  readonly onNavigate: (() => void) | undefined;
  readonly onFail: () => void;
}) {
  if (entry.kind === 'settings') return (
    <Link to={SETTINGS_PATH} onClick={(event) => {
      onClose();
      closeOnNavigate(event, onNavigate);
    }} className="shell-account-action" style={{ minHeight: hitPx }}>
      <SettingOutlined aria-hidden="true" />
      {entry.label}
    </Link>
  );
  if (entry.kind === 'logout') return (
    <Button type="text" className="shell-account-action" style={{ minHeight: hitPx }}
      icon={<LogoutOutlined aria-hidden="true" />}
      onClick={() => {
        onClose();
        void endSession().catch(onFail);
      }}>
      {entry.label}
    </Button>
  );
  return null;
}

const colorModes = {
  light: { label: '浅色', icon: SunOutlined },
  dark: { label: '深色', icon: MoonOutlined },
  system: { label: '跟随系统', icon: DesktopOutlined },
};

export function ColorModeMenu({ hitPx }: { readonly hitPx: 44 | undefined }) {
  const { preference, setPreference } = useColorMode();
  const { isOpen, trigger, focusMountedMenu, changeOpen, closeAndFocus, leaveMenu } = useColorModeDisclosure();
  const menuId = useId();
  const Icon = colorModes[preference].icon;
  const choices: readonly ColorModePreference[] = ['light', 'dark', 'system'];
  const items = choices.map((choice) => {
    const { icon: ChoiceIcon, label } = colorModes[choice];
    const isSelected = preference === choice;
    return {
      key: choice,
      label,
      icon: <ChoiceIcon aria-hidden="true" />,
      extra: isSelected ? <CheckOutlined aria-hidden="true" /> : undefined,
      role: 'menuitemradio',
      'aria-checked': isSelected,
      onClick: () => {
        setPreference(choice);
        closeAndFocus();
      },
    };
  });
  return (
    <Dropdown trigger={['click']} placement="bottomRight" open={isOpen} onOpenChange={changeOpen} destroyOnHidden
      popupRender={(content) => <div ref={focusMountedMenu} inert={!isOpen} onKeyDownCapture={leaveMenu}>{content}</div>}
      menu={{ id: menuId, items, onKeyDown: (event) => { if (event.key === 'Enter') event.preventDefault(); } }}>
      <Button ref={trigger} type="text" aria-label="颜色模式" aria-haspopup="menu" aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined} onKeyDown={leaveMenu}
        icon={<Icon aria-hidden="true" />} style={{ width: hitPx ?? 36, height: hitPx ?? 36 }} />
    </Dropdown>
  );
}

function useColorModeDisclosure() {
  const [isOpen, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement | null>(null);
  const focusMountedMenu = useCallback((node: HTMLDivElement | null) => {
    popup.current = node;
    if (isOpen) node?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')?.focus({ preventScroll: true });
  }, [isOpen]);

  function changeOpen(next: boolean): void {
    if (popup.current !== null) popup.current.inert = !next;
    setOpen(next);
  }

  function closeAndFocus(): void {
    changeOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function leaveMenu(event: KeyboardEvent<HTMLElement>): void {
    if (!isOpen || (event.key !== 'Escape' && event.key !== 'Tab')) return;
    event.stopPropagation();
    if (event.key === 'Escape') event.preventDefault();
    closeAndFocus();
  }

  return { isOpen, trigger, focusMountedMenu, changeOpen, closeAndFocus, leaveMenu };
}
