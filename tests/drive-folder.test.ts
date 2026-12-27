import { test } from "node:test";
import assert from "node:assert/strict";
import { folderIdFromUrl, parseFolderHtml, listDriveFolder } from "../lib/drive-folder";

// Shape of the public folder page Drive renders for anonymous visitors (trimmed).
const row = (id: string, label: string, size: string) =>
  `<div class="JxSEve" aria-label="${label}" data-handled-by-drag-and-drop="true" ssk='5:auSv138:${id}-0-16'><i></i><div class=" i92Sbe a65Cwf" ssk='6:by9fbe38:${id}-0-16' data-id="${id}"></div></div>` +
  `<div class="JxSEve" aria-label="Modified 2:27 p.m." ssk='5:x:${id}-0-17'><div data-id="${id}"></div></div>` +
  // The size cell has no data-id of its own; the next row's data-id follows it before the next cell.
  `<div class="JxSEve" aria-label="${size}" data-tooltip="${size}" ssk='5:auSv137:${id}-0-1'><span>x</span></div></td></tr><tr data-id="1nextrowxxxxxxxxxxxxxxxxxxxxxxxx">`;
const FOLDER = "1examplefolderxxxxxxxxxxxxxxxxx";
const html = `<html><body>${row("1examplesubfolderxxxxxxxxxxxxxx", "TIENDA Shared folder", "Size not available")}${row("1exampleimagexxxxxxxxxxxxxxxxxx", "Demo Sale - Sample Shirt-1.jpg Image Shared", "Size: 3.5 MB&#10;Storage used: 3.5 MB")}${row("1examplevideoxxxxxxxxxxxxxxxxxx", "Demo Sale-Sample Shirt-Video.mp4 Video Shared", "Size: 36.3 MB")}${row("1examplepromoxxxxxxxxxxxxxxxxxx", "Pack &amp; promo.PNG Image Shared", "Size: 900 KB")}${row("1docxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "Brief.pdf PDF Shared", "Size: 1 MB")}</body></html>`;

test("folder links in every common shape resolve to the folder ID", () => {
  for (const url of [
    `https://drive.google.com/drive/folders/${FOLDER}`,
    `https://drive.google.com/drive/u/1/folders/${FOLDER}?usp=sharing`,
    `https://drive.google.com/open?id=${FOLDER}`,
    FOLDER,
  ]) assert.equal(folderIdFromUrl(url), FOLDER);
  assert.throws(() => folderIdFromUrl("https://example.com/folders/abc"), /carpeta de Drive/);
  assert.throws(() => folderIdFromUrl(`https://drive.google.com/file/d/${FOLDER}/view`), /carpeta de Drive/);
});

test("the public folder page yields images and videos with ID, size and a file link; subfolders and other files are listed apart", () => {
  assert.deepEqual(parseFolderHtml(html), {
    files: [
      { id: "1exampleimagexxxxxxxxxxxxxxxxxx", name: "Demo Sale - Sample Shirt-1.jpg", type: "image", size: "3.5 MB", link: "https://drive.google.com/file/d/1exampleimagexxxxxxxxxxxxxxxxxx/view" },
      { id: "1examplevideoxxxxxxxxxxxxxxxxxx", name: "Demo Sale-Sample Shirt-Video.mp4", type: "video", size: "36.3 MB", link: "https://drive.google.com/file/d/1examplevideoxxxxxxxxxxxxxxxxxx/view" },
      { id: "1examplepromoxxxxxxxxxxxxxxxxxx", name: "Pack & promo.PNG", type: "image", size: "900 KB", link: "https://drive.google.com/file/d/1examplepromoxxxxxxxxxxxxxxxxxx/view" },
    ],
    folders: [{ id: "1examplesubfolderxxxxxxxxxxxxxx", name: "TIENDA" }],
    skipped: ["Brief.pdf"],
  });
});

test("an unreadable or empty folder fails with the per-file link fallback", async () => {
  const fallback = /pasá los links de cada archivo/;
  await assert.rejects(listDriveFolder(FOLDER, async () => new Response("denied", { status: 404 })), fallback);
  await assert.rejects(listDriveFolder(FOLDER, async () => new Response("<html>Sign in</html>", { status: 200 })), fallback);
  await assert.rejects(listDriveFolder(FOLDER, async () => { throw new Error("network down"); }), fallback);
});

test("listDriveFolder fetches the public page of that folder only", async () => {
  const seen: string[] = [];
  const result = await listDriveFolder(`https://drive.google.com/drive/u/1/folders/${FOLDER}`, async (url) => { seen.push(String(url)); return new Response(html, { status: 200 }); });
  assert.deepEqual(seen, [`https://drive.google.com/drive/folders/${FOLDER}`]);
  assert.equal(result.folderId, FOLDER);
  assert.equal(result.files.length, 3);
});
