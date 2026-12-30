import { hasWhatsappOverride, writeWhatsappMessage } from "./whatsapp-message";

export const CREATIVE_FIELDS =
  "id,account_id,name,object_story_spec,object_story_id,effective_object_story_id,instagram_user_id,source_instagram_media_id,asset_feed_spec,body,title,link_url,call_to_action_type,url_tags";

export const CTAS = [
  "LEARN_MORE",
  "SHOP_NOW",
  "CONTACT_US",
  "WHATSAPP_MESSAGE",
  "INSTAGRAM_MESSAGE",
  "MESSAGE_PAGE",
  "SEND_MESSAGE",
  "SIGN_UP",
  "GET_QUOTE",
  "APPLY_NOW",
  "SUBSCRIBE",
  "DOWNLOAD",
  "SEE_DETAILS",
] as const;

export function isMetaCta(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(value);
}

export function validateDestinationLink(kind: string, value: string) {
  if (kind === "WEBSITE" && !value) throw new Error("El anuncio base no informa el enlace de destino.");
  if (!value || !["WEBSITE", "WHATSAPP"].includes(kind)) return;
  let link: URL;
  try {
    link = new URL(value);
  } catch {
    throw new Error("El destino debe usar un enlace válido.");
  }
  if (link.protocol !== "https:") throw new Error("El destino debe usar HTTPS.");
}

const dataBlock = (story: any) =>
  story?.link_data || story?.video_data || story?.template_data || null;

export function whatsappPhoneFromLink(value: string) {
  try {
    const link = new URL(value);
    if (link.protocol !== "https:") return "";
    const raw = link.hostname === "wa.me" ? link.pathname.slice(1) : link.searchParams.get("phone") || "";
    return raw.replace(/\D/g, "");
  } catch {
    return "";
  }
}

export function whatsappPhoneFromCreative(creative: any) {
  const data = creative?.story ? dataBlock(creative.story) : dataBlock(creative?.object_story_spec);
  const configured = data?.post_click_configuration?.whatsapp_business_number || data?.call_to_action?.value?.whatsapp_business_number;
  return String(configured || "").replace(/\D/g, "") || whatsappPhoneFromLink(creative?.copy?.link || data?.link || data?.call_to_action?.value?.link || "");
}

export function campaignKind(destination: string, creative?: any) {
  if (destination === "UNDEFINED") destination = "";
  const data = creative?.story
    ? dataBlock(creative.story)
    : dataBlock(creative?.object_story_spec);
  const cta = data?.call_to_action?.type || creative?.copy?.cta || "";
  const value = data?.call_to_action?.value || {};
  if (destination === "WHATSAPP") return "WHATSAPP";
  if (destination === "INSTAGRAM_DIRECT") return "INSTAGRAM_DIRECT";
  if (destination === "MESSENGER") return "MESSENGER";
  if (destination.startsWith("MESSAGING_")) return "MESSAGING_MULTI";
  if (
    destination === "ON_AD" ||
    value.lead_gen_form_id ||
    value.leadgen_form_id
  )
    return "LEAD_FORM";
  if (destination === "WEBSITE") return "WEBSITE";
  if (!destination) {
    if (cta === "WHATSAPP_MESSAGE") return "WHATSAPP";
    if (cta === "INSTAGRAM_MESSAGE") return "INSTAGRAM_DIRECT";
    if (["MESSAGE_PAGE", "SEND_MESSAGE"].includes(cta)) return "MESSENGER";
    return "WEBSITE";
  }
  return "UNSUPPORTED";
}

export function campaignKindLabel(kind: string) {
  return (
    (
      {
        WHATSAPP: "WhatsApp",
        INSTAGRAM_DIRECT: "Instagram DM",
        MESSENGER: "Facebook Messages",
        MESSAGING_MULTI: "Mensajería multicanal",
        LEAD_FORM: "Formulario instantáneo",
        WEBSITE: "Sitio web / conversiones",
        UNSUPPORTED: "Destino todavía no soportado",
      } as Record<string, string>
    )[kind] || kind
  );
}

const DESTINATIONS: Record<string, string> = { MESSENGER: "Messenger", WHATSAPP: "WhatsApp", INSTAGRAM_DIRECT: "Instagram Direct" };

// Meta also uses asset_feed_spec for things that are not a dynamic ad: several messaging destinations
// or the WhatsApp add-on of a website ad. Those keep their single file in the story, so it can be
// replaced. Anything else in there (images, texts, rules, unknown fields) is not a simple ad.
export function companionFeed(spec: any): any {
  if (!spec || typeof spec !== "object") return undefined;
  const known = ["optimization_type", "call_to_actions", "additional_data", "message_extensions"];
  if (Object.keys(spec).some((key) => !known.includes(key))) return undefined;
  // Meta adds these two on its own; anything else would be lost in the copy.
  if (Object.keys(spec.additional_data || {}).some((key) => !["is_click_to_message", "multi_share_end_card"].includes(key))) return undefined;
  const feed: any = {}, actions = spec.call_to_actions, extensions = spec.message_extensions;
  if (spec.optimization_type || actions) {
    if (spec.optimization_type !== "DOF_MESSAGING_DESTINATION" || !Array.isArray(actions) || !actions.length || actions.some((a: any) => !DESTINATIONS[a?.value?.app_destination])) return undefined;
    Object.assign(feed, { optimization_type: spec.optimization_type, call_to_actions: actions });
  }
  if (extensions) {
    if (!Array.isArray(extensions) || !extensions.length || extensions.some((e: any) => e?.type !== "whatsapp")) return undefined;
    feed.message_extensions = extensions;
  }
  return Object.keys(feed).length ? structuredClone(feed) : undefined;
}
export const feedDestinations = (feed: any): string[] => (feed?.call_to_actions || []).map((a: any) => DESTINATIONS[a?.value?.app_destination]).filter(Boolean);
// True when the creative Meta returned still has every destination and add-on of the model.
export function keepsFeed(saved: any, feed: any): boolean {
  const summary = (value: any) => JSON.stringify([feedDestinations(value).sort(), (value?.message_extensions || []).map((e: any) => e?.type).sort()]);
  return summary(saved) === summary(feed);
}

export function describeModel(c: any) {
  const story = c.object_story_spec || {},
    data = dataBlock(story) || {};
  const cta =
    data.call_to_action?.type || c.call_to_action_type || "LEARN_MORE";
  const feed = companionFeed(c.asset_feed_spec);
  const supported = Boolean(
    dataBlock(story) &&
      (!c.asset_feed_spec || feed) &&
      !data.child_attachments &&
      !data.collection_thumbnails,
  );
  const result: any = {
    creativeId: c.id,
    name: c.name,
    supported,
    reason: supported
      ? ""
      : (c.asset_feed_spec && !feed) || data.child_attachments
        ? "Este anuncio usa un formato dinámico o carrusel que todavía no permite reemplazar el archivo."
        : "Meta no devolvió una estructura reutilizable para este anuncio.",
    page:
      story.page_id ||
      (/^\d+_\d+$/.test(c.effective_object_story_id || "")
        ? c.effective_object_story_id.split("_")[0]
        : "") ||
      "",
    instagram: story.instagram_user_id || c.instagram_user_id || "",
    copy: {
      message: data.message || c.body || "",
      title: data.name || data.title || c.title || "",
      description: data.description || data.link_description || "",
      link: data.link || data.call_to_action?.value?.link || c.link_url || "",
      urlTags: c.url_tags || "",
      cta,
    },
    story: supported ? story : undefined,
    ...(supported && feed ? { feed } : {}),
  };
  result.whatsappPhone = whatsappPhoneFromCreative(result);
  result.kind = campaignKind("", result);
  result.kindLabel = campaignKindLabel(result.kind);
  return result;
}

export function promotedObjectFromCreative(destination: string, creative: any) {
  if (!creative?.page || !/^\d+$/.test(creative.page))
    throw new Error("El anuncio base no informa una Página verificable.");
  const promoted: any = { page_id: creative.page };
  if (destination === "WHATSAPP") {
    const phone = whatsappPhoneFromCreative(creative);
    if (!phone)
      throw new Error(
        "El anuncio base no informa un número de WhatsApp verificable.",
      );
    promoted.whatsapp_phone_number = phone;
  }
  return promoted;
}

export function modelStory(p: any, s: any) {
  const source = s.model?.story;
  if (!source) return null;
  const sourceKey = source.link_data
    ? "link_data"
    : source.video_data
      ? "video_data"
      : source.template_data
        ? "template_data"
        : "";
  if (!sourceKey) return null;
  const story: any = structuredClone(source),
    data: any = structuredClone(source[sourceKey]);
  story.page_id = p.page;
  if (p.instagram) story.instagram_user_id = p.instagram;
  for (const key of ["image_hash", "video_id", "image_url", "image_crops"])
    delete data[key];
  data.message = p.message;
  if (hasWhatsappOverride(p)) data.page_welcome_message = writeWhatsappMessage(data.page_welcome_message, p);
  if (data.call_to_action) {
    data.call_to_action.type = p.cta;
    if (p.link)
      data.call_to_action.value = {
        ...data.call_to_action.value,
        link: p.link,
      };
  }
  if (p.mediaType === "image") {
    delete data.title;
    delete data.link_description;
    if (p.link) data.link = p.link;
    Object.assign(data, {
      image_hash: s.imageHash,
      name: p.title,
      description: p.description || "",
    });
    delete story.video_data;
    delete story.template_data;
    story.link_data = data;
  } else {
    delete data.link;
    delete data.name;
    delete data.description;
    Object.assign(data, {
      video_id: s.videoId,
      image_url: s.thumbnail,
      title: p.title,
      link_description: p.description || "",
    });
    delete story.link_data;
    delete story.template_data;
    story.video_data = data;
  }
  return story;
}
