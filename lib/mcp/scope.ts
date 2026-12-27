import { account, MetaError } from "../meta-core";
import { MIN_TOKEN_LENGTH } from "./auth";

export function configuredMcpAccounts(value: string | undefined): string[] {
  const ids = (value || "").split(",").map((id) => id.trim()).filter(Boolean);
  return ids.every((id) => /^(act_)?\d+$/.test(id)) ? [...new Set(ids.map(account))] : [];
}

export function requireMcpAccount(accounts: readonly string[], id: string) {
  if (!/^(act_)?\d+$/.test(id) || !accounts.includes(account(id))) {
    throw new MetaError("La cuenta no está habilitada para esta conexión MCP.", 403);
  }
}

// A single-user install needs no configuration. With more users, guessing whose Meta token to use is not an option.
export function soleOwner(users: readonly { id: string }[]): string {
  if (!users.length) throw new Error("Todavía no hay usuario en OpenBulkAds. El titular tiene que completar /setup.");
  if (users.length > 1) throw new Error("Hay más de un usuario. Configurá MCP_OWNER_EMAIL con el email del que usa el MCP.");
  return users[0].id;
}

// MCP_ALLOWED_ACCOUNTS narrows what the owner chose in Configuración. Without the variable that choice is the
// scope, and an owner who never chose gives the agent nothing.
export function mcpAccounts(allowed: string | undefined, selected: readonly string[] | null): string[] {
  if (!allowed?.trim()) return [...(selected || [])];
  return configuredMcpAccounts(allowed).filter((id) => !selected || selected.includes(id));
}

export async function ownerFromEnv(env: Record<string, string | undefined> = process.env): Promise<string> {
  const email = env.MCP_OWNER_EMAIL?.trim().toLowerCase();
  const { auth, authPool } = await import("../auth");
  if (!email) return soleOwner((await authPool.query<{ id: string }>('SELECT id FROM "user" LIMIT 2')).rows);
  const found = await (await auth.$context).internalAdapter.findUserByEmail(email);
  if (!found?.user?.id) throw new Error("MCP_OWNER_EMAIL no corresponde a ningún usuario de OpenBulkAds.");
  return found.user.id;
}

export async function mcpStatus(user: string) {
  if ((process.env.MCP_TOKEN?.length || 0) < MIN_TOKEN_LENGTH) return { status: "disabled", accounts: [] };
  if (await ownerFromEnv().catch(() => null) !== user) return { status: "disabled", accounts: [] };
  const { settings, selectedAccounts } = await import("../settings");
  const selected = selectedAccounts((await settings(user)).selected_accounts);
  const accounts = mcpAccounts(process.env.MCP_ALLOWED_ACCOUNTS, selected);
  return { status: accounts.length ? "configured" : "no_accounts", accounts };
}
