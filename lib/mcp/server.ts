import type { McpTool } from "./protocol";
import { serverContext, type McpContext } from "./context";
import type { McpRole } from "./auth";
import { readTools } from "./tools-read";
import { driveTools } from "./tools-drive";
import { approvalTools, runTools } from "./tools-run";
import { statusTools } from "./tools-status";

// What the agent that prepares loads can use. There is deliberately no tool to activate, pause or delete.
export const mcpTools: McpTool<McpContext>[] = [...readTools, ...driveTools(), ...runTools];
// Approving is a separate key: the agent that prepares a load can never approve it.
// Turning ads on and off is a separate switch of that key, off by default, with the reads needed to find an ad.
export const statusChangesEnabled = (env: Record<string, string | undefined> = process.env) => env.MCP_STATUS_CHANGES === "true";
const FIND_AD = ["get_limits", "list_accounts", "list_campaigns", "list_ads"];
const approverWithStatus = [...approvalTools, ...readTools.filter((tool) => FIND_AD.includes(tool.name)), ...statusTools];
export const toolsFor = (role: McpRole | undefined, env?: Record<string, string | undefined>) =>
  role === "approver" ? (statusChangesEnabled(env) ? approverWithStatus : approvalTools) : role === "operator" ? mcpTools : [];
export const mcpContext = serverContext;
