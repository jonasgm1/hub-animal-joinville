import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  checkPublicAddress,
  lookupCep,
  normalizeCep,
} from "../src/catalog-cep.ts";

async function main() {
  const [section, slug, input, confirmation, ...extra] = process.argv.slice(2);
  const cep = normalizeCep(input ?? "");
  if (
    !["services", "events"].includes(section) ||
    !slug ||
    !cep ||
    confirmation !== "--local-publico-confirmado" ||
    extra.length
  ) {
    throw new Error(
      "Uso: npm run revisar:cep -- <services|events> <slug> <CEP> --local-publico-confirmado",
    );
  }
  const seed = JSON.parse(
    await readFile(new URL("../data/seed.json", import.meta.url), "utf8"),
  );
  const entry = seed[section].find((item) => item.slug === slug);
  const address = section === "services" ? entry?.address : entry?.location;
  if (!address)
    throw new Error("Local não encontrado no catálogo de curadoria.");

  const directory = new URL("../.cache/cep/", import.meta.url);
  const file = new URL(cep + ".json", directory);
  let cached;
  try {
    cached = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  const age = Date.now() - Date.parse(cached?.fetchedAt);
  const fresh = cached?.cep === cep && age >= 0 && age < 30 * 86400000;
  const record = fresh ? cached : await lookupCep(cep);
  if (!record)
    throw new Error(
      "CEP sem resposta válida. Preserve o cadastro e confira o local na fonte original.",
    );
  if (!fresh) {
    await mkdir(directory, { recursive: true });
    const temporary = new URL(cep + "." + randomUUID() + ".tmp", directory);
    await writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
    await rename(temporary, file);
  }
  console.log(
    JSON.stringify(
      {
        slug,
        address,
        ...record,
        cache: fresh,
        review: checkPublicAddress(record, address),
        note: "Confira rua, número, bairro e município na fonte pública do local antes de editar o catálogo. O CEP não identifica número nem coordenadas.",
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
