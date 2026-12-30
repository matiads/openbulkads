import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function contacts(csv: string) {
  const [header, ...rows] = csv.trim().toLowerCase().split(/\r?\n/);
  const schema = header.split(",").map((key) => key.trim().toUpperCase());
  if (
    !["EMAIL", "PHONE", "EMAIL,PHONE", "PHONE,EMAIL"].includes(schema.join(","))
  )
    throw Error("Usá encabezado email, phone o email,phone.");
  if (!rows.length || rows.length > 10000)
    throw Error("El CSV debe tener de 1 a 10.000 filas.");
  const unique = new Set<string>();
  for (const row of rows) {
    const fields = row.split(",");
    if (fields.length !== schema.length)
      throw Error("Cantidad de columnas incorrecta.");
    const hashes = fields.map((field, i) => {
      const text = field.trim().replace(/^"([^"]*)"$/, "$1");
      if (schema[i] === "EMAIL" && /^[^@\s"]+@[^@\s"]+\.[^@\s"]+$/.test(text))
        return digest(text);
      const phone = text.replace(/[ ()-]/g, "");
      if (schema[i] === "PHONE" && /^\+?[1-9]\d{6,14}$/.test(phone))
        return digest(phone.replace(/^\+/, ""));
      throw Error("Revisá los emails y teléfonos con código de país del CSV.");
    });
    unique.add(hashes.join(","));
  }
  const data = Array.from(unique)
    .sort()
    .map((row) => row.split(","));
  return {
    schema,
    data,
    fingerprint: digest(JSON.stringify({ schema, data })),
  };
}
export async function readContacts(
  file: string,
  root = process.env.MCP_FILES_ROOT,
) {
  if (!root || !isAbsolute(root) || !/^[a-zA-Z0-9_-]{1,80}\.csv$/.test(file))
    throw Error("Usá un CSV en la raíz de archivos compartidos.");
  const handle = await open(
    join(await realpath(root), file),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw Error("CSV inaccesible.");
  });
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 2000000)
      throw Error("Se requiere un CSV de hasta 2 MB.");
    return contacts(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}
