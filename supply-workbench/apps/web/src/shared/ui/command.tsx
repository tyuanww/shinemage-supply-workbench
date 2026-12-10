// Adapted from shadcn/ui's MIT-licensed Command component.
import * as Dialog from '@radix-ui/react-dialog';
import { Command as CommandPrimitive } from 'cmdk';
import { Search, X } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import './command.css';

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
        <Dialog.Close className="sw-command-close" aria-label="关闭搜索"><X size={17} /></Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function CommandInput(props: ComponentProps<typeof CommandPrimitive.Input>) {
  return <div className="sw-command-input">
    <Search size={20} aria-hidden="true" />
    <CommandPrimitive.Input {...props} />
  </div>;
}

export const CommandList = CommandPrimitive.List;
export const CommandGroup = CommandPrimitive.Group;
export const CommandItem = CommandPrimitive.Item;
