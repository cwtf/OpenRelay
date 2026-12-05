// Shared pieces for the account screens, after Relay's layouts: a top app bar
// whose title opens a section picker, a bottom app bar of icon-over-label
// buttons with an optional FAB, per-row action strips, and filled text fields.

import {
  Fragment,
  isValidElement,
  useEffect,
  useRef,
  type ReactElement,
  type Ref,
  type ReactNode,
} from "react";
import { exitToSite, offlineMode } from "../../extension/bridge";
import { readerHost } from "../../hosts/reader";
import { useNav, usePane } from "../app/nav";
import { runAction, site } from "../lib/api";
import { markDeleted } from "../lib/deleted";
import { toast } from "../lib/platform";
import { Icon, type IconName } from "./Icon";
import { Sheet, SheetItem } from "./Sheet";

export const ScreenHeader = ({
  title,
  subtitle,
  onTitle,
  actions,
}: {
  title: string;
  subtitle?: string | undefined;
  /** Tapping the title opens the section picker, as in Relay. */
  onTitle?: (() => void) | undefined;
  actions?: ReactNode;
}) => {
  const nav = useNav();
  const heading = (
    <>
      <span className="name">{title}</span>
      {subtitle ? (
        <span className="sub">
          {subtitle}
          {onTitle ? <Icon name="chevronDown" size={16} /> : null}
        </span>
      ) : null}
    </>
  );
  return (
    <header className="appbar is-static is-raised">
      <button
        type="button"
        className="icon-btn"
        data-ripple
        aria-label="Back"
        onClick={nav.back}
      >
        <Icon name="back" />
      </button>
      {onTitle ? (
        <button
          type="button"
          className="appbar-title"
          data-ripple
          onClick={onTitle}
          aria-label={`${title}${subtitle ? `, ${subtitle}` : ""}. Change section`}
        >
          {heading}
        </button>
      ) : (
        <div className="appbar-title">{heading}</div>
      )}
      {actions}
    </header>
  );
};

export type BarAction = {
  icon: IconName;
  label: string;
  onClick: () => void;
  disabled?: boolean | undefined;
  /** The button's full name, when the label is a short form of it. */
  title?: string | undefined;
  /** A toggle: shown highlighted while on. */
  pressed?: boolean | undefined;
  /** A count shown on the button; 0 or absent shows none. */
  badge?: number | undefined;
};

/** Leave the reader for the site's own page, or offline, try loading the site. */
const leadAction = (): BarAction =>
  offlineMode
    ? {
        icon: "globe",
        label: "Try Reddit",
        onClick: () => {
          const host = readerHost();
          if (host.leaveOffline) host.leaveOffline();
          else window.location.assign("https://www.reddit.com/");
        },
      }
    : {
        icon: "external",
        label: "Original",
        title: `Original ${site.name}`,
        onClick: exitToSite,
      };

const BarButton = ({ action }: { action: BarAction }) => (
  <button
    type="button"
    className={`bar-btn${action.pressed ? " is-selected" : ""}`}
    data-ripple
    disabled={action.disabled}
    title={action.title}
    aria-label={action.title}
    aria-pressed={action.pressed}
    onClick={action.onClick}
  >
    <Icon name={action.icon} />
    <span>{action.label}</span>
    {action.badge ? (
      <span className="bar-badge" aria-hidden>
        {action.badge > 99 ? "99+" : action.badge}
      </span>
    ) : null}
  </button>
);

/**
 * Relay's bottom app bar: evenly spaced icon-over-label buttons. Every screen
 * has one, led by "Original" (back to the site's own page). In the dual-pane
 * layout only the list side leads with it, so it shows once; the post screen
 * leaves it out everywhere (`original={false}`).
 */
export const BottomBar = ({
  actions,
  fab,
  fabIndex = actions.length,
  original = true,
}: {
  /** Buttons, or a ready-made element (such as the feed's sort menu). */
  actions: (BarAction | ReactElement)[];
  fab?: BarAction | undefined;
  fabIndex?: number;
  original?: boolean;
}) => {
  const pane = usePane();
  const lead = original && pane !== "detail" ? leadAction() : null;
  const items: ReactNode[] = [lead, ...actions].map((action, index) =>
    action === null ? null : isValidElement(action) ? (
      <Fragment key={action.key ?? index}>{action}</Fragment>
    ) : (
      <BarButton key={(action as BarAction).label} action={action as BarAction} />
    ),
  );
  if (fab)
    items.splice(
      fabIndex + 1,
      0,
      <button
        key="fab"
        type="button"
        className="fab"
        data-ripple
        aria-label={fab.label}
        title={fab.label}
        disabled={fab.disabled}
        onClick={fab.onClick}
      >
        <Icon name={fab.icon} />
      </button>,
    );
  return (
    <nav className="bottom-bar" aria-label="Actions">
      {items}
    </nav>
  );
};

/** The row of swipe actions Relay reveals on a list item. */
export const ActionStrip = ({ actions }: { actions: BarAction[] }) => (
  <div className="action-strip" onClick={(event) => event.stopPropagation()}>
    {actions.map((action) => (
      <button
        key={action.label}
        type="button"
        className="strip-btn"
        data-ripple
        disabled={action.disabled}
        onClick={action.onClick}
      >
        <Icon name={action.icon} size={20} />
        <span>{action.label}</span>
      </button>
    ))}
  </div>
);

/** Loading, error, empty and paging states; pages load as the end scrolls in. */
export const ListFooter = ({
  status,
  error,
  count,
  hasMore,
  onMore,
  onRetry,
  empty,
}: {
  status: "loading" | "idle" | "more" | "error";
  error: string;
  count: number;
  hasMore: boolean;
  onMore: () => void;
  onRetry: () => void;
  empty: string;
}) => {
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || status !== "idle") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onMore();
      },
      { rootMargin: "600px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, status, onMore]);

  if (status === "loading")
    return (
      <div className="feed-end">
        <div className="spinner" />
      </div>
    );
  if (status === "error")
    return (
      <div className="feed-state">
        <strong>Couldn’t load this list</strong>
        <span>{error}</span>
        <button type="button" className="btn is-tonal" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  if (!count)
    return (
      <div className="feed-state">
        <span>{empty}</span>
      </div>
    );
  return (
    <div className="feed-end" ref={sentinel}>
      {status === "more" ? <div className="spinner" /> : hasMore ? null : "That’s everything"}
    </div>
  );
};

/** Relay's filled text field: 12px corners, a leading icon and a label. */
export const Field = ({
  icon,
  label,
  value,
  onChange,
  multiline,
  max,
  autoFocus,
  type = "text",
  prefix,
  inputRef,
}: {
  icon?: IconName;
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  max?: number;
  autoFocus?: boolean;
  type?: "text" | "url";
  prefix?: string;
  /** The multiline field's textarea, to insert at its cursor. */
  inputRef?: Ref<HTMLTextAreaElement>;
}) => (
  <label className={`field${multiline ? " is-multiline" : ""}`}>
    {icon ? <Icon name={icon} size={20} /> : null}
    <span className="field-body">
      <span className="field-label">{label}</span>
      <span className="field-input">
        {prefix ? <span className="field-prefix">{prefix}</span> : null}
        {multiline ? (
          <textarea
            ref={inputRef}
            value={value}
            maxLength={max}
            autoFocus={autoFocus}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <input
            type={type}
            value={value}
            maxLength={max}
            autoFocus={autoFocus}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={type !== "url" && !prefix}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
      </span>
    </span>
    {max ? (
      <span className="field-count">
        {value.length}/{max}
      </span>
    ) : null}
  </label>
);

export type Choice<T extends string> = { value: T; label: string; icon: IconName };

/** A sheet listing Relay's menu entries (sections, sorts, filters). */
export const ChoiceSheet = <T extends string>({
  title,
  choices,
  selected,
  onPick,
  onClosed,
}: {
  title: string;
  choices: Choice<T>[];
  selected: T;
  onPick: (value: T) => void;
  onClosed: () => void;
}) => (
  <Sheet title={title} onClosed={onClosed}>
    {(close) =>
      choices.map((choice) => (
        <SheetItem
          key={choice.value}
          icon={choice.icon}
          label={choice.label}
          selected={choice.value === selected}
          onClick={() => {
            onPick(choice.value);
            close();
          }}
        />
      ))
    }
  </Sheet>
);

/** Ask before an action that cannot be undone from the reader. */
export const ConfirmSheet = ({
  title,
  message,
  confirm,
  onConfirm,
  onClosed,
}: {
  title: string;
  message: string;
  confirm: string;
  onConfirm: () => void;
  onClosed: () => void;
}) => (
  <Sheet title={title} onClosed={onClosed}>
    {(close) => (
      <div className="composer">
        <p style={{ margin: 0, color: "var(--text-2)" }}>{message}</p>
        <div className="row-actions">
          <span className="grow" />
          <button type="button" className="btn is-text" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onConfirm();
              close();
            }}
          >
            {confirm}
          </button>
        </div>
      </div>
    )}
  </Sheet>
);

/**
 * Relay's "Delete..." dialog for your own post or comment. Like Relay, it
 * waits for Reddit to confirm before the item disappears.
 */
export const DeleteSheet = ({
  id,
  onDeleted,
  onClosed,
}: {
  id: string;
  onDeleted?: (() => void) | undefined;
  onClosed: () => void;
}) => {
  const kind = id.startsWith("t3_") ? "post" : "comment";
  return (
    <ConfirmSheet
      title={`Delete ${kind}?`}
      message={`Are you sure you want to delete this ${kind}?`}
      confirm="Delete"
      onConfirm={() =>
        void runAction("del", { id })
          .then(() => {
            markDeleted(id);
            toast(kind === "post" ? "Post deleted" : "Comment deleted");
            onDeleted?.();
          })
          .catch((error: unknown) =>
            toast(error instanceof Error ? error.message : "Delete failed"),
          )
      }
      onClosed={onClosed}
    />
  );
};

/** Relay's "Mod" swipe action: moderate one post or comment. */
export const ModActionsSheet = ({
  id,
  onClosed,
}: {
  id: string;
  onClosed: () => void;
}) => {
  const act = (op: string, args: Record<string, unknown>, done: string) =>
    runAction(op, { id, ...args })
      .then(() => toast(done))
      .catch((error: unknown) =>
        toast(error instanceof Error ? error.message : `${site.name} could not do that.`),
      );
  return (
    <Sheet title="Moderate" onClosed={onClosed}>
      {(close) => (
        <>
          <SheetItem icon="check" label="Approve" onClick={() => { close(); void act("approve", {}, "Approved"); }} />
          <SheetItem icon="removeCircle" label="Remove" onClick={() => { close(); void act("remove", { spam: false }, "Removed"); }} />
          <SheetItem icon="spam" label="Remove as spam" onClick={() => { close(); void act("remove", { spam: true }, "Removed as spam"); }} />
          <SheetItem icon="flag" label="Ignore reports" onClick={() => { close(); void act("ignore_reports", {}, "Reports ignored"); }} />
        </>
      )}
    </Sheet>
  );
};
