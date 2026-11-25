import type { McpTool } from "./protocol";
import { serverContext, type McpContext } from "./context";
import { readTools } from "./tools-read";
import { driveTools } from "./tools-drive";

// Every tool the MCP endpoint exposes. There is deliberately no tool to activate or delete.
export const mcpTools: McpTool<McpContext>[] = [...readTools, ...driveTools()];
export const mcpContext = serverContext;
