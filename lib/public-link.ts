import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

// Opens an ad's landing page the way a visitor would. The address comes from an ad, so it must never
// reach the server's own network: every address is checked at connection time, also after a redirect.
export type LinkResult = { result: "ok" | "missing" | "unsure"; note: string; title?: string };
const TIMEOUT_MS = 8_000, MAX_REDIRECTS = 5, MAX_BYTES = 256 * 1024;

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) blocked.addSubnet(net, bits, "ipv4");
// Global IPv6 is 2000::/3; the ranges inside it that wrap an IPv4 address or are documentation stay out.
const global6 = new BlockList(), wrapped6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) wrapped6.addSubnet(net, bits, "ipv6");
export function isPublicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  return family === 6 && global6.check(address, "ipv6") && !wrapped6.check(address, "ipv6");
}

class PrivateAddress extends Error {}
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, found) => {
    const addresses = found as LookupAddress[];
    if (error) return callback(error, "", 0);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return callback(new PrivateAddress(), "", 0);
    if (options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

type Answer = { status: number; location?: string; body: string };
export type Fetcher = (url: URL) => Promise<Answer>;
const fetchPage: Fetcher = (url) => new Promise((resolve, reject) => {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) return reject(new PrivateAddress());
  const req = request(url, { lookup: publicLookup, agent: false, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": "Mozilla/5.0 (compatible; LinkCheck/1.0)", Accept: "text/html,*/*;q=0.5", "Accept-Encoding": "identity" } }, (res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = () => { resolve({ status: res.statusCode || 0, location: res.headers.location, body: Buffer.concat(chunks).toString("utf8") }); req.destroy(); };
    res.on("data", (chunk: Buffer) => { chunks.push(chunk); if ((size += chunk.length) >= MAX_BYTES) done(); });
    res.on("end", done);
    res.on("error", reject);
  });
  req.on("error", reject);
  req.end();
});

const pageTitle = (html: string) => (html.match(/<title[^>]*>([^<]{1,500})/i)?.[1] || "").replace(/\s+/g, " ").trim().slice(0, 100);

export async function openLink(link: string, fetcher: Fetcher = fetchPage): Promise<LinkResult> {
  let url: URL;
  try { url = new URL(link); } catch { return { result: "missing", note: "el enlace no es válido" }; }
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      // An old http link normally redirects to its secure version, so that is the one opened.
      if (url.protocol === "http:") url.protocol = "https:";
      if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return { result: "unsure", note: "el enlace no se puede abrir desde acá" };
      const page = await fetcher(url);
      if (page.status >= 300 && page.status < 400 && page.location) { url = new URL(page.location, url); continue; }
      if (page.status === 404 || page.status === 410) return { result: "missing", note: `la página no existe (error ${page.status})` };
      // Shops often turn robots away, so any other error is not proof that customers see it broken.
      if (page.status < 200 || page.status >= 300) return { result: "unsure", note: `la página respondió con error ${page.status}: abrila para confirmar` };
      const title = pageTitle(page.body);
      if (/\b404\b|not found|no encontrad[oa]|no existe/i.test(title)) return { result: "unsure", note: `la página parece no existir: se llama "${title}"`, title };
      return { result: "ok", note: "abre bien", ...(title ? { title } : {}) };
    }
    return { result: "unsure", note: "la página redirige demasiadas veces" };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOTFOUND") return { result: "missing", note: "el sitio no existe" };
    return { result: "unsure", note: e instanceof PrivateAddress ? "el enlace no es público" : "la página no respondió a tiempo: abrila para confirmar" };
  }
}
