import { useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Check, CircleUserRound, Package, ShoppingCart } from 'lucide-react';
import { CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList, CommandMenuKeys } from '../../shared/ui/command.js';
import type { RecordGroup, SearchLink } from './hits.js';
import { useRecordSearch } from './use-record-search.js';

type Props = { readonly open: boolean; readonly onClose: () => void; readonly onRestoreFocus: () => void };

export function RecordSearch(props: Props) {
  return <CommandDialog {...props}>
    <SearchRecords onClose={props.onClose} />
  </CommandDialog>;
}

function SearchRecords({ onClose }: Pick<Props, 'onClose'>) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const { state, retry } = useRecordSearch(query);
  const open = (href: string) => { void navigate(href); onClose(); };
  return <>
    <CommandInput ref={input} placeholder="搜索单号、品名、条码、编码或公司名称" value={query} onValueChange={setQuery} />
    <CommandList label="搜索结果">
      {state.kind === 'ready' && state.groups.map((group) => <ResultGroup key={group.key} group={group} open={open} />)}
      {state.kind === 'idle' && <div className="sw-command-status" role="status">输入至少 2 个字符开始搜索</div>}
      {state.kind === 'loading' && <div className="sw-command-status" role="status" aria-busy="true">正在搜索…</div>}
      {state.kind === 'ready' && state.groups.length === 0 && <div className="sw-command-status" role="status">没有找到匹配记录</div>}
      {state.kind === 'error' && <>
        <div className="sw-command-status" role="alert">搜索失败</div>
        <CommandItem value="retry" onSelect={() => { input.current?.focus(); retry(); }}>重试</CommandItem>
      </>}
    </CommandList>
    <CommandMenuKeys />
  </>;
}

const icons = { lines: ShoppingCart, products: Package, parties: CircleUserRound };

function ResultGroup({ group, open }: { readonly group: RecordGroup; readonly open: (href: string) => void }) {
  const Icon = icons[group.key];
  return <CommandGroup heading={group.title}>
    {group.items.flatMap((hit) => [
      <ResultLink key={hit.to} link={hit} open={open}>
        <Icon size={16} aria-hidden="true" /><RecordLabel label={hit.label} detail={hit.description} />
      </ResultLink>,
      ...(hit.actions ?? []).map((action) => <ResultLink key={action.to} link={action} open={open}
        name={hit.label + ' · ' + action.label}>
        <ShoppingCart size={16} aria-hidden="true" /><RecordLabel label={action.label} detail={hit.label} />
      </ResultLink>),
    ])}
    {group.more && <ResultLink link={group.more} open={open}>
      <ShoppingCart size={16} aria-hidden="true" /><RecordLabel label={group.more.label} />
    </ResultLink>}
  </CommandGroup>;
}

function RecordLabel({ label, detail }: { readonly label: string; readonly detail?: string }) {
  return <span className="sw-command-copy"><span className="sw-command-title" title={label}>{label}</span>
    {detail && <span className="sw-command-detail" title={detail}>{detail}</span>}</span>;
}

function ResultLink(props: { readonly link: SearchLink; readonly open: (href: string) => void;
  readonly name?: string; readonly children: ReactNode }) {
  const { link, open } = props;
  return <CommandItem asChild value={link.to} onSelect={() => open(link.to)}>
    <a href={link.to} tabIndex={-1} aria-label={props.name}
      onClickCapture={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) event.stopPropagation();
        else event.preventDefault();
      }}>{props.children}<Check className="sw-command-indicator" size={16} aria-hidden="true" /></a>
  </CommandItem>;
}
