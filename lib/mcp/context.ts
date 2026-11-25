// What every MCP tool gets: the owner bound to MCP_TOKEN and a Meta caller that honors
// the same per-owner cooldown as the UI. Resolved lazily so initialize/tools/list never touch Meta.
export type MetaCall = (path: string, params?: Record<string, unknown>, method?: string) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type McpSession = { user: string; call: MetaCall; selectedAccounts(): Promise<string[] | null> };
export type McpContext = { resolve(): Promise<McpSession> };

export async function ownerFromEnv(env: Record<string, string | undefined> = process.env): Promise<string> {
  const email = env.MCP_OWNER_EMAIL?.trim().toLowerCase();
  if (!email) throw new Error("Configurá MCP_OWNER_EMAIL con el email del usuario de OpenBulkAds que usa el MCP.");
  const { auth } = await import("../auth");
  const found = await (await auth.$context).internalAdapter.findUserByEmail(email);
  if (!found?.user?.id) throw new Error("MCP_OWNER_EMAIL no corresponde a ningún usuario de OpenBulkAds.");
  return found.user.id;
}

export function serverContext(): McpContext {
  let session: Promise<McpSession> | undefined;
  return {
    resolve() {
      session ||= (async () => {
        const [{ meta }, { settings, selectedAccounts }] = await Promise.all([import("../server"), import("../settings")]);
        const user = await ownerFromEnv();
        return { user, call: await meta(user), selectedAccounts: async () => selectedAccounts((await settings(user)).selected_accounts) };
      })();
      return session;
    },
  };
}
