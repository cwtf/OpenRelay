import type { Account, Community } from "../../shared/api";
import { CHAT_BADGE, normalizeAccount } from "./reddit";
import { belongsTo, deepQuery, identity, isThingId, ownerSelector } from "./votes";

/** Only Reddit's own account menu identifies the viewer. Never pick a post author. */
export function pageAccount(doc: Document): Account | null | undefined {
  const menus = doc.querySelectorAll(
    "#user-drawer-dropdown, #user-drawer-content, #header-user-dropdown, #header-bottom-right .user, shreddit-user-drawer",
  );
  const login = doc.querySelector("#login-button, #header-bottom-right .user .login-required, #login_login-main");
  if (login && !login.closest(ownerSelector) && login.getClientRects().length) return null;
  const names = new Map<string, string>();
  let icon: string | null = null;
  for (const menu of menus) {
    if (menu.closest(ownerSelector)) continue;
    const username = menu.getAttribute("username");
    if (username) names.set(username.toLowerCase(), username);
    icon ??= menu.querySelector("img")?.getAttribute("src") ?? null;
    for (const link of menu.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      const name = /^\/(?:user|u)\/([\w-]{3,20})\/?$/i.exec(link.pathname)?.[1];
      if (name && link.origin === location.origin) names.set(name.toLowerCase(), name);
    }
  }
  if (names.size !== 1) return undefined;
  const account = normalizeAccount({ data: {
    name: [...names.values()][0],
    icon_img: icon,
    inbox_count: doc.querySelector("#header-action-item-notifications-button-badge")?.getAttribute("initial-count"),
  } }, doc.querySelector(CHAT_BADGE)?.getAttribute("initial-count"));
  return account ? { ...account, fromPage: true } : undefined;
}

/** The native navigation can be lazy or truncated. Never infer membership from feed links. */
export function pageCommunities(doc: Document): Community[] {
  const found = new Map<string, Community>();
  for (const link of doc.querySelectorAll<HTMLAnchorElement>(
    '#communities_section a[href], #communities-section a[href], #communities_section_items a[href], #sr-header-area .drop-choices.srdrop a[href]',
  )) {
    if (link.closest(ownerSelector)) continue;
    const name = /^\/r\/(\w{2,21})\/?$/i.exec(link.pathname)?.[1];
    if (link.origin === location.origin && name && !/^(all|popular|friends|mod)$/i.test(name))
      found.set(name.toLowerCase(), { name, nsfw: false, subscribed: true });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function buttons(root: Element, selector: string) {
  return [...deepQuery(root, selector), ...(root.shadowRoot ? deepQuery(root.shadowRoot, selector) : [])]
    .filter((el): el is HTMLElement => el instanceof HTMLElement &&
      !el.matches(':disabled, [aria-disabled="true"]') && !el.closest('[hidden], [aria-hidden="true"]') &&
      el.getClientRects().length > 0);
}

function findToggle(doc: Document, key: string, join: boolean) {
  const matches: { button: HTMLElement; on: boolean }[] = [];
  const roots = doc.querySelectorAll(join ? "shreddit-join-button, shreddit-subreddit-header, .side .titlebox" : ownerSelector);
  for (const root of roots) {
    if (join) {
      const sub = root.getAttribute("subreddit-name") ?? root.getAttribute("name") ??
        root.querySelector(".redditname a")?.textContent?.trim();
      if (sub?.toLowerCase() !== key.toLowerCase()) continue;
    } else if (identity(root) !== key) continue;
    for (const button of buttons(root, join ? "button, .subscribe-button a" : "button, .save-button a, .unsave-button a")) {
      if (!join && !belongsTo(button, key)) continue;
      if (button.closest('[slot="text-body"], [slot="comment"], .usertext-body')) continue;
      const label = (button.getAttribute("aria-label") || button.textContent || "").trim().toLowerCase();
      const on = join ? /^(joined|leave|unsubscribe)$/.test(label) : /^unsave( post| comment)?$/.test(label);
      if (on || (join ? /^(join|subscribe)$/ : /^save( post| comment)?$/).test(label)) {
        const pressed = button.getAttribute("aria-pressed");
        if (pressed !== null && pressed !== "true" && pressed !== "false") continue;
        matches.push({ button, on: pressed === null ? on : pressed === "true" });
      }
    }
  }
  return matches.length && matches.every(match => match.button === matches[0]!.button)
    ? matches[0] : undefined;
}

export function pageMembership(doc: Document, sub: string) {
  return findToggle(doc, sub, true)?.on;
}

const pending = new Set<string>();
/** Only already-rendered controls, never a generic selector or a second click. */
export async function nativeToggle(doc: Document, op: string, args: Record<string, unknown>) {
  const join = op === "subscribe";
  if (!join && op !== "save" && op !== "unsave") return false;
  const key = join ? args.sr : args.id;
  if (typeof key !== "string" || (join ? !/^\w{2,21}$/.test(key) : !isThingId(key))) return false;
  const viewer = pageAccount(doc);
  if (!viewer || pending.has(key)) return false;
  const current = findToggle(doc, key, join);
  if (!current) return false;
  const wanted = join ? args.action === "sub" : op === "save";
  if (current.on === wanted) return true;
  pending.add(key);
  try {
    current.button.click();
    let matched = 0;
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (pageAccount(doc)?.name !== viewer.name) break;
      matched = findToggle(doc, key, join)?.on === wanted ? matched + 1 : 0;
      if (matched >= 5) return true;
    }
    throw new Error("Reddit hasn't confirmed this change. Check Original Reddit before trying again.");
  } finally {
    pending.delete(key);
  }
}
