import { z } from "zod";
import { allPages, account } from "./meta-core";
import { stableStringify } from "./mcp/plan";
import type { MetaCall } from "./mcp/context";
import { readContacts } from "./audience-csv";

const id = z.string().regex(/^\d+$/);
export const scope = { account: z.string().regex(/^(act_)?\d+$/) };
const source = { sourceId: id, days: z.number().int().positive().max(365) };
const country = z.string().regex(/^[A-Z]{2}$/);
const origin = z.union([id, z.string().regex(/^@[a-zA-Z0-9_-]{1,40}$/)]);
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
export const item = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("web"),
    ...source,
    days: source.days.max(180),
    event: z.enum([
      "PageView",
      "Purchase",
      "AddToCart",
      "InitiateCheckout",
      "Lead",
      "ViewContent",
      "abandoned_cart",
    ]),
    key: key.optional(),
  }),
  z.strictObject({
    type: z.literal("ig"),
    ...source,
    event: z.enum([
      "ig_business_profile_engaged",
      "ig_business_profile_visit",
      "ig_user_messaged_business",
    ]),
    key: key.optional(),
  }),
  z.strictObject({
    type: z.literal("fb"),
    ...source,
    event: z.enum(["page_engaged", "page_visited", "page_messaged"]),
    key: key.optional(),
  }),
  z.strictObject({
    type: z.literal("form"),
    ...source,
    days: source.days.max(90),
    pageId: id,
    event: z.enum([
      "lead_generation_opened",
      "lead_generation_submitted",
      "lead_generation_dropoff",
    ]),
    key: key.optional(),
  }),
  z.strictObject({
    type: z.literal("video"),
    ...source,
    percent: z.union([
      z.literal(25),
      z.literal(50),
      z.literal(75),
      z.literal(95),
    ]),
    key: key.optional(),
  }),
  z.strictObject({
    type: z.literal("csv"),
    file: z.string().regex(/^[a-zA-Z0-9_-]{1,80}\.csv$/),
    key: key.optional(),
  }),
  z.strictObject({
    type: z.literal("similar"),
    origin,
    country,
    from: z.number().int().min(0).max(19),
    to: z.number().int().positive().max(20),
  }),
]);
export const ranges = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 5],
];
const sources = { pixel: id.optional(), ig: id.optional(), fb: id.optional() };
export const request = z.strictObject({
  ...scope,
  submit: z.boolean().optional(),
  batch: z.union([
    z.strictObject({ preset: z.literal("remarketing_standard"), ...sources }),
    z.strictObject({
      preset: z.literal("full_funnel"),
      ...sources,
      pixel: id,
      country,
    }),
    z.strictObject({
      preset: z.literal("lookalike_standard"),
      origin: id,
      country,
    }),
    z.strictObject({ items: z.array(item).min(1).max(20) }),
  ]),
});
type Item = z.infer<typeof item>;
export type Entry = {
  spec: Item;
  name: string;
  existing?: string;
  fingerprint?: string;
  count?: number;
};
export type Audience = {
  id: string;
  name: string;
  subtype: string;
  rule?: unknown;
  lookalike_spec?: {
    country?: string;
    ratio?: number;
    starting_ratio?: number;
    origin?: { id: string }[];
  };
  delivery_status?: { code: number };
  operation_status?: { code: number };
  approximate_count_lower_bound?: number;
  approximate_count_upper_bound?: number;
  retention_days?: number;
};
export const edges = {
  web: "adspixels",
  ig: "instagram_accounts",
  fb: "promote_pages",
  video: "advideos",
  form: "leadgen_forms",
};
export async function listSources(
  call: MetaCall,
  act: string,
  type: keyof typeof edges,
  pageId?: string,
) {
  let parent = account(act);
  if (type === "form") {
    if (
      !pageId ||
      !(await listSources(call, act, "fb")).some((p) => p.id === pageId)
    )
      throw Error("Página fuera de la cuenta.");
    parent = id.parse(pageId);
  }
  const fields =
    type === "ig" ? "id,username" : type === "video" ? "id,title" : "id,name";
  const rows = await allPages(
    (params) => call(parent + "/" + edges[type], params),
    { fields },
  );
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name || row.username || row.title || row.id),
  }));
}
export function inventory(call: MetaCall, act: string): Promise<Audience[]> {
  return allPages((params) => call(account(act) + "/customaudiences", params), {
    fields:
      "id,name,subtype,rule,retention_days,lookalike_spec,delivery_status,operation_status,approximate_count_lower_bound,approximate_count_upper_bound",
  });
}
export function expand(batch: z.infer<typeof request>["batch"]) {
  const items: Item[] = [],
    missing: string[] = [];
  if ("items" in batch) return { items: batch.items, missing };
  if (batch.preset !== "lookalike_standard") {
    for (const days of [30, 90, 365]) {
      if (batch.ig)
        items.push({
          type: "ig",
          event: "ig_business_profile_engaged",
          sourceId: batch.ig,
          days,
        });
      if (batch.fb)
        items.push({
          type: "fb",
          event: "page_engaged",
          sourceId: batch.fb,
          days,
        });
    }
    if (batch.pixel) {
      const sourceId = batch.pixel;
      for (const days of [30, 90, 180])
        items.push({ type: "web", event: "PageView", days, sourceId });
      items.push(
        { type: "web", event: "Purchase", days: 180, sourceId, key: "buyers" },
        { type: "web", event: "AddToCart", days: 30, sourceId },
        { type: "web", event: "InitiateCheckout", days: 30, sourceId },
      );
    }
    for (const field of ["ig", "fb", "pixel"] as const)
      if (!batch[field]) missing.push(field);
  }
  if (batch.preset !== "remarketing_standard")
    for (const [from, to] of ranges)
      items.push({
        type: "similar",
        from,
        to,
        country: batch.country,
        origin: batch.preset === "full_funnel" ? "@buyers" : batch.origin,
      });
  if (!items.length) throw Error("Indicá al menos una fuente.");
  return { items, missing };
}
export function parameters(entry: Entry, seed?: string) {
  const { name, spec: s } = entry;
  if (s.type === "csv")
    return {
      name,
      subtype: "CUSTOM",
      customer_file_source: "USER_PROVIDED_ONLY",
    };
  if (s.type === "similar")
    return {
      name,
      subtype: "LOOKALIKE",
      origin_audience_id: id.parse(seed),
      lookalike_spec: {
        country: s.country,
        ratio: s.to / 100,
        ...(s.from ? { starting_ratio: s.from / 100 } : {}),
      },
    };
  if (s.type === "video")
    return {
      name,
      subtype: "ENGAGEMENT",
      prefill: true,
      retention_days: s.days,
      rule: [
        {
          object_id: s.sourceId,
          event_name:
            s.percent === 95
              ? "video_completed"
              : "video_view_" + s.percent + "_percent",
        },
      ],
    };
  const type = { web: "pixel", ig: "ig_business", fb: "page", form: "lead" }[
    s.type
  ];
  const rule = (value: string) => ({
    operator: "or",
    rules: [
      {
        event_sources: [{ id: s.sourceId, type }],
        retention_seconds: s.days * 86400,
        filter: {
          operator: "and",
          filters: [{ field: "event", operator: "eq", value }],
        },
      },
    ],
  });
  const abandoned = s.event === "abandoned_cart";
  return {
    name,
    rule: {
      inclusions: rule(abandoned ? "AddToCart" : s.event),
      ...(abandoned ? { exclusions: rule("Purchase") } : {}),
    },
  };
}
export function duplicate(entry: Entry, rows: Audience[], seed?: string) {
  const s = entry.spec;
  const expected = parameters(entry, seed);
  const match = rows.find((row) => {
    if (s.type === "csv") return false;
    if (s.type === "similar") {
      const spec = row.lookalike_spec;
      return (
        spec?.country === s.country &&
        spec.ratio === s.to / 100 &&
        (spec.starting_ratio ?? 0) === s.from / 100 &&
        spec.origin?.length === 1 &&
        String(spec.origin[0].id) === seed
      );
    }
    let rule = row.rule;
    try {
      if (typeof rule === "string") rule = JSON.parse(rule);
    } catch {
      return false;
    }
    return (
      (s.type !== "video" || row.retention_days === s.days) &&
      stableStringify(rule) === stableStringify(expected.rule)
    );
  });
  if (match) return match.id;
  if (rows.some((row) => row.name === entry.name))
    throw Error(
      "Ya existe ese nombre con configuración sin verificar: " + entry.name,
    );
}
export async function prepareEntries(
  call: MetaCall,
  act: string,
  items: Item[],
  rows: Audience[],
) {
  const entries: Entry[] = [];
  const keys = new Map<string, Entry>();
  for (const spec of items) {
    let entry: Entry;
    let seed: string | undefined;
    if (spec.type === "similar") {
      if (spec.from >= spec.to) throw Error("Rango de similitud inválido.");
      const base = keys.get(spec.origin);
      seed = base ? base.existing : spec.origin;
      if (
        !base &&
        !rows.some((row) => row.id === seed && row.subtype !== "LOOKALIKE")
      )
        throw Error("Origen inexistente o inválido en esta cuenta.");
      entry = {
        spec,
        name: [
          "LAL",
          spec.from + "-" + spec.to + "%",
          spec.country,
          base?.name || seed,
        ].join(" | "),
      };
    } else if (spec.type === "csv") {
      const csv = await readContacts(spec.file);
      entry = {
        spec,
        name: "CA | CRM | " + spec.file.slice(0, -4),
        count: csv.data.length,
        fingerprint: csv.fingerprint,
      };
    } else {
      const choices = await listSources(
        call,
        act,
        spec.type,
        spec.type === "form" ? spec.pageId : undefined,
      );
      if (!choices.some((source) => source.id === spec.sourceId))
        throw Error("Fuente fuera de la cuenta: " + spec.sourceId);
      entry = {
        spec,
        name: [
          "CA",
          spec.type.toUpperCase(),
          spec.type === "video" ? spec.percent + "%" : spec.event,
          spec.days + "D",
          spec.sourceId,
        ].join(" | "),
      };
    }
    if (
      entries.some(
        (other) =>
          other.name === entry.name ||
          (entry.fingerprint && other.fingerprint === entry.fingerprint),
      )
    )
      throw Error("Público repetido en el lote.");
    if (spec.type !== "similar" || seed)
      entry.existing = duplicate(entry, rows, seed);
    if ("key" in spec && spec.key) {
      if (keys.has("@" + spec.key)) throw Error("Referencia repetida.");
      keys.set("@" + spec.key, entry);
    }
    entries.push(entry);
  }
  return entries;
}
