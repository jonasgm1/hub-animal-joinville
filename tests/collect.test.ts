import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  announcedDay,
  announcedHours,
  announcedPlace,
  calendarEvents,
  collector,
  draftEvent,
  inJoinville,
  listingEvent,
  monitorSources,
  observe,
  organizationOf,
} from "../src/collect";
import { sameOccurrence } from "../src/model";

const fixture = (name: string) =>
  readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8");
const [events, service] = monitorSources;
const robots = fixture("pmj-robots.txt");
const search = fixture("pmj-busca.html");
const letter = fixture("pmj-carta.html");
const articleUrl =
  "https://www.joinville.sc.gov.br/noticias/cbea-realiza-feira-de-adocao-de-caes-filhotes-e-adultos-neste-domingo-em-joinville/";
const listing = `<main><h1>Buscando em Notícias</h1><p><a href="${articleUrl}">Feira de adoção</a></p></main>`;
const article =
  "<main><h1>Feira de adoção</h1><article><p>A agenda traz uma feira de adoção de animais de Joinville em 18/10, das 9h às 13h. A data final deve ser conferida com o organizador.</p></article></main>";
const html = (s: string) =>
  new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });
function route(changes: Record<string, () => Response> = {}) {
  return vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe("manual");
    if (changes[url]) return changes[url]();
    if (url.endsWith("/robots.txt"))
      return new Response(robots, {
        headers: { "content-type": "text/plain" },
      });
    if (url === service.url) return html(letter);
    if (url === events.url) return html(search);
    if (url === articleUrl) return html(article);
    throw Error("Solicitação inesperada.");
  });
}
const robotsUrl = "https://www.joinville.sc.gov.br/robots.txt";

describe("Coleta municipal", () => {
  it("seleciona anúncios de animais, lê a notícia e separa datas mencionadas da confirmação", async () => {
    const network = route();
    const observations = await observe(
      events,
      collector(network, { now: Date.UTC(2026, 9, 16) }),
    );
    expect(network.mock.calls.map(([url]) => url)).toEqual([
      robotsUrl,
      events.url,
      articleUrl,
    ]);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({ url: articleUrl });
    expect(observations[0].context).toContain(
      "Datas mencionadas no texto: 18/10",
    );
    expect(observations[0].context).toContain("9h, 13h");
  });
  it("ignora destinos externos e descarta links repetidos dentro da edição", async () => {
    const page = listing.replace(
      "</main>",
      `<a href="${articleUrl}">Feira de adoção</a><a href="https://example.org/noticias/feira/">Feira de adoção</a></main>`,
    );
    expect(
      await observe(events, route({ [events.url]: () => html(page) })),
    ).toHaveLength(1);
  });
  it("normaliza espaços, preserva o telefone e identifica edição de condições da carta", async () => {
    const initial = await observe(service, route());
    expect(initial[0].context).toContain("(47) 98880-1911");
    expect(initial).toEqual(
      await observe(
        service,
        route({
          [service.url]: () =>
            html(letter.replace("pode fazer", "pode   fazer")),
        }),
      ),
    );
    expect(initial).not.toEqual(
      await observe(
        service,
        route({
          [service.url]: () =>
            html(letter.replace("valor aplicável", "novo critério")),
        }),
      ),
    );
  });
  it("recusa destino não cadastrado antes da rede", async () => {
    const network = route();
    await expect(
      observe({ ...service, url: "https://outro.example/servicos/" }, network),
    ).rejects.toThrow("catálogo");
    expect(network).not.toHaveBeenCalled();
  });
  it("respeita bloqueio específico de agente e não lê conteúdo em seguida", async () => {
    const network = route({
      [robotsUrl]: () =>
        new Response(
          "User-agent: *\nAllow: /\n\nUser-agent: AnimalJoinville\nDisallow: /",
          { headers: { "content-type": "text/plain" } },
        ),
    });
    await expect(observe(service, network)).rejects.toThrow("bloqueada");
    expect(network).toHaveBeenCalledTimes(1);
  });
  it("recusa robots ilegível ou indisponível", async () => {
    for (const response of [
      new Response("temporário", { status: 503 }),
      new Response("Portal indisponível", {
        headers: { "content-type": "text/plain" },
      }),
    ]) {
      const network = route({ [robotsUrl]: () => response });
      await expect(observe(service, network)).rejects.toThrow();
      expect(network).toHaveBeenCalledTimes(1);
    }
  });
  it("rejeita redirecionamentos e o excesso de bytes no fluxo", async () => {
    await expect(
      observe(
        service,
        route({
          [service.url]: () => Response.redirect("https://example.org", 302),
        }),
      ),
    ).rejects.toThrow("302");
    await expect(
      observe(
        service,
        route({ [service.url]: () => html("a".repeat(717_000)) }),
      ),
    ).rejects.toThrow("limite");
  });
  it("interrompe execução se a listagem ou uma carta perder seções esperadas", async () => {
    for (const source of [service, events]) {
      const changed =
        source.kind === "events"
          ? "<main><h1>Notícias</h1></main>"
          : "<main><h1>Serviços</h1><article>Conteúdo inesperado</article></main>";
      await expect(
        observe(source, route({ [source.url]: () => html(changed) })),
      ).rejects.toThrow("Estrutura alterada");
    }
  });
  it("reconhece pesquisa sem resultados como uma coleta válida", async () => {
    const empty =
      "<main><h1>Buscando em Notícias</h1><p>Nenhum resultado encontrado.</p></main>";
    expect(
      await observe(events, route({ [events.url]: () => html(empty) })),
    ).toEqual([]);
  });
  it("falha sem retornar resultados parciais se a fonte individual falhar", async () => {
    await expect(
      observe(
        events,
        collector(
          route({ [articleUrl]: () => new Response("", { status: 429 }) }),
          { now: Date.UTC(2026, 9, 16) },
        ),
      ),
    ).rejects.toThrow("429");
  });
});

describe("Rascunhos de eventos a partir das notícias", () => {
  const body =
    "Neste domingo, o Centro de Bem-Estar Animal (CBEA) de Joinville realiza mais uma feira de adoção. O evento vai ocorrer das 9h às 13h, no hall de entrada da Arena Joinville (rua Inácio Bastos, 1.084 – Bucarein). Os animais são castrados.";
  it("calcula o dia anunciado a partir da data de publicação", () => {
    expect(announcedDay(body, "2026-08-06T20:52:35Z")).toBe("2026-08-09");
    expect(
      announcedDay(
        "no próximo sábado (22/8), das 8h às 16h",
        "2026-08-17T15:00:00Z",
      ),
    ).toBe("2026-08-22");
    expect(
      announcedDay("A feira será em 5 de janeiro.", "2026-12-20T15:00:00Z"),
    ).toBe("2027-01-05");
    expect(announcedDay("Sem data no texto.", "2026-08-06T20:52:35Z")).toBe(
      undefined,
    );
  });
  it("monta rascunho com horário de Joinville, local e fonte", () => {
    const d = draftEvent(
      "CBEA realiza feira de adoção neste domingo",
      body,
      articleUrl,
      "2026-08-06T20:52:35.000Z",
    )!;
    expect(d).toMatchObject({
      type: "Feira de adoção",
      start: "2026-08-09T12:00:00.000Z",
      end: "2026-08-09T16:00:00.000Z",
      organization: "cbea",
      sourceUrl: articleUrl,
      contact: articleUrl,
    });
    expect(d.location).toContain("Arena Joinville (rua Inácio Bastos");
  });
  it("não cria rascunho sem horário ou local explícito", () => {
    expect(
      draftEvent(
        "Feira de adoção",
        body.replace("das 9h às 13h", "pela manhã"),
        articleUrl,
        "2026-08-06T20:52:35.000Z",
      ),
    ).toBeUndefined();
    expect(
      draftEvent(
        "Feira de adoção",
        body.replace(/\(rua[^)]*\)/, ""),
        articleUrl,
        "2026-08-06T20:52:35.000Z",
      ),
    ).toBeUndefined();
  });
  it("anexa data de publicação e rascunho à observação da notícia", async () => {
    const page = `<html><head><meta property="article:published_time" content="2026-10-15T15:00:00+00:00" /></head><body><main><h1>CBEA realiza feira de adoção</h1><article><p>${body}</p></article></main></body></html>`;
    const [o] = await observe(
      events,
      collector(route({ [articleUrl]: () => html(page) }), {
        now: Date.UTC(2026, 9, 16),
      }),
    );
    expect(o.published).toBe("2026-10-15T15:00:00.000Z");
    expect(o.context).toContain("Publicada em: 2026-10-15");
    expect(o.drafts?.[0]?.start).toBe("2026-10-18T12:00:00.000Z");
  });
});

describe("Leitura de horários e locais escritos em português", () => {
  it("entende intervalos e horários de início", () => {
    expect(announcedHours("das 9h às 13h")).toMatchObject({
      start: "09:00",
      end: "13:00",
    });
    expect(announcedHours("das 8h30 às 12h")).toMatchObject({
      start: "08:30",
      end: "12:00",
    });
    expect(announcedHours("entre 14h e 18h30")).toMatchObject({
      start: "14:00",
      end: "18:30",
    });
    const open = announcedHours("O evento começa às 17h, com uma feira.");
    expect(open).toMatchObject({ start: "17:00" });
    expect(open?.end).toBeUndefined();
    expect(announcedHours("pela manhã")).toBeUndefined();
  });
  it("reconhece praças, parques e shoppings sem endereço entre parênteses", () => {
    expect(
      announcedPlace(
        "No próximo sábado (5/12), a Praça Nereu Ramos, no Centro de Joinville, recebe o encontro.",
      ),
    ).toBe("Praça Nereu Ramos, Centro");
    expect(
      announcedPlace("A feira será no Parque da Cidade a partir das 9h."),
    ).toBe("Parque da Cidade");
    expect(announcedPlace("Sem local informado.")).toBeUndefined();
  });
  it("publica evento com término estimado quando a notícia só informa o início", () => {
    const body =
      "No próximo sábado (5/12), a Praça Nereu Ramos, no Centro de Joinville, recebe o Dog Jingle Bell, encontro natalino de cães e tutores. O evento começa às 17h, com uma feira de adoção do Centro de Bem-Estar Animal (CBEA).";
    const d = draftEvent(
      "Dog Jingle Bell promove desfile natalino e feira de adoção",
      body,
      articleUrl,
      "2026-12-02T15:00:00.000Z",
    )!;
    expect(d).toMatchObject({
      start: "2026-12-05T20:00:00.000Z",
      end: "2026-12-05T23:00:00.000Z",
      endEstimated: true,
      location: "Praça Nereu Ramos, Centro, Joinville/SC",
      organization: "cbea",
      type: "Feira de adoção",
    });
  });
  it("não repete a cidade no endereço", () => {
    expect(inJoinville("Kartódromo de Joinville, Joinville")).toBe(
      "Kartódromo de Joinville, Joinville/SC",
    );
    expect(inJoinville("Shopping Mueller, Centro, Joinville/SC")).toBe(
      "Shopping Mueller, Centro, Joinville/SC",
    );
    expect(inJoinville("Sede do Abrigo, bairro Vila Nova, Joinville, SC")).toBe(
      "Sede do Abrigo, bairro Vila Nova, Joinville/SC",
    );
    expect(inJoinville("Praça da Bandeira")).toBe(
      "Praça da Bandeira, Joinville/SC",
    );
  });
  it("liga organizadores citados às organizações do catálogo", () => {
    expect(organizationOf("FRADA")).toBe("frada");
    expect(organizationOf("Turma do Gatil")).toBe("turma-do-gatil");
    expect(organizationOf("Centro de Bem-Estar Animal (CBEA)")).toBe("cbea");
    expect(organizationOf("Abrigo Animal")).toBe("abrigo-animal");
    expect(organizationOf("Grupo desconhecido")).toBeUndefined();
  });
});

describe("Calendário do shopping", () => {
  const mueller = monitorSources.find((s) => s.kind === "calendar")!;
  const page = `<article><h2>Confira a programação 2026</h2><p>Patinhas Carentes – 2º sábado de cada mês<br>14/11<br>12/12</p><p>Turma do Gatil – 3º sábado de cada mês (a partir de fevereiro)<br>21/11<br>19/12</p><h3>Serviço</h3><p>Onde: Piso térreo, próximo à Cassol</p><p>Horário: A partir das 10h</p><p>Valor: gratuito</p></article>`;
  it("transforma cada data futura em feira com o grupo, o local e o término estimado", () => {
    const { drafts } = calendarEvents(page, mueller, Date.UTC(2026, 11, 1));
    expect(drafts.map((d) => d.slug)).toEqual([
      "feira-patinhas-carentes-2026-12-12",
      "feira-turma-do-gatil-2026-12-19",
    ]);
    expect(drafts[1]).toMatchObject({
      title: "Feira de adoção da Turma do Gatil",
      organization: "turma-do-gatil",
      start: "2026-12-19T13:00:00.000Z",
      endEstimated: true,
      location: mueller.venue,
      collectedFrom: "calendário do Shopping Mueller",
    });
    expect(drafts[1].description).toContain("Piso térreo, próximo à Cassol");
  });
});

describe("Adotar.com.br", () => {
  const listing = monitorSources.find((s) => s.kind === "listing")!;
  const list = fixture("adotar-lista.html").replace("DATA", "20/12");
  const card = (
    start = "2026-12-20T08:30",
    end = "2026-12-20T12:00",
    city = "Joinville/SC",
  ) =>
    fixture("adotar-feira.html")
      .replace("START", start)
      .replace("END", end)
      .replace("CITY", city);
  const detailUrl =
    "https://adotar.com.br/feira-adocao/feira-de-teste-no-kartodromo";
  function network(detail = card()) {
    return vi.fn(async (url: string) => {
      if (url === "https://adotar.com.br/robots.txt")
        return new Response("User-agent: *\nDisallow: /api/\n", {
          headers: { "content-type": "text/plain" },
        });
      if (url === listing.url) return html(list);
      if (url === detailUrl) return html(detail);
      throw Error("Solicitação inesperada: " + url);
    });
  }
  it("lê só as feiras futuras de Joinville e publica a ficha h-event", async () => {
    const fetcher = network();
    const [o, ...rest] = await observe(listing, fetcher);
    expect(rest).toHaveLength(0);
    expect(fetcher.mock.calls.map(([u]) => u)).toEqual([
      "https://adotar.com.br/robots.txt",
      listing.url,
      detailUrl,
    ]);
    expect(o.drafts?.[0]).toMatchObject({
      start: "2026-12-20T11:30:00.000Z",
      end: "2026-12-20T15:00:00.000Z",
      location: "Kartódromo de Joinville, Joinville/SC",
      organizer: "FRADA",
      organization: "frada",
      contact: "https://www.instagram.com/p/exemplo/",
      sourceUrl: detailUrl,
      type: "Feira de adoção",
      collectedFrom: "Adotar.com.br",
    });
    expect(o.drafts?.[0].endEstimated).toBeUndefined();
  });
  it("não publica feira de outra cidade nem ficha sem horário", () => {
    expect(
      listingEvent(
        card(undefined, undefined, "São José/SC"),
        detailUrl,
        listing,
      ).drafts,
    ).toEqual([]);
    expect(
      listingEvent(card("2026-12-20", ""), detailUrl, listing).drafts,
    ).toEqual([]);
  });
  it("estima o término quando a ficha só informa o início", () => {
    const [d] = listingEvent(
      card("2026-12-20T17:00", ""),
      detailUrl,
      listing,
    ).drafts!;
    expect(d).toMatchObject({
      start: "2026-12-20T20:00:00.000Z",
      end: "2026-12-20T23:00:00.000Z",
      endEstimated: true,
    });
  });
  it("acusa mudança de estrutura da lista", async () => {
    const fetcher = vi.fn(async (url: string) =>
      url.endsWith("robots.txt")
        ? new Response("User-agent: *\nAllow: /\n", {
            headers: { "content-type": "text/plain" },
          })
        : html("<main><h1>Outra página</h1></main>"),
    );
    await expect(observe(listing, fetcher)).rejects.toThrow(
      "Estrutura alterada",
    );
  });
  it("pula fichas já encerradas em execuções anteriores", async () => {
    const fetcher = network();
    const found = await observe(
      listing,
      collector(fetcher, { settled: (url) => url === detailUrl }),
    );
    expect(found).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("Uma execução para todas as fontes", () => {
  it("lê o robots.txt de cada origem uma vez e cada notícia uma vez", async () => {
    const network = route();
    const run = collector(network, { now: Date.UTC(2026, 9, 16) });
    const [adocao, , cbea] = monitorSources;
    await observe(adocao, run);
    await observe(cbea, run).catch(() => undefined);
    await observe(service, run);
    const urls = network.mock.calls.map(([u]) => u);
    expect(urls.filter((u) => u === robotsUrl)).toHaveLength(1);
    expect(urls.filter((u) => u === articleUrl)).toHaveLength(1);
  });
  it("ignora notícias antigas pela data da busca, sem abri-las", async () => {
    const network = route();
    expect(
      await observe(
        events,
        collector(network, { now: Date.UTC(2026, 11, 11) }),
      ),
    ).toEqual([]);
    expect(network).toHaveBeenCalledTimes(2);
  });
});

describe("Duplicidade entre fontes", () => {
  const base = {
    slug: "a",
    title: "Feira de adoção da Turma do Gatil",
    description: "x",
    sourceUrl: "https://a.example/",
    verifiedAt: "2026-12-01",
    start: "2026-12-19T13:00:00.000Z",
    end: "2026-12-19T18:00:00.000Z",
    location:
      "Shopping Mueller, Rua Visconde de Taunay, 235, Centro, Joinville/SC",
    organizer: "Turma do Gatil",
  };
  it("reconhece a mesma feira anunciada com outro título", () => {
    expect(
      sameOccurrence(base, {
        ...base,
        slug: "b",
        title: "Feirinha de adoção de gatos no Mueller",
        start: "2026-12-19T14:00:00.000Z",
        location: "Shopping Mueller, Joinville/SC",
        organizer: "Organização não informada na fonte",
      }),
    ).toBe(true);
  });
  it("separa feiras em outro dia ou em outro lugar", () => {
    expect(
      sameOccurrence(base, { ...base, start: "2026-12-20T13:00:00.000Z" }),
    ).toBe(false);
    expect(
      sameOccurrence(base, {
        ...base,
        title: "Feira da FRADA",
        organizer: "FRADA",
        location: "Kartódromo de Joinville, Joinville/SC",
      }),
    ).toBe(false);
  });
});
