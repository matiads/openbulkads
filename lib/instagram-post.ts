export const INSTAGRAM_WEB_CTAS = ["LEARN_MORE", "SHOP_NOW", "CONTACT_US", "SIGN_UP", "GET_QUOTE", "APPLY_NOW", "SUBSCRIBE", "DOWNLOAD", "SEE_DETAILS"] as const;

export function supportsInstagramWebDestination(destination: string | undefined) {
  return destination === "WEBSITE" || destination === "UNDEFINED";
}

const MEDIA_FIELDS = "id,caption,media_type,media_url,thumbnail_url,permalink";

type MetaRead = (path: string, params: Record<string, unknown>) => Promise<unknown>;
export type InstagramMedia = {
  id: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  owner?: { id?: string };
};

type InstagramMediaPage = {
  data?: InstagramMedia[];
  paging?: { next?: string; cursors?: { after?: string } };
};

export async function instagramIdentity(call: MetaRead, page: string) {
  const result = await call(page, { fields: "instagram_business_account{id,username}" }) as { instagram_business_account?: { id: string; username?: string } };
  const instagram = result.instagram_business_account;
  if (!instagram?.id) throw new Error("La Página no tiene una cuenta profesional de Instagram vinculada.");
  return instagram;
}

export function instagramMediaPage(call: MetaRead, instagram: string, after?: string) {
  return call(`${instagram}/media`, { fields: MEDIA_FIELDS, limit: 25, after }) as Promise<InstagramMediaPage>;
}

function shortcode(input: string) {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || !["instagram.com", "www.instagram.com"].includes(url.host) || url.username || url.password) return;
    return url.pathname.match(/^\/(?:p|reel)\/([\w-]+)\/?$/)?.[1];
  } catch {
    return;
  }
}

export async function resolveInstagramMedia(call: MetaRead, instagram: string, input: string): Promise<InstagramMedia> {
  const reference = input.trim();
  if (/^\d+$/.test(reference)) {
    const media = await call(reference, { fields: MEDIA_FIELDS + ",owner{id}" }) as InstagramMedia;
    if (media.id !== reference || media.owner?.id !== instagram) throw new Error("La publicación no pertenece a la cuenta de Instagram seleccionada.");
    return media;
  }

  const code = shortcode(reference);
  if (!code) throw new Error("Ingresá un ID de medio o un enlace de Instagram a una publicación o reel.");
  let after: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const result = await instagramMediaPage(call, instagram, after);
    const media = (result.data || []).find((post: InstagramMedia) => post.permalink && shortcode(post.permalink) === code);
    if (media) return media;
    if (!result.paging?.next) throw new Error("No se encontró la publicación entre los medios accesibles de la cuenta de Instagram seleccionada.");
    after = result.paging.cursors?.after;
    if (!after || seen.has(after)) throw new Error("No se pudo continuar la búsqueda de publicaciones.");
    seen.add(after);
  }
  throw new Error("La publicación no está entre las primeras páginas de Instagram. Probá con el ID del medio.");
}
