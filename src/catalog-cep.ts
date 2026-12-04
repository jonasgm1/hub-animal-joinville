export interface CepRecord {
  cep: string;
  street: string;
  district: string;
  city: string;
  state: string;
  source: string;
  fetchedAt: string;
}

const providers = [
  {
    url: (cep: string) => `https://viacep.com.br/ws/${cep}/json/`,
    fields: ["logradouro", "bairro", "localidade", "uf"],
  },
  {
    url: (cep: string) => `https://brasilapi.com.br/api/cep/v1/${cep}`,
    fields: ["street", "neighborhood", "city", "state"],
  },
] as const;

export function normalizeCep(value: string) {
  const cep = value.trim();
  return /^\d{5}-?\d{3}$/.test(cep) ? cep.replace("-", "") : null;
}

export function checkPublicAddress(record: CepRecord, address: string) {
  const normalize = (value: string) =>
    value
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  if (normalize(record.city) !== "joinville" || record.state !== "SC")
    return "municipio-divergente";
  const existingCep = address.match(/\b\d{5}-?\d{3}\b/)?.[0];
  if (existingCep && normalizeCep(existingCep) !== record.cep)
    return "cep-divergente";
  if (!record.street || !record.district) return "cep-generico-ou-incompleto";
  // An address may be abbreviated or use the venue name. A lexical match
  // only helps triage discrepancies and never confirms a street number.
  const current = " " + normalize(address) + " ";
  if (!current.includes(" " + normalize(record.street) + " "))
    return "logradouro-requer-revisao";
  return "conferencia-manual";
}

export async function lookupCep(
  input: string,
  request = fetch,
): Promise<CepRecord | null> {
  const cep = normalizeCep(input);
  if (!cep) throw new Error("Informe um CEP de oito dígitos.");
  for (const provider of providers) {
    const source = provider.url(cep);
    try {
      const response = await request(source, {
        signal: AbortSignal.timeout(4000),
        redirect: "error",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const body: unknown = await response.json();
      if (!body || typeof body !== "object") continue;
      const data = body as Record<string, unknown>;
      if (data.erro === true || data.erro === "true") continue;
      if (typeof data.cep !== "string" || normalizeCep(data.cep) !== cep)
        continue;
      const [street, district, city, state] = provider.fields.map((key) =>
        typeof data[key] === "string" ? data[key].trim() : "",
      );
      if (!city || !/^[A-Z]{2}$/.test(state)) continue;
      return {
        cep,
        street,
        district,
        city,
        state,
        source,
        fetchedAt: new Date().toISOString(),
      };
    } catch {
      // A single editorial lookup can fall back once to the second provider.
    }
  }
  return null;
}
