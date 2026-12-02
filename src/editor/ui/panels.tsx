// The frame of a side panel: its heading, and the titled sections and labelled rows of the inspector.

import type { ReactNode } from "react";
import { HEADING } from "./buttons";
import { LABEL } from "./fields";

export function PanelHeader({ title }: { title: string }) {
  return <h2 className={`${HEADING} shrink-0 px-3.5 pt-3.5 pb-2`}>{title}</h2>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-[7px]">
      <h3 className={HEADING}>{title}</h3>
      {children}
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className={LABEL}>{label}</span>
      {children}
    </div>
  );
}
