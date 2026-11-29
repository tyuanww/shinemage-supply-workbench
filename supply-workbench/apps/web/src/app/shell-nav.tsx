import {
  AlertOutlined, ApartmentOutlined, BarsOutlined, CalendarOutlined, CarryOutOutlined, ClockCircleOutlined,
  FileTextOutlined, HistoryOutlined, IdcardOutlined, ImportOutlined, LeftOutlined, LinkOutlined, ProfileOutlined,
  RightOutlined, ShopOutlined, TagsOutlined, TeamOutlined, UnorderedListOutlined, UserSwitchOutlined,
} from '@ant-design/icons';
import { Button, Tooltip, Typography } from 'antd';
import {
  useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement, type ReactNode,
  type Ref,
} from 'react';
import { Link, useLocation } from 'react-router';
import { currentProgressPath, schedulePath } from '../features/progress/index.js';
import type { NavPath, NavRow } from '../features/shell/index.js';
import { todayArrivalsPath } from '../features/today/index.js';
import type { NavDestination } from '../shared/page-manifest.js';
import { navGlyph } from '../shared/ui/nav-glyph.js';
import { destinationHref, navigationSelection, selectedDestination, type NavLocation } from './navigation-destinations.js';

type NavGroup = NavRow & { readonly destinations: readonly NavDestination[] };
type LevelChoice = { readonly entry: string; readonly group: NavPath | null };
type FocusTarget = { readonly kind: 'back' } | { readonly kind: 'parent'; readonly to: NavPath };

export function useSidebarNavigation(rows: readonly NavRow[]) {
  const location = useLocation();
  const active = navigationSelection(rows, location);
  const [choice, setChoice] = useState<LevelChoice | null>(null);
  const currentChoice = choice?.entry === location.key ? choice : null;
  if (choice !== currentChoice) setChoice(null);

  const groupPath = currentChoice === null ? active?.row.to : currentChoice.group;
  const row = rows.find(({ to }) => to === groupPath);
  const group = row !== undefined && hasDestinations(row) ? row : undefined;
  return {
    rows,
    location,
    group,
    activeRow: active?.row.to,
    selected: selectedDestination(active, location),
    setGroup: (next: NavPath | null) => setChoice({ entry: location.key, group: next }),
  };
}

type SidebarNavigation = ReturnType<typeof useSidebarNavigation>;

export function ShellNavigation({ navigation, isCollapsed, onExpand, onNavigate }: {
  readonly navigation: SidebarNavigation;
  readonly isCollapsed: boolean;
  readonly onExpand?: () => void;
  readonly onNavigate?: () => void;
}) {
  const { group, activeRow, selected, location, rows, setGroup } = navigation;
  const focus = useNavigationFocus({ groupPath: group?.to, entry: location.key });
  function choose(next: NavPath | null, target: FocusTarget): void {
    focus.request(target);
    setGroup(next);
  }

  return (
    <nav ref={focus.region} className="shell-nav" aria-label="主导航" data-level={group === undefined ? 'root' : 'group'}
      onPointerMoveCapture={(event) => {
        if (event.pointerType === 'mouse' && !event.currentTarget.hasAttribute('data-pointer')) event.currentTarget.dataset.pointer = '';
      }}
      onPointerDownCapture={(event) => { event.currentTarget.dataset.pointer = ''; }}>
      {group === undefined ? (
        <RootNavigation rows={rows} activeRow={activeRow} selected={selected} isCollapsed={isCollapsed}
          onNavigate={onNavigate} onGroup={(to) => {
            choose(to, { kind: 'back' });
            if (isCollapsed) onExpand?.();
          }} parentRef={focus.parentRef} />
      ) : (
        <GroupNavigation group={group} selected={selected} location={location} isCollapsed={isCollapsed}
          onNavigate={onNavigate} onBack={() => choose(null, { kind: 'parent', to: group.to })} backRef={focus.backButton} />
      )}
    </nav>
  );
}

function useNavigationFocus({ groupPath, entry }: { readonly groupPath: NavPath | undefined; readonly entry: string }) {
  const region = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const parents = useRef(new Map<NavPath, HTMLButtonElement>());
  const pending = useRef<{ readonly entry: string; readonly target: FocusTarget } | null>(null);

  useEffect(() => {
    const resumeFocusRing = () => { region.current?.removeAttribute('data-pointer'); };
    document.addEventListener('keydown', resumeFocusRing, true);
    return () => document.removeEventListener('keydown', resumeFocusRing, true);
  }, []);

  useLayoutEffect(() => {
    if (region.current !== null) region.current.scrollTop = 0;
  }, [groupPath]);

  useLayoutEffect(() => {
    const next = pending.current;
    pending.current = null;
    if (next?.entry !== entry) return;
    const target = next.target.kind === 'back' ? backButton.current : parents.current.get(next.target.to);
    target?.focus();
  }, [groupPath, entry]);

  return {
    region, backButton,
    request: (target: FocusTarget) => { pending.current = { entry, target }; },
    parentRef: (to: NavPath) => (button: HTMLButtonElement | null) => {
      if (button === null) parents.current.delete(to);
      else parents.current.set(to, button);
    },
  };
}

function RootNavigation({ rows, activeRow, selected, isCollapsed, onNavigate, onGroup, parentRef }: {
  readonly rows: readonly NavRow[];
  readonly activeRow: NavPath | undefined;
  readonly selected: string | undefined;
  readonly isCollapsed: boolean;
  readonly onNavigate: (() => void) | undefined;
  readonly onGroup: (to: NavPath) => void;
  readonly parentRef: (to: NavPath) => Ref<HTMLButtonElement>;
}) {
  return (
    <>
      <div className="shell-nav-root-label">工作台</div>
      <ul className="shell-nav-list">
        {rows.map((row) => (
          <li key={row.to}>
            <NavItem label={row.label} icon={navGlyph(row.to)} row={row} isCollapsed={isCollapsed}
              action={hasDestinations(row)
                ? { kind: 'group', current: activeRow === row.to, parentRef: parentRef(row.to), select: () => onGroup(row.to) }
                : { kind: 'link', to: row.to, current: selected === row.to, onNavigate }} />
          </li>
        ))}
      </ul>
    </>
  );
}

function GroupNavigation({ group, selected, location, isCollapsed, onNavigate, onBack, backRef }: {
  readonly group: NavGroup;
  readonly selected: string | undefined;
  readonly location: NavLocation;
  readonly isCollapsed: boolean;
  readonly onNavigate: (() => void) | undefined;
  readonly onBack: () => void;
  readonly backRef: Ref<HTMLButtonElement>;
}) {
  return (
    <>
      <GroupHeading group={group} isCollapsed={isCollapsed} onBack={onBack} backRef={backRef} />
      <ul className="shell-nav-list">
        {group.destinations.map((destination) => (
          <li key={destination.to}>
            <NavItem label={destination.label} icon={destinationGlyphs.get(destination.to) ?? <ProfileOutlined />}
              isCollapsed={isCollapsed} action={{
                kind: 'link', to: destinationHref({ row: group, destination, location }),
                current: selected === destination.to, onNavigate,
              }} />
          </li>
        ))}
      </ul>
    </>
  );
}

function GroupHeading({ group, isCollapsed, onBack, backRef }: {
  readonly group: NavGroup;
  readonly isCollapsed: boolean;
  readonly onBack: () => void;
  readonly backRef: Ref<HTMLButtonElement>;
}) {
  const id = useId();
  const description = badgeDescription(group);
  const collapsedDescription = isCollapsed ? description : undefined;

  return (
    <div className="shell-nav-group-heading">
      <Button ref={backRef} type="text" htmlType="button" className="shell-nav-back" aria-label="返回主导航"
        aria-describedby={collapsedDescription === undefined ? undefined : id}
        title={isCollapsed ? '返回主导航' : undefined} onClick={onBack}>
        <LeftOutlined aria-hidden="true" />
        <span className="shell-nav-copy">返回主导航</span>
      </Button>
      {isCollapsed ? null : (
        <Typography.Title level={2} className="shell-nav-group-name"
          {...(description === undefined ? {} : { title: description, 'aria-label': `${group.label}，${description}` })}>
          <span className="shell-nav-icon" aria-hidden="true">{navGlyph(group.to)}</span>
          <NavItemText label={group.label} row={group} isGroup={false} />
        </Typography.Title>
      )}
      {collapsedDescription === undefined ? null : <span id={id} hidden>{collapsedDescription}</span>}
    </div>
  );
}

function hasDestinations(row: NavRow): row is NavGroup {
  return row.destinations !== undefined;
}

const destinationGlyphs = new Map<string, ReactNode>([
  ['/today', <UnorderedListOutlined />],
  [todayArrivalsPath, <CarryOutOutlined />],
  ['/today?group=schedule', <CalendarOutlined />],
  [schedulePath, <CalendarOutlined />],
  ['/progress/development', <ApartmentOutlined />],
  [currentProgressPath, <BarsOutlined />],
  ['/dashboard', <AlertOutlined />],
  ['/dashboard?view=suppliers', <ShopOutlined />],
  ['/dashboard?view=buyers', <IdcardOutlined />],
  [`${schedulePath}?lens=risk`, <ClockCircleOutlined />],
  ['/dashboard?view=meeting', <TeamOutlined />],
  ['/reports', <FileTextOutlined />],
  ['/imports', <ImportOutlined />],
  ['/master', <TagsOutlined />],
  ['/master?tab=multi', <BarsOutlined />],
  ['/master?tab=owner-map', <UserSwitchOutlined />],
  ['/master?tab=factory-link', <ShopOutlined />],
  ['/master?tab=factory-link&scope=active', <LinkOutlined />],
  ['/master?tab=factory-link&scope=historical', <HistoryOutlined />],
]);

type NavAction =
  | { readonly kind: 'group'; readonly current: boolean; readonly parentRef: Ref<HTMLButtonElement>; readonly select: () => void }
  | { readonly kind: 'link'; readonly current: boolean; readonly to: string; readonly onNavigate: (() => void) | undefined };

function NavItem({ label, icon, row, isCollapsed, action }: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly row?: NavRow;
  readonly isCollapsed: boolean;
  readonly action: NavAction;
}) {
  const id = useId();
  const description = badgeDescription(row);
  const properties = { className: 'shell-nav-item', 'aria-label': label, 'aria-describedby': description === undefined ? undefined : id };
  const content = [
    <span key="icon" className="shell-nav-icon" aria-hidden="true">{icon}</span>,
    isCollapsed ? null : <NavItemText key="copy" label={label} row={row} isGroup={action.kind === 'group'} />,
    description === undefined ? null : <span key="description" id={id} hidden>{description}</span>,
  ];
  const hint = isCollapsed ? [label, description].filter(Boolean).join(' · ') : row?.todayBadge?.description;
  return (
    <NavItemHint hint={hint}>
      {action.kind === 'group' ? (
        <Button {...properties} type="text" htmlType="button" ref={action.parentRef} aria-current={action.current || undefined}
          onClick={action.select}>{content}</Button>
      ) : (
        <Link {...properties} to={action.to} draggable={false} aria-current={action.current ? 'page' : undefined}
          onClick={(event) => closeOnNavigate(event, action.onNavigate)}>{content}</Link>
      )}
    </NavItemHint>
  );
}

function NavItemText({ label, row, isGroup }: {
  readonly label: string;
  readonly row: NavRow | undefined;
  readonly isGroup: boolean;
}) {
  return (
    <>
      <span className="shell-nav-copy">
        <span className="shell-nav-name">{label}</span>
        {row?.todayBadge === undefined ? null : <span className="shell-nav-note">{row.todayBadge.label}</span>}
      </span>
      {row === undefined ? null : <NavItemBadge row={row} />}
      {isGroup ? <RightOutlined className="shell-nav-chevron" aria-hidden="true" /> : null}
    </>
  );
}

function NavItemBadge({ row }: { readonly row: NavRow }) {
  if (row.badge.kind === 'missing') return <span className="shell-nav-missing" aria-hidden="true">—</span>;
  if (row.badge.kind !== 'count') return null;
  const limit = row.todayBadge === undefined ? 99 : 999;
  return <span className="shell-nav-badge" aria-hidden="true">{row.badge.value > limit ? `${limit}+` : row.badge.value}</span>;
}

function NavItemHint({ hint, children }: { readonly hint: string | undefined; readonly children: ReactElement }) {
  const [isOpen, setOpen] = useState(false);
  useEffect(() => {
    if (!isOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [isOpen]);
  if (hint === undefined) return children;
  return (
    <Tooltip title={<span aria-hidden="true">{hint}</span>} placement="right" open={isOpen} onOpenChange={setOpen}
      trigger={['hover', 'focus']} destroyOnHidden>
      {children}
    </Tooltip>
  );
}

function badgeDescription(row: NavRow | undefined): string | undefined {
  if (row?.todayBadge !== undefined) return row.todayBadge.description;
  if (row?.badge.kind === 'count') return `${row.badge.value} 项待办`;
  if (row?.badge.kind === 'missing') return row.to === '/today' ? '需关注数量暂不可用' : '待办数量暂不可用';
  return undefined;
}

export function closeOnNavigate(event: MouseEvent<HTMLAnchorElement>, close: (() => void) | undefined): void {
  if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) close?.();
}
