import { TIMEFRAMES, type ListingResponse, type ProfileSearchSort, type ProfileSort,
  type Timeframe, type UserAbout } from "../../shared/api.ts";
import type { SearchScope } from "../../providers/profileSearch.ts";
import { commentRow, postRow, type PageRow } from "./chatPage.ts";

export type History = { user: string; after: string | null } & (
  | { section: "submitted" | "comments" | "overview"; sort: ProfileSort; timeframe: Timeframe }
  | { section: "search"; query: string; sort: ProfileSearchSort; scope: SearchScope }
);
export type ProfileAPI = {
  about(user: string): Promise<UserAbout>;
  history(request: History): Promise<ListingResponse & { notice?: string }>;
};
export type ProfileAction =
  | { kind: "about" | "stats"; user: string }
  | { kind: "history"; user: string; request: History; index?: number };

export const profileInstructions =
  'For public Reddit profiles use {"tool":"get_user_profile","user":"name"} for bio and karma. ' +
  'Use get_user_posts, get_user_comments or get_user_overview with user, sort new/hot/top/controversial and timeframe hour/day/week/month/year/all for top or controversial. ' +
  'Use search_user_history with user, plain keyword query, scope all/post/comment and sort relevance/new/top. ' +
  'Use load_more_user_history with index from histories. Use get_user_activity_stats with user after gathering the desired sample. ' +
  'Stats cover only that user’s retrieved activity. Compare accounts by requesting each separately. ';

export function profileAction(a: Record<string, unknown>, histories: History[] = []): ProfileAction | null {
  if (a.tool === "load_more_user_history") {
    const index = a.index;
    if (typeof index !== "number" || !Number.isInteger(index)) return null;
    const request = histories[index];
    if (!request?.after || !/^[\w-]{3,20}$/.test(request.user) ||
        !["overview", "submitted", "comments", "search"].includes(request.section)) return null;
    return { kind: "history", user: request.user, request, index };
  }
  if (typeof a.user !== "string") return null;
  const user = a.user.trim().replace(/^\/?u\//i, "");
  if (!/^[\w-]{3,20}$/.test(user)) return null;
  if (a.tool === "get_user_profile") return { kind: "about", user };
  if (a.tool === "get_user_activity_stats") return { kind: "stats", user };
  if (a.tool === "search_user_history") {
    const scope = a.scope ?? "all", sort = a.sort ?? "relevance";
    if ((scope !== "all" && scope !== "post" && scope !== "comment") ||
        (sort !== "relevance" && sort !== "new" && sort !== "top") || typeof a.query !== "string") return null;
    const query = a.query.trim().replace(/\s+/g, " ");
    if (!query || query.length > 180 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _'.+-]*$/u.test(query)) return null;
    return { kind: "history", user, request: { user, section: "search", query, scope, sort, after: null } };
  }
  const section = a.tool === "get_user_overview" ? "overview" : a.tool === "get_user_posts" ? "submitted" :
    a.tool === "get_user_comments" ? "comments" : null;
  const sort = a.sort ?? "new";
  const timeframe = TIMEFRAMES.find(t => t === (a.timeframe ?? "all"));
  if (!section || !timeframe || (sort !== "new" && sort !== "hot" && sort !== "top" && sort !== "controversial")) return null;
  return { kind: "history", user, request: { user, section, sort, timeframe, after: null } };
}

export function profileRows(user: string, page: ListingResponse): PageRow[] {
  const rows: PageRow[] = [];
  for (const item of page.items) {
    const data = item.type === "post" ? item.post : item.comment;
    if (data.privateCommunity || data.author.toLowerCase() !== user.toLowerCase()) continue;
    if (item.type === "post" ? item.post.removed : /^\[(deleted|removed)\]$/i.test(item.comment.body.trim())) continue;
    rows.push(item.type === "post" ? postRow(item.post) : commentRow(item.comment));
  }
  return rows;
}

const date = (time: number) => new Date(time).toISOString().slice(0, 10);

export function profileText(user: string, about: UserAbout) {
  if (about.name.toLowerCase() !== user.toLowerCase()) throw new Error("Unexpected account");
  return [
    "Reddit profile u/" + about.name, about.createdAt && "Joined " + date(about.createdAt),
    about.linkKarma != null && "Post karma " + about.linkKarma,
    about.commentKarma != null && "Comment karma " + about.commentKarma,
    about.suspended && "Account suspended", about.bio && "Public bio " + about.bio.slice(0, 500),
  ].filter(Boolean).join("\n");
}

type Activity = { comment?: string; date?: number; community?: string; score?: number; comments?: number };

export function activityText(user: string, rows: Activity[]) {
  const times = rows.flatMap(r => r.date && r.date > 0 ? [r.date] : []);
  const days = new Set(times.map(date));
  const communities = new Map<string, number>();
  for (const row of rows) if (row.community) {
    const name = row.community.toLowerCase();
    communities.set(name, (communities.get(name) ?? 0) + 1);
  }
  const scores = rows.flatMap(r => r.score == null ? [] : [r.score]);
  const posts = rows.filter(r => !r.comment);
  return [
    "Retrieved sample for u/" + user + " only, " + rows.length + " items",
    "Posts " + posts.length + ", comments " + (rows.length - posts.length),
    times.length && date(Math.min(...times)) + " to " + date(Math.max(...times)) + ", " + days.size + " active UTC days",
    times.length && (times.length / days.size).toFixed(1) + " items per active day in this sample",
    scores.length && "Mean visible score " + (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) + " (n=" + scores.length + ")",
    posts.length && "Comments on sampled posts " + posts.reduce((n, p) => n + (p.comments ?? 0), 0),
    communities.size && "Top communities by sampled items " + [...communities].sort((a, b) => b[1] - a[1])
      .slice(0, 8).map(([name, count]) => "r/" + name + " (" + count + ")").join(", "),
  ].filter(Boolean).join("\n");
}
