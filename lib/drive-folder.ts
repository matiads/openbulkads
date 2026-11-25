// Lists a public Google Drive folder by reading the page Drive renders for anonymous visitors.
// No Google API or OAuth yet (docs/mcp.md): if the page cannot be read, callers fall back to per-file links.

export type DriveFile = { id: string; name: string; type: "image" | "video"; size?: string; link: string };
export type DriveFolder = { folderId: string; files: DriveFile[]; folders: { id: string; name: string }[]; skipped: string[] };

const FALLBACK = "No pude leer la carpeta de Drive. Revisá que esté compartida como \"Cualquier persona con el enlace\" o pasá los links de cada archivo.";
const ID = /^[A-Za-z0-9_-]{20,80}$/;

export function folderIdFromUrl(input: string): string {
  const value = input.trim();
  if (ID.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Eso no es un link de carpeta de Drive.");
  }
  const fromPath = /\/folders\/([A-Za-z0-9_-]{20,80})/.exec(url.pathname)?.[1];
  const fromQuery = url.pathname === "/open" ? url.searchParams.get("id") : null;
  const id = fromPath || fromQuery;
  if (url.hostname !== "drive.google.com" || !id || !ID.test(id)) throw new Error("Eso no es un link de carpeta de Drive.");
  return id;
}

const decode = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export function parseFolderHtml(html: string): Omit<DriveFolder, "folderId"> {
  const out: Omit<DriveFolder, "folderId"> = { files: [], folders: [], skipped: [] };
  const byId = new Map<string, DriveFile>();
  // Each listing cell starts with class="JxSEve". Name, modified and size cells all carry the
  // row's data-id, so metadata cells are told apart by their label.
  for (const segment of html.split('class="JxSEve"').slice(1)) {
    const label = decode(/^\s*aria-label="([^"]*)"/.exec(segment)?.[1] || "");
    const id = /data-id="([A-Za-z0-9_-]{20,80})"/.exec(segment)?.[1];
    if (/^(Size\b|Modified\b|Last modified\b|Owner\b|Opened\b)/.test(label)) {
      // Metadata cells have no data-id of their own (a later data-id belongs to the next row);
      // their ssk attribute names the row: ssk='5:auSv137:<id>-0-1'.
      const size = /^Size: ([^\n]+)/.exec(label)?.[1];
      const ssk = /^\s*aria-label="[^"]*"[^>]*?ssk='([^']*)'/.exec(segment)?.[1] || "";
      const file = out.files.find((candidate) => ssk.includes(`:${candidate.id}-`));
      if (size && file && !file.size) file.size = size.trim();
      continue;
    }
    if (!id || byId.has(id)) continue;
    if (label.endsWith(" Shared folder")) {
      out.folders.push({ id, name: label.slice(0, -" Shared folder".length) });
      continue;
    }
    const media = /^(.+?\.(jpe?g|png|mp4|mov))(?=\s)/i.exec(label);
    if (!media) {
      out.skipped.push(/^(.+?\.\w{2,5})(?=\s)/.exec(label)?.[1] || label);
      continue;
    }
    const file: DriveFile = { id, name: media[1], type: /^(mp4|mov)$/i.test(media[2]) ? "video" : "image", link: `https://drive.google.com/file/d/${id}/view` };
    byId.set(id, file);
    out.files.push(file);
  }
  return out;
}

export async function listDriveFolder(input: string, fetchImpl: typeof fetch = fetch): Promise<DriveFolder> {
  const folderId = folderIdFromUrl(input);
  let html = "";
  try {
    const response = await fetchImpl(`https://drive.google.com/drive/folders/${folderId}`, {
      headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36", "Accept-Language": "en" },
      signal: AbortSignal.timeout(30000),
    });
    if (response.ok) html = await response.text();
  } catch {
    // Network failures take the same fallback as a private folder.
  }
  const parsed = parseFolderHtml(html);
  if (!parsed.files.length && !parsed.folders.length) throw new Error(FALLBACK);
  return { folderId, ...parsed };
}
