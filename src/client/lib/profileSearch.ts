import type { ListingResponse, ProfileSearchSort } from "../../shared/api";
import type { CommentQuery } from "../../providers/commentQuery";
import {
  decodeCursor,
  encodeCursor,
  failedNotice,
  mergeItems,
  wants,
  type KindCursor,
  type SearchKind,
  type SearchScope,
} from "../../providers/profileSearch";
import { searchUser, site } from "./api";

/** A page of a profile search, with a note when half of it failed. */
export type ProfileSearchPage = ListingResponse & { notice?: string };

/**
 * A page of one user's posts, comments, or both. Both asks for a page of
 * each at once and merges them; when one fails, the other's results still
 * show, with a note, and the failed one isn't asked again this search.
 */
export async function searchProfile(
  user: string,
  query: CommentQuery,
  scope: SearchScope,
  sort: ProfileSearchSort,
  after: string | null,
): Promise<ProfileSearchPage> {
  if (scope !== "all") return searchUser(user, query, scope, sort, after);
  const cursor = decodeCursor(after);
  const run = (kind: SearchKind) =>
    wants(cursor[kind]) ? searchUser(user, query, kind, sort, cursor[kind]) : Promise.resolve(null);
  const [posts, comments] = await Promise.allSettled([run("post"), run("comment")]);
  const ran = [posts, comments].filter(
    (result) => result.status === "rejected" || result.value !== null,
  );
  const failed = ran.filter((result) => result.status === "rejected");
  // Nothing came back: say why.
  if (failed.length === ran.length && failed[0]?.status === "rejected") throw failed[0].reason;
  const next = (result: typeof posts, before: KindCursor): KindCursor =>
    result.status === "rejected" ? "failed" : result.value ? (result.value.after ?? "end") : before;
  const items = (result: typeof posts) =>
    result.status === "fulfilled" && result.value ? result.value.items : [];
  const failedKind: SearchKind | null =
    posts.status === "rejected" ? "post" : comments.status === "rejected" ? "comment" : null;
  return {
    items: mergeItems(items(posts), items(comments), sort),
    after: encodeCursor({ post: next(posts, cursor.post), comment: next(comments, cursor.comment) }),
    ...(failedKind ? { notice: failedNotice(failedKind, site.name) } : {}),
  };
}
