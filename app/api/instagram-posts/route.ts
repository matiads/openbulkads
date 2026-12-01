import { id } from "@/lib/meta-core";
import { instagramIdentity, instagramMediaPage, resolveInstagramMedia, type InstagramMedia } from "@/lib/instagram-post";
import { fail, json, meta, owner } from "@/lib/server";

export async function GET(request: Request) {
  try {
    const call = await meta(await owner(request));
    const params = new URL(request.url).searchParams;
    const instagram = await instagramIdentity(call, id(params.get("page")));
    const reference = params.get("reference");
    const result = reference === null
      ? await instagramMediaPage(call, instagram.id, params.get("after") || undefined)
      : { data: [await resolveInstagramMedia(call, instagram.id, reference)], paging: undefined };
    const posts = (result.data || []).map((post: InstagramMedia) => ({
      id: post.id,
      caption: post.caption,
      type: post.media_type,
      permalink: post.permalink,
      thumbnail: post.media_type === "VIDEO" ? post.thumbnail_url : post.media_url,
    }));
    return json({ instagram: instagram.id, username: instagram.username, posts, after: result.paging?.next ? result.paging?.cursors?.after : undefined });
  } catch (error) {
    return fail(error);
  }
}
