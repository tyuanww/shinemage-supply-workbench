import { Layout } from 'antd';
import { Outlet } from 'react-router';
import { RecordSearch } from '../features/search/record-search.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  closeDrawer,
  initialFrame,
  shellChrome,
  syncFrame,
  toggleFrame,
  useShellViewport,
  type ShellChrome,
  type ShellView,
  type ViewportSnapshot,
} from '../features/shell/index.js';
import { matchesShortcut, searchShortcut, type Shortcut } from '../shared/hooks/shortcuts.js';
import { bg } from '../theme/tokens.js';
import { ShellSidebar, ShellTop, type MenuButton } from './shell-frame.js';
import { WorkspaceBreadcrumb } from './workspace-breadcrumb.js';
import { LineDetailNavigationProvider } from '../pages/lines/detail/desk-navigation.js';
import { SearchDialogFocus, useCanRestoreEntryFocus } from '../shared/hooks/browser-entry-history.js';

export function Shell(props: {
  readonly view: ShellView & { readonly userId: string };
}) {
  const viewport = useShellViewport();
  const [frame, setFrame] = useState(() => initialFrame(viewport));
  const search = useShellSearch();
  const synced = syncFrame({ frame, snapshot: viewport });
  if (synced !== frame) setFrame(synced);
  return (
    <Layout style={{ minHeight: '100vh', background: bg.page }}>
      <SearchDialogFocus value={search.focus}>
        <ShellColumns
          view={props.view}
          viewport={viewport}
          chrome={shellChrome(synced)}
          onToggle={() => setFrame(toggleFrame)}
          onClose={() => setFrame(closeDrawer)}
          onSearch={search.open}
        />
      </SearchDialogFocus>
      <RecordSearch open={search.isOpen} onClose={search.close} onRestoreFocus={search.restore} />
    </Layout>
  );
}

function useShellSearch() {
  const [search, setSearch] = useState<'open' | 'closing' | 'closed'>('closed');
  const searchOpener = useRef<Element | null>(null);
  const entryFocus = useCanRestoreEntryFocus();
  // Radix restores focus after unmount. Back may already have committed another history entry.
  const latestEntryFocus = useRef(entryFocus);
  useLayoutEffect(() => { latestEntryFocus.current = entryFocus; }, [entryFocus]);
  const [searchReturn, setSearchReturn] = useState<{ readonly target: Element | null; readonly entry: typeof entryFocus } | null>(null);
  const openSearch = useCallback(() => {
    if (search !== 'closed') return;
    searchOpener.current = document.activeElement;
    setSearchReturn(null);
    setSearch('open');
  }, [search]);
  useSearchShortcut(openSearch);
  function restore() {
    const opener = searchOpener.current;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    setSearchReturn({ target: document.activeElement === opener ? opener : null, entry: latestEntryFocus.current });
    setSearch(current => current === 'closing' ? 'closed' : current);
  }
  return {
    isOpen: search === 'open', open: openSearch, close: () => setSearch('closing'), restore,
    focus: { isBlocking: search !== 'closed', returnTarget: searchReturn?.entry === entryFocus ? searchReturn.target : null },
  };
}

function ShellColumns(input: {
  readonly view: ShellView;
  readonly viewport: ViewportSnapshot;
  readonly chrome: ShellChrome;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly onSearch: () => void;
}) {
  const isBreadcrumbInHeader = input.chrome.kind === 'sider';
  const brandTo = input.view.nav.some(({ to }) => to === '/home') ? '/home' : '/';
  return (
    <LineDetailNavigationProvider>
      <ShellSidebar chrome={input.chrome} nav={input.view.nav} account={input.view.account} brandTo={brandTo}
        onToggle={input.onToggle} onClose={input.onClose} />
      <Layout style={{ background: bg.page }}>
        <ShellTop
          brandTo={brandTo}
          onSearch={input.onSearch}
          contentInset={input.viewport.contentInset}
          menuButton={menuButtonOf(input)}
          startContent={isBreadcrumbInHeader ? <WorkspaceBreadcrumb rows={input.view.nav} inline /> : null}
        />
        <Layout.Content style={{ margin: input.viewport.contentInset, isolation: 'isolate' }}>
          {isBreadcrumbInHeader ? null : <WorkspaceBreadcrumb rows={input.view.nav} />}
          <Outlet context={input.view} />
        </Layout.Content>
      </Layout>
    </LineDetailNavigationProvider>
  );
}

function menuButtonOf(input: { readonly chrome: ShellChrome; readonly onToggle: () => void }): MenuButton | null {
  if (input.chrome.kind !== 'drawer') return null;
  return {
    toggleName: input.chrome.toggleName,
    hitPx: input.chrome.hitPx,
    isOpen: input.chrome.isOpen,
    onToggle: input.onToggle,
  };
}

function useSearchShortcut(openSearch: () => void): void {
  useEffect(() => {
    const shortcut: Shortcut = searchShortcut(openSearch);
    const onKey = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, shortcut)) return;
      event.preventDefault();
      shortcut.run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);
}
