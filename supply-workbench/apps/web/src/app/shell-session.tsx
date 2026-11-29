import { App, Button, Dropdown } from 'antd';
import { CheckOutlined, DesktopOutlined, MoonOutlined, SunOutlined } from '@ant-design/icons';
import * as Avatar from '@radix-ui/react-avatar';
import * as AccountDropdown from '@radix-ui/react-dropdown-menu';
import { ChevronsUpDown, LogOut, Settings, UserRound } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Link } from 'react-router';
import { SETTINGS_PATH } from '../shared/page-manifest.js';
import { matchesShortcut, searchShortcut } from '../shared/hooks/shortcuts.js';
import { endSession, type ShellView } from '../features/shell/index.js';
import { useColorMode, type ColorModePreference } from '../theme/color-mode.js';
import { closeOnNavigate } from './shell-nav.js';
import './shell-account.css';

export function AccountMenu({ account, variant, onNavigate, drawerStart }: {
  readonly account: ShellView['account'];
  readonly variant: 'sider' | 'rail' | 'drawer';
  readonly onNavigate?: () => void;
  readonly drawerStart?: RefObject<HTMLButtonElement | null>;
}) {
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const { isOpen, setOpen, trigger, leaveOnTab, retainTabDestination } = useAccountDisclosure(drawerStart);
  const name = account.entries.find((entry) => entry.kind === 'name')?.label ?? '';
  const roles = account.entries.filter((entry) => entry.kind === 'role').map((entry) => entry.label).join(' · ');
  const isDrawer = variant === 'drawer';
  const isRail = variant === 'rail';

  return (
    <div className="shell-account" data-variant={variant} ref={setPortalContainer}>
      <AccountDropdown.Root modal={false} open={isOpen} onOpenChange={setOpen}>
        <AccountDropdown.Trigger ref={trigger} className="shell-account-trigger" aria-label={name} title={isRail ? name : undefined}>
          <AccountIdentity name={name} roles={roles} isCompact={isRail} />
          {isRail ? null : <ChevronsUpDown className="shell-account-indicator" size={16} aria-hidden="true" />}
        </AccountDropdown.Trigger>
        <AccountDropdown.Portal container={portalContainer}>
          <AccountDropdown.Content className="shell-account-panel" side={isDrawer ? 'top' : 'right'}
            align={isDrawer ? 'start' : 'end'} sideOffset={4} collisionPadding={8}
            onEscapeKeyDown={isDrawer ? (event) => event.stopPropagation() : undefined}
            onKeyDownCapture={leaveOnTab} onCloseAutoFocus={retainTabDestination}>
            <AccountDropdown.Label className="shell-account-identity">
              <AccountIdentity name={name} roles={roles} />
            </AccountDropdown.Label>
            <AccountDropdown.Separator className="shell-account-divider" />
            <AccountActions account={account} onNavigate={onNavigate} />
          </AccountDropdown.Content>
        </AccountDropdown.Portal>
      </AccountDropdown.Root>
    </div>
  );
}

function useAccountDisclosure(drawerStart: RefObject<HTMLButtonElement | null> | undefined) {
  const [isOpen, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const tabbingAway = useRef(false);

  function leaveOnTab(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab') return;
    event.stopPropagation();
    tabbingAway.current = true;
    const firstInDrawer = event.shiftKey ? null : drawerStart?.current;
    if (firstInDrawer) event.preventDefault();
    (firstInDrawer ?? trigger.current)?.focus({ preventScroll: true });
    setOpen(false);
  }

  function retainTabDestination(event: Event) {
    if (!tabbingAway.current) return;
    tabbingAway.current = false;
    event.preventDefault();
  }

  return { isOpen, setOpen, trigger, leaveOnTab, retainTabDestination };
}

function AccountActions({ account, onNavigate }: {
  readonly account: ShellView['account'];
  readonly onNavigate: (() => void) | undefined;
}) {
  const { message } = App.useApp();
  const settingsLabel = account.entries.find((entry) => entry.kind === 'settings')?.label;
  const logoutLabel = account.entries.find((entry) => entry.kind === 'logout')?.label;
  return <>
    {settingsLabel === undefined ? null : (
      <AccountDropdown.Group>
        <AccountDropdown.Item className="shell-account-action" asChild>
          <Link to={SETTINGS_PATH} onClick={(event) => closeOnNavigate(event, onNavigate)}>
            <Settings size={16} aria-hidden="true" />
            {settingsLabel}
          </Link>
        </AccountDropdown.Item>
      </AccountDropdown.Group>
    )}
    {settingsLabel !== undefined && logoutLabel !== undefined ? <AccountDropdown.Separator className="shell-account-divider" /> : null}
    {logoutLabel === undefined ? null : (
      <AccountDropdown.Item className="shell-account-action"
        onSelect={() => { void endSession().catch(() => message.error('退出没有完成')); }}>
        <LogOut size={16} aria-hidden="true" />
        {logoutLabel}
      </AccountDropdown.Item>
    )}
  </>;
}

function AccountIdentity({ name, roles, isCompact = false }: {
  readonly name: string;
  readonly roles: string;
  readonly isCompact?: boolean;
}) {
  const [initial] = Array.from(name.trim());
  return <>
    <Avatar.Root className="shell-account-avatar" aria-hidden="true">
      <Avatar.Fallback>{initial === undefined ? <UserRound size={16} /> : initial.toLocaleUpperCase()}</Avatar.Fallback>
    </Avatar.Root>
    {isCompact ? null : <span className="shell-account-copy">
      <span className="shell-account-label">{name}</span>
      {roles === '' ? null : <span className="shell-account-role-summary">{roles}</span>}
    </span>}
  </>;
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

  useEffect(() => {
    if (!isOpen) return;
    function dismissOutside(event: FocusEvent) {
      if (!(event.target instanceof Node)) return;
      if (trigger.current?.contains(event.target) || popup.current?.contains(event.target)) return;
      setOpen(false);
    }
    document.addEventListener('focusin', dismissOutside);
    return () => document.removeEventListener('focusin', dismissOutside);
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
    if (!isOpen) return;
    if (matchesShortcut(event, searchShortcut(closeAndFocus))) {
      closeAndFocus();
      return;
    }
    if (event.key !== 'Escape' && event.key !== 'Tab') return;
    event.stopPropagation();
    if (event.key === 'Escape') event.preventDefault();
    closeAndFocus();
  }

  return { isOpen, trigger, focusMountedMenu, changeOpen, closeAndFocus, leaveMenu };
}
