// shadcn/ui Vega Command and Dashboardblocks Record Search, adapted to the shell's focus handling.
import * as Dialog from '@radix-ui/react-dialog';
import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import './command.css';

export function CommandMenuTrigger({ label, shortcut, onOpen }: {
  readonly label: string; readonly shortcut: string; readonly onOpen: () => void;
}) {
  return <button type="button" className="sw-command-trigger" aria-label={label} aria-keyshortcuts={shortcut}
    aria-haspopup="dialog" onClick={onOpen}>
    <span className="sw-command-trigger-face"><Search size={16} aria-hidden="true" /><span>{label}</span></span>
  </button>;
}

export function CommandDialog(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onRestoreFocus: () => void;
  readonly children: ReactNode;
}) {
  return <Dialog.Root open={props.open} onOpenChange={(open) => { if (!open) props.onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="sw-command-overlay" />
      <Dialog.Content className="sw-command-dialog" aria-modal="true" aria-describedby={undefined}
        onCloseAutoFocus={(event) => { event.preventDefault(); props.onRestoreFocus(); }}>
        <Dialog.Title className="sw-command-sr">搜索</Dialog.Title>
        <CommandPrimitive label="搜索业务记录" shouldFilter={false} vimBindings={false}>
          {props.children}
        </CommandPrimitive>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function CommandInput(props: ComponentProps<typeof CommandPrimitive.Input>) {
  return <div className="sw-command-input-wrap">
    <div className="sw-command-input-group">
      <span className="sw-command-input-addon"><Search size={16} aria-hidden="true" /></span>
      <CommandPrimitive.Input {...props} />
    </div>
  </div>;
}

export function CommandMenuKeys() {
  return <footer className="sw-command-keys" aria-hidden="true">
    <span><kbd>↑</kbd><kbd>↓</kbd>选择</span><span><kbd>↵</kbd>打开</span><span><kbd>Esc</kbd>关闭</span>
  </footer>;
}

export const CommandList = CommandPrimitive.List;
export const CommandGroup = CommandPrimitive.Group;
export const CommandItem = CommandPrimitive.Item;
