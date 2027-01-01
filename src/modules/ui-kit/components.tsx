import type { ReactNode } from 'react';

type IconName = 'book' | 'globe' | 'plus' | 'info' | 'alert' | 'eye' | 'download' | 'spark';

const PATHS: Record<IconName, ReactNode> = {
  book: <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5zM19 19v2H6" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3l10 18H2L12 3z" />
      <path d="M12 10v5M12 18h.01" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  download: <path d="M12 3v13M6 11l6 6 6-6M4 21h16" />,
  spark: <path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />,
};

export function Icon({ name, large }: { name: IconName; large?: boolean }) {
  return (
    <svg className={large ? 'ico lg' : 'ico'} viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

export type NavItem = { href: string; label: string; icon: IconName; on?: boolean };

/** The app's frame: top bar (brand, navigation, the language shown), an optional step rail, the page, and the phone's bottom bar. */
export function AppShell(props: {
  brand: string;
  nav: NavItem[];
  navLabel: string;
  langName: string;
  rail?: { label: string; steps: string[]; current: number };
  children: ReactNode;
}) {
  const { brand, nav, navLabel, langName, rail, children } = props;
  const links = (items: NavItem[]) =>
    items.map((n) => (
      <a key={n.href} href={n.href} className={n.on ? 'on' : undefined} aria-current={n.on ? 'page' : undefined}>
        <Icon name={n.icon} />
        <span>{n.label}</span>
      </a>
    ));
  return (
    <>
      <div className="topbar">
        <span className="logo">
          <span className="mark">
            <Icon name="book" />
          </span>
          {brand}
        </span>
        {nav.length > 0 && <nav className="topnav" aria-label={navLabel}>{links(nav)}</nav>}
        <span className="grow" />
        <span className="pill lang">
          <Icon name="globe" />
          <span>{langName}</span>
        </span>
      </div>
      {rail && (
        <ol className="rail" aria-label={rail.label}>
          {rail.steps.map((label, i) => (
            <li key={label} className={i + 1 < rail.current ? 'done' : i + 1 === rail.current ? 'now' : undefined}>
              <span className="dot">
                <b className="ltr">{i + 1}</b>
              </span>
              <span className="lbl">{label}</span>
            </li>
          ))}
        </ol>
      )}
      <main className="page">{children}</main>
      {nav.length > 0 && <nav className="bottomnav" aria-label={navLabel}>{links(nav)}</nav>}
    </>
  );
}

const NOTICE_LOOK = {
  info: { className: 'notice', icon: 'info' },
  warn: { className: 'notice warn', icon: 'alert' },
  err: { className: 'notice err', icon: 'alert' },
} as const;

/** `err` is a final outcome (nothing to retry); `warn` is a message to act on or try again. */
export function Notice(props: { tone?: 'info' | 'warn' | 'err'; title: string; children?: ReactNode; marker?: string }) {
  const { tone, title, children, marker } = props;
  const look = NOTICE_LOOK[tone ?? 'info'];
  return (
    <div className={look.className} role="status" data-notice={marker}>
      <Icon name={look.icon} />
      <div>
        <b>{title}</b>
        <span>{children}</span>
      </div>
    </div>
  );
}

/** A message about a field that needs putting right, drawn by that field (`data-error` names it) in the danger colour. */
export function FieldError({ field, children }: { field: string; children: ReactNode }) {
  return (
    <span className="msg err" data-error={field}>
      <Icon name="alert" />
      <span>{children}</span>
    </span>
  );
}

/** A labelled control; `error` is what to put right, drawn under it (`errorFor` names the field for the page's checks). */
export function Field(props: { label: string; hint?: string; error?: string; errorFor?: string; children: ReactNode }) {
  return (
    <label className={props.error ? 'field err' : 'field'}>
      <span className="lab">{props.label}</span>
      {props.children}
      {props.hint && <span className="hint-t">{props.hint}</span>}
      {props.error && <FieldError field={props.errorFor ?? ''}>{props.error}</FieldError>}
    </label>
  );
}

/** A large choice: a real radio button, drawn as a tile. */
export function Tile(props: { name: string; value: string; label: string; checked: boolean; onChange: () => void }) {
  return (
    <label className="tile">
      <input
        className="sr"
        type="radio"
        name={props.name}
        value={props.value}
        checked={props.checked}
        onChange={props.onChange}
      />
      <Icon name="book" />
      <b>{props.label}</b>
    </label>
  );
}

export function Check(props: {
  name: string;
  value?: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="check">
      <input type="checkbox" name={props.name} value={props.value} checked={props.checked} onChange={props.onChange} />
      <span>
        {props.label}
        {props.hint && (
          <span className="small soft">
            <br />
            {props.hint}
          </span>
        )}
      </span>
    </label>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return (
    <div className="hint">
      <Icon name="info" />
      <span>{children}</span>
    </div>
  );
}

export function Button(props: {
  children: ReactNode;
  kind?: 'primary' | 'ghost';
  goto: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className={props.kind === 'ghost' ? 'btn ghost' : 'btn'} data-go={props.goto} onClick={props.onClick}>
      {props.children}
    </button>
  );
}
