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

/**
 * Refresh and "Load more comments" can omit replies opened separately.
 * Keep those extras, but use fresh scores and text at every depth.
 */
export function keepLoadedReplies(
  shown: CommentNode[],
  fresh: CommentNode[],
): CommentNode[] {
  const byId = new Map(shown.map((node) => [node.id, node]));
  return fresh.map((node) => {
    const old = byId.get(node.id);
    if (!old?.replies.length) return node;
    const replies = keepLoadedReplies(old.replies, node.replies);
    if (old.replies.length > replies.length) {
      const arrived = new Set(replies.map((reply) => reply.id));
      replies.push(...old.replies.filter((reply) => !arrived.has(reply.id)));
      return { ...node, replies, moreReplies: old.moreReplies };
    }
    return { ...node, replies };
  });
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
