import { ChevronDown } from 'lucide-react';
import type { ComponentPropsWithoutRef } from 'react';
import './filter-select.css';

export function FilterSelect(props: ComponentPropsWithoutRef<'select'>) {
  return <span className="workbench-filter-select">
    <select {...props} />
    <ChevronDown size={16} aria-hidden="true" />
  </span>;
}
