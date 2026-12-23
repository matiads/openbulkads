/* eslint-disable @typescript-eslint/no-explicit-any */
export type ActivationView = {
  account: { id: string; name: string; currency: string; active: boolean };
  ads: any[]; turningOn: string[]; siblings: any[]; now: number;
};

// Currencies Meta reports in whole units instead of cents.
const WHOLE_UNITS = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
const REVIEW: Record<string, string> = {
  DISAPPROVED: "Meta lo rechazó: no va a salir hasta corregirlo", WITH_ISSUES: "Meta informa un problema: puede no salir",
  PENDING_REVIEW: "Meta todavía lo está revisando", PENDING_BILLING_INFO: "falta información de pago en la cuenta",
};
export const moneyIn = (currency: string) => (value: string | number) => `${currency} ${(Number(value) / (WHOLE_UNITS.has(currency) ? 1 : 100)).toLocaleString("es-AR")}`;
// One line per value, so no name can imitate another field.
const line = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();

// The text the owner approves before anything is turned on. It is compared again just before the change.
export function renderActivation({ account, ads, turningOn, siblings, now }: ActivationView): string {
  const money = moneyIn(account.currency);
  const budget = (row: any) => Number(row.daily_budget) > 0 ? `${money(row.daily_budget)} por día` : Number(row.lifetime_budget) > 0 ? `${money(row.lifetime_budget)} en total` : "";
  const change = (row: any) => row.status === "ACTIVE" ? "ya está encendido" : turningOn.includes(row.id) ? "en pausa → **se enciende**" : "en pausa, **sigue en pausa**";
  const ended = (value: unknown) => typeof value === "string" && Date.parse(value) < now;
  const out = [`**Cuenta:** ${line(account.name)} (${account.id})`];
  if (!account.active) out.push("⚠️ La cuenta no está activa en Meta: los anuncios no van a salir.");
  for (const campaign of new Map(ads.map((ad) => [ad.campaign.id, ad.campaign])).values()) {
    out.push("", `**Campaña:** ${line(campaign.name)} · ${change(campaign)}${budget(campaign) ? ` · presupuesto ${budget(campaign)}` : ""}`);
    if (ended(campaign.stop_time)) out.push("⚠️ La campaña ya terminó por fecha: sus anuncios no van a salir.");
    const inside = ads.filter((ad) => ad.campaign.id === campaign.id);
    for (const adset of new Map(inside.map((ad) => [ad.adset.id, ad.adset])).values()) {
      out.push(`- **Conjunto:** ${line(adset.name)} · ${change(adset)}${budget(adset) ? ` · presupuesto ${budget(adset)}` : ""}`);
      if (ended(adset.end_time)) out.push("  - ⚠️ El conjunto ya terminó por fecha: sus anuncios no van a salir.");
      for (const ad of inside.filter((row) => row.adset.id === adset.id)) {
        out.push(`  - **Anuncio:** ${line(ad.name)} (${ad.id}) · ${ad.status === "ACTIVE" ? "ya está encendido" : "en pausa → **se enciende**"}${REVIEW[ad.effective_status] ? ` · ⚠️ ${REVIEW[ad.effective_status]}` : ""}`);
      }
    }
  }
  const blocked = ads.filter((ad) => [ad.adset, ad.campaign].some((row) => row.status !== "ACTIVE" && !turningOn.includes(row.id)));
  if (blocked.length) out.push("", `⚠️ ${blocked.length === ads.length ? "Estos anuncios no van a salir" : `${blocked.length} de estos anuncios no van a salir`}: su campaña o conjunto sigue en pausa.`);
  if (siblings.length) out.push("", `⚠️ **También empezarían a salir ${siblings.length} anuncio${siblings.length === 1 ? "" : "s"} que no pediste**, porque ya están encendidos dentro de lo que está en pausa:`, ...siblings.map((ad) => `- ${line(ad.name)} (${ad.id})`));
  return out.join("\n");
}
