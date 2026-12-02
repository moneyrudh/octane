// The frame of a side panel: its title bar, and the titled sections and labelled rows of the inspector.

import type { ReactNode } from "react";
import { LABEL } from "./fields";

export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-8 shrink-0 items-center justify-between pr-1 pl-3">
      <h2 className="text-[11px] font-medium tracking-wider text-faint uppercase">{title}</h2>
      {children}
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-3 pt-2.5 pb-3">
      <h3 className="mb-2 text-[11px] font-medium tracking-wider text-faint uppercase">{title}</h3>
      <div className="flex flex-col gap-1.5">{children}</div>
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className={LABEL}>{label}</span>
      {children}
    </div>
  );
}
