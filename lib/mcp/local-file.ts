import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { MAX_MEDIA_BYTES, uploadTooLargeMessage } from "../media-limit";
import type { MediaStore } from "../media/storage";

export type LocalFile = { name: string; size: number; type: "image" | "video"; contentType: string };
export type LocalFiles = {
  inspect(path: string): Promise<LocalFile>;
  // Copies the file into the media store and returns its key. Every ad needs its own copy: the store drops it when the ad is done.
  store(path: string): Promise<string>;
  remove(key: string): Promise<void>;
};

// The content decides the type: names and extensions come from whoever sent the file.
function sniff(head: Buffer): Pick<LocalFile, "type" | "contentType"> | null {
  if (head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { type: "image", contentType: "image/jpeg" };
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: "image", contentType: "image/png" };
  const box = head.toString("latin1", 4, 8), brand = head.toString("latin1", 8, 12);
  if (box === "ftyp") {
    if (brand === "qt  ") return { type: "video", contentType: "video/quicktime" };
    // HEIC and AVIF photos share the container but are not videos.
    return /^(iso|mp4|avc|M4V|dash|MSNV|3gp)/.test(brand) ? { type: "video", contentType: "video/mp4" } : null;
  }
  return ["moov", "mdat", "wide"].includes(box) ? { type: "video", contentType: "video/quicktime" } : null;
}

export function localFiles(root: string | undefined, user: string, store: () => Promise<MediaStore>): LocalFiles | undefined {
  if (!root?.trim() || !isAbsolute(root)) return undefined;

  async function openAllowed(path: string): Promise<{ handle: FileHandle; file: LocalFile }> {
    const missing = () => new Error(`No se encontró el archivo ${basename(path)} en la carpeta de archivos compartidos.`);
    if (!isAbsolute(path) || path.includes("\0")) throw new Error("Pasá la ruta completa del archivo.");
    // Resolve links on both sides before comparing, so a link inside the folder cannot reach outside it.
    const [base, real] = await Promise.all([realpath(root!), realpath(path)]).catch(() => { throw missing(); });
    const inside = relative(base, real);
    if (!inside || inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside)) throw missing();
    const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => { throw missing(); });
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size) throw new Error(`${basename(path)} está vacío o no es un archivo.`);
      if (info.size > MAX_MEDIA_BYTES) throw new Error(uploadTooLargeMessage());
      const head = Buffer.alloc(12);
      await handle.read(head, 0, 12, 0);
      const kind = sniff(head);
      if (!kind) throw new Error(`${basename(path)} no es JPG, PNG, MP4 ni MOV.`);
      return { handle, file: { name: basename(path), size: info.size, ...kind } };
    } catch (e) {
      await handle.close();
      throw e;
    }
  }

  return {
    async inspect(path) {
      const { handle, file } = await openAllowed(path);
      await handle.close();
      return file;
    },
    async store(path) {
      const { handle, file } = await openAllowed(path);
      const stream = handle.createReadStream({ start: 0 });
      try {
        const key = `${user}/${crypto.randomUUID()}`;
        await (await store()).put(key, Readable.toWeb(stream) as ReadableStream<Uint8Array>, { httpMetadata: { contentType: file.contentType }, size: file.size });
        return key;
      } finally {
        stream.destroy();
      }
    },
    async remove(key) {
      await (await store()).delete(key);
    },
  };
}
