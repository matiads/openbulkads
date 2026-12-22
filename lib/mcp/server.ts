import type { McpTool } from "./protocol";
import { serverContext, type McpContext } from "./context";
import type { McpRole } from "./auth";
import { readTools } from "./tools-read";
import { driveTools } from "./tools-drive";
import { approvalTools, runTools } from "./tools-run";

// Every tool the MCP endpoint exposes. There is deliberately no tool to activate or delete.
export const mcpTools: McpTool<McpContext>[] = [...readTools, ...driveTools(), ...runTools];
// Approving is a separate key: the agent that prepares a load can never approve it.
export const toolsFor = (role: McpRole | undefined) => (role === "approver" ? approvalTools : role === "operator" ? mcpTools : []);
export const mcpContext = serverContext;
