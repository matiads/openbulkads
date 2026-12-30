import { z } from "zod";
import type { MetaCall } from "./mcp/context";
import { inventory } from "./audiences";
const ids = z.array(z.string().regex(/^\d+$/)).max(50);
export const selection = z
  .strictObject({ include: ids, exclude: ids })
  .refine(({ include, exclude }) => {
    const all = [...include, ...exclude];
    return all.length > 0 && new Set(all).size === all.length;
  }, "Indicá al menos un público y evitá IDs repetidos o contradictorios.");
type Selection = z.infer<typeof selection>;
export async function checkSelection(
  call: MetaCall,
  act: string,
  selected: Selection,
) {
  const rows = await inventory(call, act);
  for (const id of [...selected.include, ...selected.exclude]) {
    const row = rows.find((a) => a.id === id);
    if (
      row?.delivery_status?.code !== 200 ||
      row.operation_status?.code !== 200
    )
      throw Error("Público no disponible en la cuenta: " + id);
  }
}
export async function targetingForCopy(
  call: MetaCall,
  setId: string,
  selected?: Selection,
) {
  if (!selected) return {};
  const { targeting, status } = await call(setId, {
    fields: "targeting,status",
  });
  if (!targeting || status !== "PAUSED")
    throw Error("Revisá la segmentación y el estado del conjunto nuevo.");
  return {
    targeting: {
      ...targeting,
      custom_audiences: selected.include.map((id) => ({ id })),
      excluded_custom_audiences: selected.exclude.map((id) => ({ id })),
    },
  };
}
export async function verifySelection(
  call: MetaCall,
  setId: string,
  selected?: Selection,
) {
  if (!selected) return;
  const { targeting } = await call(setId, { fields: "targeting" });
  const same = (actual: { id: string }[] = [], expected: string[]) =>
    actual.length === expected.length &&
    expected.every((id) => actual.some((a) => String(a.id) === id));
  if (
    !targeting ||
    !same(targeting.custom_audiences, selected.include) ||
    !same(targeting.excluded_custom_audiences, selected.exclude)
  )
    throw Error(
      "Meta no conservó los públicos aprobados. Revisá el conjunto en pausa.",
    );
}
