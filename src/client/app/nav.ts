import { createContext, useContext, type ReactNode } from 'react';
import type { FeedSort, PostSummary } from '../../shared/api';
import type { SavedMedia } from '../lib/savedMedia';

export type ViewerItem = (
  | { kind: 'image'; url: string; width?: number; height?: number }
  | {
      kind: 'video';
      mp4?: string;
      hls?: string;
      poster?: string;
      width: number;
      height: number;
      isGif: boolean;
    }
) & {
  /** The GIF or image the viewer can save for replies. */
  save?: SavedMedia;
};

export type ViewerSpec = {
  items: ViewerItem[];
  index: number;
  title?: string;
  permalink?: string;
  sourceUrl?: string;
  origin?: DOMRect | null;
};

export type SheetRenderer = (close: () => void) => ReactNode;

export type Session = {
  home: string;
  username: string | null;
  loggedIn: boolean;
  featured: string[];
  defaultSort: FeedSort;
};

export type Nav = {
  session: Session;
  /** Community currently shown in the base feed. */
  current: string;
  /** `focus` (a `t1_` id) opens that comment's context and scrolls to it. */
  openPost: (post: PostSummary | string, focus?: string) => void;
  /** Opens a community over the current screen; back returns to it. */
  openCommunity: (name: string) => void;
  /** Shows another community in the feed on top, in place (the title sheet). */
  switchCommunity: (name: string) => void;
  personalize: () => void;
  openSearch: () => void;
  /** Account screens, after Relay's drawer destinations. */
  openProfile: (user: string) => void;
  /** Searching a profile's comments, from its header's search icon. */
  openProfileSearch: (user: string) => void;
  openInbox: () => void;
  /** Searching the inbox, from its header's search icon. */
  openInboxSearch: () => void;
  openModerator: () => void;
  openFriends: () => void;
  /** Posts saved for offline reading. */
  openOffline: () => void;
  /** GIFs and images saved for replies. */
  openSavedMedia: () => void;
  /** That list as plain text, one item per line. */
  openSavedMediaText: () => void;
  /** Muted communities (Settings), and the list as plain text. */
  openMuted: () => void;
  openMutedText: () => void;
  /** Settings → Sync across devices, and connecting GitHub from it. */
  openSync: () => void;
  openSyncGitHub: () => void;
  openSubmit: (sub?: string, kind?: "self" | "link") => void;
  openCompose: (draft?: { to?: string; subject?: string }) => void;
  back: () => void;
  openLink: (href: string) => void;
  openMedia: (spec: ViewerSpec) => void;
  openSheet: (render: SheetRenderer) => void;
  openDrawer: () => void;
  openSettings: () => void;
};

export const NavContext = createContext<Nav | null>(null);

/**
 * Where a screen is shown: full screen, or in the dual-pane layout's left
 * (list) or right (detail) pane.
 */
export type Pane = 'screen' | 'list' | 'detail';

export const PaneContext = createContext<Pane>('screen');

export const usePane = (): Pane => useContext(PaneContext);

export const useNav = (): Nav => {
  const nav = useContext(NavContext);
  if (!nav) throw new Error('useNav must be used inside NavContext');
  return nav;
};
