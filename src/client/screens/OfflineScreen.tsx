import { useNav } from "../app/nav";
import { usePrefs } from "../app/prefs";
import { Icon } from "../components/Icon";
import { PostCard } from "../components/PostCard";
import { BottomBar, ConfirmSheet, ScreenHeader } from "../components/Relay";
import { plural } from "../lib/format";
import {
  removeFromOffline,
  useOfflineCards,
  useOfflineEntries,
} from "../lib/offline";

/**
 * Posts saved for offline reading, newest first. Opened without Reddit
 * (`base`), it is the first screen, in place of the feed.
 */
export const OfflineScreen = ({ base = false }: { base?: boolean }) => {
  const nav = useNav();
  const { prefs } = usePrefs();
  const entries = useOfflineEntries();
  const cards = useOfflineCards(entries);
  const title = "Saved for offline";
  const subtitle = plural(entries.length, "post");
  const clear = {
    icon: "trash" as const,
    label: "Remove all",
    title: "Remove all offline posts",
    disabled: !entries.length,
    onClick: () =>
      nav.openSheet((onClosed) => (
        <ConfirmSheet
          title="Remove all offline posts?"
          message={`${subtitle} saved on this device will be removed.`}
          confirm="Remove all"
          onConfirm={() => void removeFromOffline("all")}
          onClosed={onClosed}
        />
      )),
  };

  return (
    <>
      {base ? (
        <header className="appbar is-static is-raised">
          <span className="icon-btn" aria-hidden />
          <div className="appbar-title">
            <span className="name">{title}</span>
            <span className="sub">{subtitle}</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            data-ripple
            aria-label="Settings"
            onClick={nav.openSettings}
          >
            <Icon name="tune" />
          </button>
        </header>
      ) : (
        <ScreenHeader title={title} subtitle={subtitle} />
      )}
      <div className="scroller">
        <div className="feed" data-layout={prefs.layout}>
          {entries.length ? (
            cards?.map((post) => (
              <PostCard
                key={post.id}
                post={post}
                layout={prefs.layout}
                showThumbnails={prefs.showThumbnails}
                showSub
                offlineTag={false}
              />
            ))
          ) : (
            <div className="feed-state">
              <div className="glyph">
                <Icon name="download" size={30} />
              </div>
              <strong>Nothing saved yet</strong>
              <span>
                Choose Save for offline in a post's menu, or Save feed for
                offline in the main menu, to read posts here without a
                connection.
              </span>
            </div>
          )}
        </div>
      </div>
      <BottomBar actions={[
        { icon: "star", label: "Saved media", title: "Saved GIFs and images", onClick: nav.openSavedMedia },
        clear,
      ]} />
    </>
  );
};
