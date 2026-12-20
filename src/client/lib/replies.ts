import type { CommentNode } from "../../shared/api.ts";

/**
 * A comment with the replies its "more replies" row just loaded. Reddit's
 * JSON sends all of them again, its HTML only those after the ones already
 * shown, so replies already shown stay unless they arrived again. It offers
 * more only while each load adds some, so a source that keeps saying "more"
 * can't loop.
 */
export function withMoreReplies(
  node: CommentNode,
  loaded: { replies: CommentNode[]; more: boolean },
): CommentNode {
  const arrived = new Set(loaded.replies.map((reply) => reply.id));
  const replies = [
    ...node.replies.filter((reply) => !arrived.has(reply.id)),
    ...loaded.replies,
  ];
  return {
    ...node,
    replies,
    moreReplies: loaded.more && replies.length > node.replies.length,
  };
}

const descendants = (node: CommentNode): number =>
  node.replies.reduce((sum, reply) => sum + 1 + descendants(reply), 0);

/**
 * A reloaded thread with the replies already opened in the one it replaces.
 * "Load more comments" fetches the whole thread again with a higher limit,
 * so a comment whose "more replies" were loaded would lose them: where the
 * shown copy of a comment has more below it than the new one, its replies
 * stay. The comment itself (score, text) comes from the new copy.
 */
export function keepLoadedReplies(
  shown: CommentNode[],
  fresh: CommentNode[],
): CommentNode[] {
  const byId = new Map<string, CommentNode>();
  const index = (nodes: CommentNode[]) => {
    for (const node of nodes) {
      byId.set(node.id, node);
      index(node.replies);
    }
  };
  index(shown);
  const merge = (nodes: CommentNode[]): CommentNode[] =>
    nodes.map((node) => {
      const old = byId.get(node.id);
      if (old && descendants(old) > descendants(node))
        return { ...node, replies: old.replies, moreReplies: old.moreReplies };
      return node.replies.length ? { ...node, replies: merge(node.replies) } : node;
    });
  return merge(fresh);
}

/** Every loaded comment in reading order, collapsed ones' replies included. */
export function allComments(
  nodes: CommentNode[],
  depth = 0,
  out: { node: CommentNode; depth: number }[] = [],
): { node: CommentNode; depth: number }[] {
  for (const node of nodes) {
    out.push({ node, depth });
    allComments(node.replies, depth + 1, out);
  }
  return out;
}

/** Comments whose "more replies" haven't been loaded, skipping `tried` ones. */
export const unloadedBranches = (
  nodes: CommentNode[],
  tried: ReadonlySet<string> = new Set(),
): CommentNode[] =>
  allComments(nodes)
    .map((entry) => entry.node)
    .filter((node) => node.moreReplies && !tried.has(node.id));
