// The editor's icons, drawn by hand on a 16 x 16 grid as outlines that take the color of
// the text around them.

import type { ReactNode } from "react";

function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

interface IconProps {
  size?: number;
}

export const Logo = ({ size = 16 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
    <path d="M8 1.5 13.6 4.75v6.5L8 14.5 2.4 11.25v-6.5z" className="fill-accent" />
  </svg>
);

export const CursorIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 2.5l9 4.2-3.9 1.3-1.3 3.9z" />
  </Icon>
);

export const MoveIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 2v12M2 8h12M6.2 3.8 8 2l1.8 1.8M6.2 12.2 8 14l1.8-1.8M3.8 6.2 2 8l1.8 1.8M12.2 6.2 14 8l-1.8 1.8" />
  </Icon>
);

export const RotateIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12.6 8.6a4.7 4.7 0 1 1-1.3-3.8" />
    <path d="M11.6 2.2v2.9H8.7" />
  </Icon>
);

export const ScaleIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.5 9.5h4v4h-4z" />
    <path d="M2.5 6.5v-4h11v11h-4" />
    <path d="M8 8l3.4-3.4M8.8 4.5h2.7v2.7" />
  </Icon>
);

export const UndoIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5.5 3.5l-3 3 3 3" />
    <path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7" />
  </Icon>
);

export const RedoIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10.5 3.5l3 3-3 3" />
    <path d="M13.5 6.5h-7a3.5 3.5 0 0 0 0 7H9" />
  </Icon>
);

export const PlusIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);

export const CloseIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);

export const MoreIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="1.8" />
  </Icon>
);

export const EyeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M1.5 8S3.9 3.5 8 3.5 14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
    <circle cx="8" cy="8" r="1.9" />
  </Icon>
);

export const EyeOffIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2 6.5c1.2 1.8 3.3 3.2 6 3.2s4.8-1.4 6-3.2M8 9.7v2.1M4.4 8.7l-1.2 1.8M11.6 8.7l1.2 1.8" />
  </Icon>
);

export const ChevronRight = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6 4l4 4-4 4" />
  </Icon>
);

export const ChevronDown = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 6l4 4 4-4" />
  </Icon>
);

export const BoxIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 1.8l5.5 3v6.4L8 14.2l-5.5-3V4.8z" />
    <path d="M2.5 4.8 8 7.9l5.5-3.1M8 7.9v6.3" />
  </Icon>
);

export const SphereIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="5.7" />
    <ellipse cx="8" cy="8" rx="5.7" ry="2.2" />
  </Icon>
);

export const CylinderIcon = (props: IconProps) => (
  <Icon {...props}>
    <ellipse cx="8" cy="4" rx="4.5" ry="1.8" />
    <path d="M3.5 4v8c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8V4" />
  </Icon>
);

export const ConeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 11.8 8 2l4.5 9.8" />
    <ellipse cx="8" cy="11.8" rx="4.5" ry="1.7" />
  </Icon>
);

export const TorusIcon = (props: IconProps) => (
  <Icon {...props}>
    <ellipse cx="8" cy="8" rx="6" ry="3.8" />
    <ellipse cx="8" cy="7.3" rx="2.4" ry="1" />
  </Icon>
);

export const PlaneIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M1.8 10.8 5.3 5.2h8.9l-3.5 5.6z" />
  </Icon>
);

export const SunIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="2.6" />
    <path d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" />
  </Icon>
);

export const BulbIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6 10.3a4 4 0 1 1 4 0v1.2H6z" />
    <path d="M6.7 13.7h2.6" />
  </Icon>
);

export const EmptyIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 8.5V2.5M8 8.5l-5 3M8 8.5l5 3" />
  </Icon>
);

export const ModelIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 1.8l5.5 4L8 14.2 2.5 5.8z" />
    <path d="M2.5 5.8h11M8 1.8 5.8 5.8 8 14.2l2.2-8.4z" />
  </Icon>
);

export const MagnetIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 2.5V8a4 4 0 0 0 8 0V2.5H9.5V8a1.5 1.5 0 0 1-3 0V2.5z" />
    <path d="M4 5h2.5M9.5 5H12" />
  </Icon>
);

export const GlobeIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="5.7" />
    <path d="M2.3 8h11.4" />
    <ellipse cx="8" cy="8" rx="2.4" ry="5.7" />
  </Icon>
);

export const ImportIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 2.5v7.5M5 7l3 3 3-3M2.5 11v2.5h11V11" />
  </Icon>
);

export const TrashIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />
  </Icon>
);
