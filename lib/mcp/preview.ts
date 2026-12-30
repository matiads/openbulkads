export type PreviewAd = {
  name: string; source: string; adset: string; type?: string; fileName?: string; drive?: string; creative?: string;
  instagramIdentity?: string; instagramPermalink?: string; instagramCaption?: string; message: string; title: string; description: string; link: string; urlTags: string; cta: string;
  whatsappMessage?: string; whatsappGreeting?: string;
};
export type PreviewPlan = {
  audiences?: {include:string[]; exclude:string[]};
  account: string; placement: string; campaignName?: string; adsetName?: string; page: string; instagram: string;
  labels: { kind: string; campaign: string; modelAdset: string; modelAd: string; adsets: Record<string, string>; whatsapp?: Record<string, string>; whatsappModel?: { greeting: string; customerMessages: string[] }; leadForm?: { id: string; name?: string; status?: string }; destinations?: string[]; whatsappExtension?: boolean; budget?: string };
  ads: PreviewAd[];
};

const CTA_LABELS: Record<string, string> = {
  SHOP_NOW: "Comprar", LEARN_MORE: "Más información", SEE_DETAILS: "Ver detalles", GET_OFFER: "Obtener oferta", SIGN_UP: "Registrarte",
  WHATSAPP_MESSAGE: "Enviar mensaje por WhatsApp", INSTAGRAM_MESSAGE: "Enviar mensaje por Instagram", MESSAGE_PAGE: "Enviar mensaje", SEND_MESSAGE: "Enviar mensaje",
};
// Names and links stay on one line, so no value can imitate another field of the preview.
const line = (text: string) => text.replace(/\s+/g, " ").trim();
const quote = (text: string) => text.split(/\r\n|[\n\r\u2028\u2029]/).map((row) => `> ${row}`).join("\n");

// What the customer sees and sends on WhatsApp, saying whether it is the ad's own or the model's.
function whatsappLines(ad: PreviewAd, labels: PreviewPlan["labels"]) {
  const model = labels.whatsappModel, several = Boolean(labels.destinations?.length);
  if ((ad.cta !== "WHATSAPP_MESSAGE" && !several && !labels.whatsappExtension) || ad.source === "instagram-post") return [];
  const origin = (own?: string) => (own === undefined ? " (igual al anuncio base)" : "");
  const messages = ad.whatsappMessage === undefined ? model?.customerMessages || [] : [ad.whatsappMessage];
  const greeting = ad.whatsappGreeting ?? model?.greeting;
  if (!messages.length && !greeting) return [`- **Mensaje${several ? "" : " de WhatsApp"}:** el del anuncio base (no se pudo leer)`];
  return [
    `- **Mensaje que manda el cliente:** ${messages.map((text) => `"${line(text)}"`).join(" / ") || "sin mensaje sugerido"}${origin(ad.whatsappMessage)}`,
    ...(greeting ? [`- **Saludo${several ? "" : " de WhatsApp"}:** ${line(greeting)}${origin(ad.whatsappGreeting)}`] : []),
  ];
}

function formLine(form?: { id: string; name?: string; status?: string }) {
  if (!form) return "formulario instantáneo del anuncio base (no se pudo identificar: revisalo en Ads Manager)";
  if (!form.name) return `formulario instantáneo ID ${form.id} (Meta no dejó leer el nombre)`;
  return `formulario instantáneo "${line(form.name)}" (ID ${form.id})${form.status && form.status !== "ACTIVE" ? ` ⚠️ no está activo: ${line(form.status)}` : ""}`;
}

// The text the owner approves in the chat. The server writes it from the signed plan, so what
// is shown and what is created cannot differ.
export function renderPreview(plan: PreviewPlan): string {
  const adset = (id: string) => line(plan.placement === "ads" ? plan.labels.adsets[id] || id : `${plan.adsetName} (nuevo)`);
  const leadForm = /formulario/i.test(plan.labels.kind);
  const several = plan.labels.destinations?.join(" y ");
  const lines = [
    `**Cuenta:** ${plan.account}`,
    `**Campaña:** ${line(plan.placement === "campaign" ? `${plan.campaignName} (nueva, copia de ${plan.labels.campaign})` : plan.labels.campaign)}`,
    `**Tipo:** ${plan.labels.kind}`,
    ...(plan.labels.budget ? [`**Presupuesto:** ${plan.labels.budget}`] : []),
    `**Página e Instagram:** ${plan.page} / ${[...new Set(plan.ads.map((a) => a.instagramIdentity || plan.instagram || "sin Instagram"))].join(", ")}`,
    `**Anuncio base:** ${line(`${plan.labels.modelAd} (conjunto ${plan.labels.modelAdset})`)}`,
    ...(plan.audiences ? [`**Reemplazar públicos del modelo:** incluir ${plan.audiences.include.join(", ") || "ninguno"} · excluir ${plan.audiences.exclude.join(", ") || "ninguno"}`] : []),
    `**Estado:** todo en pausa`,
  ];
  plan.ads.forEach((ad, i) => {
    const phone = plan.labels.whatsapp?.[ad.adset];
    const media = ad.source === "upload" ? `${ad.fileName} (${ad.type === "video" ? "video" : "imagen"})` : ad.source === "drive" ? `${ad.drive} (${ad.type === "video" ? "video" : "imagen"})`
      : ad.source === "instagram-post" ? `publicación ${ad.instagramPermalink || "de Instagram"}` : `creativo existente ${ad.creative}`;
    lines.push("", `### ${i + 1}. ${line(ad.name)}`, `- **Conjunto:** ${adset(ad.adset)}`, `- **Archivo:** ${line(media)}`);
    // An existing creative keeps its own copy and link: the plan's values are not used.
    if (ad.source === "existing") { lines.push("- **Copy, botón y destino:** los del creativo existente"); return; }
    lines.push(
      ...(ad.title ? [`- **Título:** ${line(ad.title)}`] : []), ...(ad.description ? [`- **Descripción:** ${line(ad.description)}`] : []),
      `- **Botón:** ${CTA_LABELS[ad.cta] || ad.cta}`,
      `- **Destino:** ${leadForm ? formLine(plan.labels.leadForm) : several ? `${several} (los mismos del anuncio base)` : line(ad.link) || "sin enlace"}${ad.cta === "WHATSAPP_MESSAGE" ? ` (${phone ? `número ${phone}` : "el número lo define la configuración del anuncio base"})` : ""}`,
      ...(plan.labels.whatsappExtension && ad.source !== "instagram-post" ? ["- **Agregado:** contacto por WhatsApp, igual al anuncio base"] : []),
      ...whatsappLines(ad, plan.labels),
      ...(ad.urlTags ? [`- **Parámetros:** ${line(ad.urlTags)}`] : []),
      "- **Texto:**", "", quote(ad.source === "instagram-post" ? ad.instagramCaption || "el de la publicación original" : ad.message || "(vacío)"),
    );
  });
  return lines.join("\n");
}
