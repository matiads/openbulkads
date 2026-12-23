import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicAddress, openLink, type Fetcher } from "../lib/public-link";

const answer = (status: number, body = "", location?: string): Fetcher => async () => ({ status, body, location });

test("only addresses of the public internet are allowed", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "100.100.1.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd7a:115c:a1e0::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "nada"]) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("a private address is never opened, directly or by name", async () => {
  for (const link of ["https://127.0.0.1/", "https://[::1]/", "https://2130706433/", "https://localhost/"]) assert.deepEqual(await openLink(link), { result: "unsure", note: "el enlace no es público" }, link);
});

test("only a page that clearly does not exist is missing", async () => {
  assert.equal((await openLink("https://a.example", answer(404))).result, "missing");
  assert.equal((await openLink("https://a.example", answer(410))).result, "missing");
  for (const status of [403, 429, 500, 503]) assert.equal((await openLink("https://a.example", answer(status))).result, "unsure");
  assert.equal((await openLink("no es un enlace")).result, "missing");
  assert.deepEqual(await openLink("https://a.example", answer(200, "<title> FC 27\n PS5 </title>")), { result: "ok", note: "abre bien", title: "FC 27 PS5" });
  assert.equal((await openLink("https://a.example", answer(200, "<title>Página no encontrada</title>"))).result, "unsure");
  assert.equal((await openLink("https://a.example", async () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); })).result, "missing");
  assert.equal((await openLink("https://a.example", async () => { throw new Error("timeout"); })).result, "unsure");
});

test("redirects are followed with a limit and never out of https", async () => {
  const seen: string[] = [];
  const hop: Fetcher = async (url) => { seen.push(url.href); return url.pathname === "/fin" ? { status: 200, body: "" } : { status: 301, body: "", location: "/fin" }; };
  assert.equal((await openLink("http://a.example/x", hop)).result, "ok");
  assert.deepEqual(seen, ["https://a.example/x", "https://a.example/fin"]);
  assert.equal((await openLink("https://a.example", answer(302, "", "/"))).result, "unsure");
  for (const to of ["ftp://a.example/", "https://a.example:8443/", "https://u:p@a.example/"]) assert.match((await openLink("https://a.example", answer(302, "", to))).note, /no se puede abrir/);
});
