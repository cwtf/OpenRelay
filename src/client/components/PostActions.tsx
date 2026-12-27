import type { TranslationMenu } from "./Translation";
import type { PostSummary } from "../../shared/api";
import { site } from "../lib/api";
import { isLemmyItem, lemmyItemUrl } from "../lib/hybrid";
import { openOnInstance } from "../lib/sources";
import type { Nav } from "../app/nav";
import {
  openUrl,
  copyText,
  redditUrl,
  sharePost,
  toast,
} from "../lib/platform";
import { currentAccount } from "../lib/account";
import { hiddenPosts, readPosts } from "../lib/storage";
import { markRead, markUnread } from "../lib/readState";
import { muteCommunity, muteHint } from "../lib/muted";
import {
  offlineAvailable,
  offlineMode,
  removeFromOffline,
  saveOffline,
} from "../lib/offline";
import { isSavedOffline } from "../lib/offlineStore";
import { DeleteSheet } from "./Relay";
import { Sheet, SheetItem } from "./Sheet";

/** `onDeleted` runs once Reddit has deleted your own post (the post screen closes). */
export const openPostActions = (
  nav: Nav,
  post: PostSummary,
  onHide?: (id: string) => void,
  onDeleted?: () => void,
  translationMenu?: TranslationMenu,
  onEdit?: () => void,
) => {
  const own = currentAccount()?.name.toLowerCase() === post.author.toLowerCase();
  nav.openSheet((onClosed) => (
    <Sheet title={post.title} label="Post actions" onClosed={onClosed}>
      {(close) => {
        const run = (action: () => void) => () => {
          close();
          action();
        };
        const external =
          post.media.kind === "link" || post.media.kind === "embed";
        const savedOffline = isSavedOffline(post.id);
        // A hybrid feed's Lemmy post: read and saved on its instance.
        const lemmy = isLemmyItem(post.id);
        const read = readPosts.has(post.id);
        return (
          <>
            <SheetItem
              icon="comment"
              label="Open comments"
              onClick={run(() => nav.openPost(post))}
            />
            {translationMenu?.(close)}
            {own && onEdit && !lemmy && site.name === "Reddit" ? (
              <SheetItem icon="edit" label="Edit post" onClick={run(onEdit)} />
            ) : null}
            {post.crosspostParent ? (
              <SheetItem
                icon="crosspost"
                label="View original post"
                hint={site.communityLabel(post.crosspostParent.subreddit)}
                onClick={run(() => nav.openPost(post.crosspostParent!))}
              />
            ) : null}
            {external ? (
              <SheetItem
                icon="external"
                label="Open link"
                hint={post.domain}
                onClick={run(() => nav.openLink(post.url))}
              />
            ) : null}
            <SheetItem
              icon="share"
              label="Share"
              onClick={run(() => void sharePost(post.id, post.permalink))}
            />
            <SheetItem
              icon="copy"
              label="Copy link"
              onClick={run(
                () => void copyText(redditUrl(post.permalink), "Link copied"),
              )}
            />
            <SheetItem
              icon="external"
              label={`View on ${lemmy ? "Lemmy" : site.name}`}
              onClick={run(() => openUrl(redditUrl(post.permalink)))}
            />
            {lemmy && lemmyItemUrl(post.id) ? (
              <SheetItem
                icon="comment"
                label="Vote and reply on Lemmy"
                hint="Opens it in OpenRelay on its instance"
                onClick={run(() => openOnInstance(lemmyItemUrl(post.id)!))}
              />
            ) : null}
            {offlineAvailable() && !offlineMode && !lemmy ? (
              <SheetItem
                icon="download"
                label={savedOffline ? "Update offline copy" : "Save for offline"}
                hint="Post and comments"
                onClick={run(() => void saveOffline([post.id]))}
              />
            ) : null}
            {savedOffline ? (
              <SheetItem
                icon="trash"
                label="Remove offline copy"
                onClick={run(() => void removeFromOffline([post.id]))}
              />
            ) : null}
            {post.subreddit.toLowerCase() !== nav.current.toLowerCase() ? (
              <SheetItem
                icon="people"
                label={`Go to ${site.communityLabel(post.subreddit)}`}
                onClick={run(() => nav.openCommunity(post.subreddit))}
              />
            ) : null}
            <SheetItem
              icon={read ? "mail" : "mailOpen"}
              label={read ? "Mark as unread" : "Mark as read"}
              hint="Only on this device"
              onClick={run(() => (read ? markUnread(post.id) : markRead(post.id)))}
            />
            {onHide ? (
              <SheetItem
                icon="hide"
                label="Hide from this feed"
                hint="Only on this device"
                onClick={run(() => {
                  hiddenPosts.add(post.id);
                  onHide(post.id);
                  toast("Post hidden");
                })}
              />
            ) : null}
            {post.subreddit.toLowerCase() !== nav.current.toLowerCase() ? (
              <SheetItem
                icon="block"
                label={`Mute ${site.communityLabel(post.subreddit)}`}
                hint={muteHint(post.subreddit)}
                onClick={run(() => {
                  muteCommunity(post.subreddit);
                  toast(`Muted ${site.communityLabel(post.subreddit)}`);
                })}
              />
            ) : null}
            {own ? (
              <SheetItem
                icon="trash"
                label="Delete"
                onClick={run(() =>
                  nav.openSheet((onClosed) => (
                    <DeleteSheet id={post.id} onDeleted={onDeleted} onClosed={onClosed} />
                  )),
                )}
              />
            ) : null}
          </>
        );
      }}
    </Sheet>
  ));
};
