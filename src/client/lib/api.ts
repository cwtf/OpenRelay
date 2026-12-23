/**
 * The reader's data layer. Each site's requests and models are its
 * provider's (`src/providers/`); this module picks the provider for the page
 * the reader was opened from, and adds what doesn't depend on the site: the
 * copies of posts saved for offline reading and the source switcher.
 */
import type { CommentSort, PostResponse } from "../../shared/api";
import { ApiFailure } from "../../shared/api";
import { bridge, offlineMode, pageUrl } from "../../extension/bridge";
import { readerProvider } from "../../providers/reader";
import { lemmyReader } from "../../providers/lemmy/reader";
import type { ReaderProvider } from "../../providers/types";
import {
  fetchHybridFeed,
  hybridReads,
  hybridTitle,
  isHybridFeed,
  isLemmyId,
  isLemmyItem,
  isLemmyName,
} from "./hybrid";
import { readOfflineCopy, withOfflineMedia } from "./offlineStore";
import { fullDate } from "./format";
import { FOR_YOU } from "./recommendations";

export { ApiFailure };
export type {
  ProfileSearchSort,
  InboxSection,
  ModFilter,
  ModSection,
  ProfileSection,
  ProfileSort,
} from "../../shared/api";

// The bridge only accepts pages a provider reads.
const provider: ReaderProvider = readerProvider(pageUrl.href)!;

export const entryRoute = provider.parseRoute(pageUrl.href)!;
/** The site the reader is showing: its name, features and naming rules. */
export const site = {
  name: provider.name,
  features: provider.features,
  // The hybrid feed's Lemmy names keep Lemmy's labels in the Reddit tab.
  communityLabel: (name: string): string =>
    name === FOR_YOU ? name : (isLemmyName(name) ? lemmyReader : provider).communityLabel(name),
  isCommunity: (name: string) => name !== FOR_YOU && provider.isCommunity(name),
  validCommunityName: provider.validCommunityName,
  userLabel: (name: string): string =>
    (isLemmyName(name) ? lemmyReader : provider).userLabel(name),
  baseUrl: provider.baseUrl,
  resolveLink: provider.resolveLink,
  communityUrl: provider.communityUrl,
  loginUrl: provider.loginUrl,
  searchPageUrl: provider.searchPageUrl,
  siteMutes: provider.siteMutes,
};
export const {
  fetchInit,
  fetchSubscriptions,
  fetchAccount,
  fetchItemsById,
  fetchInbox,
  fetchModListing,
  searchCommunities,
  fetchModerated,
  fetchFriends,
  fetchWiki,
  uploadImage,
} = provider;

/** A feed, mixed with the listed instances' when it's the hybrid feed. */
export const fetchFeed: ReaderProvider["fetchFeed"] = (sub, sort, t, after) =>
  isHybridFeed(sub)
    ? fetchHybridFeed((next) => provider.fetchFeed(sub, sort, t, next), sort, t, after)
    : (isLemmyName(sub) ? hybridReads : provider).fetchFeed(sub, sort, t, after);

// The hybrid feed's Lemmy posts, communities and profiles open over it in the
// Reddit tab, read from their instance (`hybridReads`); the rest is the page's.
export const fetchSearch: ReaderProvider["fetchSearch"] = (sub, ...rest) =>
  (isLemmyName(sub) ? hybridReads : provider).fetchSearch(sub, ...rest);
export const fetchContext: ReaderProvider["fetchContext"] = (id, ...rest) =>
  (isLemmyItem(id) ? hybridReads : provider).fetchContext(id, ...rest);
export const fetchReplies: ReaderProvider["fetchReplies"] = (post, ...rest) =>
  (isLemmyItem(post) ? hybridReads : provider).fetchReplies(post, ...rest);
export const fetchAbout: ReaderProvider["fetchAbout"] = (sub) =>
  isHybridFeed(sub)
    ? Promise.resolve({ about: { name: sub, title: hybridTitle(), nsfw: false } })
    : (isLemmyName(sub) ? hybridReads : provider).fetchAbout(sub);
export const fetchRules: ReaderProvider["fetchRules"] = (sub) =>
  (isLemmyName(sub) ? hybridReads : provider).fetchRules(sub);
export const fetchLinkFlairs: ReaderProvider["fetchLinkFlairs"] = (sub) =>
  isLemmyName(sub) ? Promise.resolve([]) : provider.fetchLinkFlairs(sub);
export const fetchModerators: ReaderProvider["fetchModerators"] = (sub) =>
  (isLemmyName(sub) ? hybridReads : provider).fetchModerators(sub);
export const fetchUserAbout: ReaderProvider["fetchUserAbout"] = (name) =>
  (isLemmyName(name) ? hybridReads : provider).fetchUserAbout(name);
export const fetchUserListing: ReaderProvider["fetchUserListing"] = (name, ...rest) =>
  (isLemmyName(name) ? hybridReads : provider).fetchUserListing(name, ...rest);
export const searchUser: ReaderProvider["searchUser"] = (name, ...rest) =>
  (isLemmyName(name) ? hybridReads : provider).searchUser(name, ...rest);

/** Why the hybrid feed's Lemmy posts can't be voted on or saved here. */
export const LEMMY_ONLY = "Open this post on its Lemmy instance to do that.";

/** A write; never one to Reddit about a Lemmy post from the hybrid feed. */
export const runAction: ReaderProvider["runAction"] = (op, args) =>
  args && Object.values(args).some(isLemmyItem)
    ? Promise.reject(new ApiFailure(LEMMY_ONLY))
    : provider.runAction(op, args);

/** The copy saved for offline reading, with a notice saying so, or null. */
async function offlineCopy(id: string): Promise<PostResponse | null> {
  const copy = await readOfflineCopy(id).catch(() => null);
  if (!copy) return null;
  const { savedAt, media, ...saved } = copy;
  const page = await withOfflineMedia(saved, media);
  // The offline reader (`#offline`) shows saved Lemmy posts too.
  const from = isLemmyId(id) ? "Lemmy" : "Reddit";
  return {
    ...page,
    notice: `Saved for offline reading ${fullDate(savedAt)}. Votes, replies and more comments need ${from}.`,
  };
}
/** A post and its comments: from the site, else the copy saved for offline reading. */
export function fetchPost(
  id: string,
  sort: CommentSort,
  limit = 40,
  fresh = false,
): Promise<PostResponse> {
  if (offlineMode)
    return offlineCopy(id).then((page) => {
      if (!page) throw new ApiFailure("This post wasn't saved for offline reading.");
      return page;
    });
  const from = isLemmyItem(id) ? hybridReads : provider;
  return from.fetchPost(id, sort, limit, fresh).catch(async (error: unknown) => {
    const page = await offlineCopy(id);
    if (page) return page;
    throw error;
  });
}
/** A post and its comments from the site only, as saved for offline reading. */
export const fetchPostToSave = (
  id: string,
  sort: CommentSort,
  limit: number,
): Promise<PostResponse> =>
  (isLemmyItem(id) ? hybridReads : provider).fetchPost(id, sort, limit, true);

/** Loads a source's front page (`sourceUrl` checks it) in the Reddit tab. */
export const openSource = (url: string): Promise<void> =>
  bridge("navigate", url);
