import { z } from "zod";
import { listDriveFolder } from "../drive-folder";
import { isWithinMediaLimit, mediaLimitMb } from "../media-limit";
import { parseArgs } from "./tools-read";
import type { McpTool } from "./protocol";
import type { McpContext } from "./context";

const UNITS: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };
// Drive renders sizes like "753.1 MB"; an unparsable size is never flagged.
const bytes = (size?: string) => {
  const m = /^([\d.]+)\s*(B|KB|MB|GB)$/i.exec(size || "");
  return m ? Number(m[1]) * UNITS[m[2].toUpperCase()] : undefined;
};

export function driveTools(fetchImpl: typeof fetch = fetch): McpTool<McpContext>[] {
  return [
    {
      name: "list_drive_folder",
      description: "Lista las imágenes (JPG/PNG) y videos (MP4/MOV) de una carpeta pública de Google Drive, con su link de archivo para plan_campaign. Marca tooLarge los que superan el límite de OpenBulkAds. Las subcarpetas se listan aparte y no se recorren. Si la carpeta no se puede leer, pedile al usuario los links de cada archivo.",
      inputSchema: { type: "object", properties: { folder: { type: "string", description: "Link de la carpeta de Drive o su ID" } }, required: ["folder"], additionalProperties: false },
      async run(args) {
        const input = parseArgs(z.object({ folder: z.string().min(1) }), args);
        const folder = await listDriveFolder(input.folder, fetchImpl);
        return {
          ...folder,
          limitMb: mediaLimitMb(),
          files: folder.files.map((file) => {
            const size = bytes(file.size);
            return { ...file, tooLarge: size !== undefined && !isWithinMediaLimit(size) };
          }),
        };
      },
    },
  ];
}
