import { expect, it, vi } from "vitest";
import {
  checkPublicAddress,
  lookupCep,
  normalizeCep,
} from "../src/catalog-cep";

const cep = "89201000";
const via = {
  cep: "89201-000",
  localidade: "Joinville",
  uf: "SC",
  bairro: "Centro",
  logradouro: "Rua Exemplo",
};

it("valida o CEP antes de consultar e identifica divergências do catálogo", async () => {
  expect(normalizeCep("89201-000")).toBe(cep);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(via));
  await expect(lookupCep("89201/000", fetcher)).rejects.toThrow("oito dígitos");
  expect(fetcher).not.toHaveBeenCalled();
  const found = (await lookupCep(cep, fetcher))!;
  expect(found.source).toBe("https://viacep.com.br/ws/89201000/json/");
  expect(found.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(checkPublicAddress(found, "Rua Exemplo, 55")).toBe(
    "conferencia-manual",
  );
  expect(checkPublicAddress(found, "Rua Outra")).toBe(
    "logradouro-requer-revisao",
  );
  expect(checkPublicAddress(found, "Rua Exemplo, CEP 89201-100")).toBe(
    "cep-divergente",
  );
});

it("usa BrasilAPI como alternativa em caso de timeout", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new DOMException("Timeout", "TimeoutError"))
    .mockResolvedValueOnce(
      Response.json({
        cep,
        street: "Rua Exemplo",
        neighborhood: "Centro",
        city: "Joinville",
        state: "SC",
      }),
    );
  const found = await lookupCep(cep, fetcher);
  expect(found?.source).toBe("https://brasilapi.com.br/api/cep/v1/89201000");
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    redirect: "error",
    signal: expect.any(AbortSignal),
  });
});

it("distingue CEP genérico de município divergente e preserva o resultado para revisão", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ...via, logradouro: "", bairro: "" }),
    )
    .mockResolvedValueOnce(Response.json({ ...via, localidade: "Araquari" }));
  expect(
    checkPublicAddress((await lookupCep(cep, fetcher))!, "Rua Exemplo"),
  ).toBe("cep-generico-ou-incompleto");
  expect(
    checkPublicAddress((await lookupCep(cep, fetcher))!, "Rua Exemplo"),
  ).toBe("municipio-divergente");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("recusa respostas de CEP diferente e falha sem sugerir dados inventados", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ...via, cep: "00000-000" }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await lookupCep(cep, fetcher)).toBeNull();
});
