// The WhatsApp message of an ad: the greeting the customer sees and the text ready to send.
// Meta keeps it as JSON (usually inside a string) in the creative's page_welcome_message.
export const MAX_CUSTOMER_MESSAGE = 80;
export const MAX_GREETING = 300;
export type WhatsappMessage = { greeting: string; customerMessages: string[] };
export type WhatsappOverride = { whatsappMessage?: string; whatsappGreeting?: string };

/* eslint-disable @typescript-eslint/no-explicit-any */
const block = (story: any) => story?.link_data || story?.video_data || story?.template_data;

function parse(raw: unknown): any {
  if (typeof raw !== "string") return raw && typeof raw === "object" ? raw : undefined;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

// Only the text layout with suggested messages is known well enough to read and rewrite.
function textMessage(config: any): any {
  const format = config?.media_type === "text" ? config.text_format : undefined;
  return format?.customer_action_type === "ice_breakers" && Array.isArray(format.message?.ice_breakers) ? format.message : undefined;
}

export function readWhatsappMessage(story: any): WhatsappMessage | undefined {
  const message = textMessage(parse(block(story)?.page_welcome_message));
  if (!message) return undefined;
  return { greeting: String(message.text || ""), customerMessages: message.ice_breakers.map((item: any) => String(item?.title || "")).filter(Boolean) };
}

export const hasWhatsappOverride = (p: WhatsappOverride) => p.whatsappMessage !== undefined || p.whatsappGreeting !== undefined;

// Returns the model's page_welcome_message with this ad's own texts, in the shape Meta gave it.
export function writeWhatsappMessage(raw: unknown, own: WhatsappOverride): unknown {
  const config = structuredClone(parse(raw));
  const message = textMessage(config);
  if (!message) throw new Error("El anuncio base no tiene un mensaje de WhatsApp que se pueda adaptar. Elegí otro anuncio base o dejá el mensaje heredado.");
  if (own.whatsappMessage !== undefined) {
    message.ice_breakers = [{ title: own.whatsappMessage, response: null }];
    config.ice_breakers_edited = true;
    // Otherwise Meta may offer texts of its own instead of the approved one.
    if ("ai_generated_icebreaker_toggle_enabled" in config) config.ai_generated_icebreaker_toggle_enabled = false;
  }
  if (own.whatsappGreeting !== undefined) {
    for (const key of ["text_format", "image_format", "video_format"]) if (config[key]?.message) config[key].message.text = own.whatsappGreeting;
    config.welcome_message_edited = true;
  }
  // The saved template holds the old texts, so this message no longer belongs to it.
  delete config.template_id;
  delete config.template_version;
  return typeof raw === "string" ? JSON.stringify(config) : config;
}

// True when the creative Meta returned carries the texts the owner approved.
export function keepsWhatsappMessage(story: any, own: WhatsappOverride): boolean {
  const saved = readWhatsappMessage(story);
  return Boolean(saved)
    && (own.whatsappMessage === undefined || (saved!.customerMessages.length === 1 && saved!.customerMessages[0] === own.whatsappMessage))
    && (own.whatsappGreeting === undefined || saved!.greeting === own.whatsappGreeting);
}
