import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  announcedDay,
  draftEvent,
  monitorSources,
  observe,
} from "../src/collect";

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
    const observations = await observe(events, network);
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
        route({ [articleUrl]: () => new Response("", { status: 429 }) }),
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
  it("aceita outras grafias de horário e o endereço antes do horário", () => {
    const read = (text: string) => {
      const d = draftEvent("Feira de adoção", text, articleUrl, "2026-08-06T20:52:35.000Z");
      return d && [d.start!.slice(11, 16), d.end!.slice(11, 16), d.location];
    };
    const place = "Arena Joinville (rua Inácio Bastos, 1.084), Joinville/SC";
    const at = (when: string) =>
      `Neste domingo, o CBEA realiza feira de adoção, ${when}, na Arena Joinville (rua Inácio Bastos, 1.084).`;
    expect(read(at("das 9 às 13h"))).toEqual(["12:00", "16:00", place]);
    expect(read(at("das 9h30min às 13 horas"))).toEqual(["12:30", "16:00", place]);
    expect(read(at("das 9:00 às 13:30"))).toEqual(["12:00", "16:30", place]);
    expect(
      read("No próximo domingo (9/8), o CBEA realiza feira de adoção na Arena Joinville (rua Inácio Bastos, 1.084), das 9h às 13h."),
    ).toEqual(["12:00", "16:00", place]);
    expect(announcedDay("No sábado (8), haverá feira.", "2026-08-06T20:52:35Z")).toBe("2026-08-08");
    expect(announcedDay("No sábado (9/8), haverá feira.", "2026-08-06T20:52:35Z")).toBeUndefined();
  });
  it("não publica evento cancelado ou adiado", () => {
    for (const text of ["Foi cancelada a feira. " + body, body + " Se chover, o evento será adiado."])
      expect(draftEvent("Feira de adoção", text, articleUrl, "2026-08-06T20:52:35.000Z")).toBeUndefined();
  });
  it("transforma notícia com data e sem horário completo em data a confirmar", async () => {
    const page = (title: string) =>
      `<html><head><meta property="article:published_time" content="2026-12-02T20:51:22+00:00" /></head><body><main><h1>${title}</h1><article><p>No próximo sábado (5/12), a Praça Nereu Ramos, no Centro de Joinville, recebe o Dog Jingle Bell. O evento começa às 17h, com uma feira de adoção.</p></article></main></body></html>`;
    const read = async (title: string) =>
      (await observe(events, route({ [articleUrl]: () => html(page(title)) })))[0];
    const seen = await read("Dog Jingle Bell promove feira de adoção");
    expect(seen.draft).toBeUndefined();
    expect(seen.leads).toEqual([
      { day: "2026-12-05", title: "Dog Jingle Bell promove feira de adoção", url: articleUrl },
    ]);
    expect((await read("Feira de adoção é cancelada")).leads).toBeUndefined();
  });
  it("anexa data de publicação e rascunho à observação da notícia", async () => {
    const page = `<html><head><meta property="article:published_time" content="2026-10-15T15:00:00+00:00" /></head><body><main><h1>CBEA realiza feira de adoção</h1><article><p>${body}</p></article></main></body></html>`;
    const [o] = await observe(
      events,
      route({ [articleUrl]: () => html(page) }),
    );
    expect(o.published).toBe("2026-10-15T15:00:00.000Z");
    expect(o.context).toContain("Publicada em: 2026-10-15");
    expect(o.draft?.start).toBe("2026-10-18T12:00:00.000Z");
  });
});

const site = (pages: Record<string, string>, detail = "") =>
  vi.fn(async (url: string) =>
    url.endsWith("/robots.txt")
      ? new Response("User-agent: *\nAllow: /\n", { headers: { "content-type": "text/plain" } })
      : html(pages[url] ?? detail),
  );

describe("Datas a confirmar (shoppings e listas)", () => {
  it("lê o calendário do shopping e atribui cada data ao grupo citado antes dela", async () => {
    const { calendarLeads } = await import("../src/collect");
    const url = "https://muellerjoinville.com.br/atracao/x/";
    const leads = calendarLeads(
      "Confira a programação 2026 Turma do Gatil 21/11 e 19/12 Patinhas Carentes 12/12 Horário: a partir das 10h",
      url,
      "2026-11-30",
    );
    expect(leads).toEqual([
      { day: "2026-12-19", title: "Feira de adoção: Turma do Gatil", url, place: "Shopping Mueller" },
      { day: "2026-12-12", title: "Feira de adoção: Patinhas Carentes", url, place: "Shopping Mueller" },
    ]);
    expect(calendarLeads("Confira a programação 21/11", url)).toEqual([]);
    expect(calendarLeads("Confira a programação 2026 Turma do Gatil 31/02", url, "2026-01-01")).toEqual([]);
  });
  it("só aceita anúncio de Joinville com data futura e nunca publica sozinho", async () => {
    const { listingPage } = await import("../src/collect");
    const url = "https://www.gartenshopping.com.br/detalhes-fique-por-dentro/feira-de-adocao/";
    const page = (body: string) =>
      `<main><h1>Feira de adoção no Garten</h1><p>Publicado em 01/12/2026</p><p>${body}</p></main>`;
    const seen = listingPage(
      page("A feira de adoção acontece no sábado, 19/12, das 10h às 16h, no Garten Shopping (Avenida Rolf Wiest, 333), em Joinville."),
      url,
      "2026-12-10T12:00:00.000Z",
    );
    expect(seen?.draft).toBeUndefined();
    expect(seen?.leads).toEqual([
      { day: "2026-12-19", title: "Feira de adoção no Garten", url, place: "Garten Shopping" },
    ]);
    expect(listingPage(page("Feira de adoção em Blumenau no dia 19/12."), url, "2026-12-10T12:00:00.000Z")).toBeUndefined();
    expect(listingPage(page("Feira de adoção em Joinville no dia 05/12."), url, "2026-12-10T12:00:00.000Z")).toBeUndefined();
    expect(() => listingPage("<h1>Sem conteúdo</h1>", url)).toThrow("Estrutura alterada");
  });
  it("cadastra só as origens conferidas e segue apenas links de anúncios", async () => {
    const listingSources = monitorSources.filter((s) => s.kind === "listing");
    expect(listingSources.map((s) => new URL(s.url).origin).sort()).toEqual([
      "https://adotar.com.br",
      "https://www.gartenshopping.com.br",
    ]);
    const garten = listingSources.find((s) => s.url.includes("garten"))!;
    const detail = "https://www.gartenshopping.com.br/detalhes-fique-por-dentro/feira-adocao-patinhas/";
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("/robots.txt"))
        return new Response("User-agent: *\nAllow: /\n", { headers: { "content-type": "text/plain" } });
      if (url === garten.url)
        return html(
          `<main><a href="${detail}">Feira de adoção</a><a href="/detalhes-fique-por-dentro/liquida-verao/">Liquida</a><a href="https://outro.example/detalhes-fique-por-dentro/feira-adocao/">x</a></main>`,
        );
      if (url === detail)
        return html(`<main><h1>Feira de adoção com Patinhas</h1><p>Publicado em 10/12/2099</p><p>Feira de adoção em Joinville no sábado, 19/12.</p></main>`);
      throw Error("Solicitação inesperada: " + url);
    });
    const found = await observe(garten, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(found).toHaveLength(1);
    expect(found[0].leads?.[0].day).toBe("2099-12-19");
  });
  it("lê o HTML real do calendário do Mueller, inclusive depois da última data do ano", async () => {
    const { calendarLeads } = await import("../src/collect");
    const calendar = monitorSources.find((s) => s.kind === "calendar")!;
    const [seen] = await observe(calendar, site({ [calendar.url]: fixture("mueller-calendario.html") }));
    const days = (today: string) =>
      calendarLeads(seen.context, calendar.url, today).map((l) => l.day + " " + l.title);
    expect(days("2026-01-01")).toHaveLength(23);
    expect(days("2026-12-01")).toEqual([
      "2026-12-12 Feira de adoção: Patinhas Carentes",
      "2026-12-19 Feira de adoção: Turma do Gatil",
    ]);
    expect(days("2026-12-21")).toEqual([]);
  });
  it("lê a lista do Garten acima do limite e não gasta as vagas com 'programação' e 'exposição'", async () => {
    const garten = monitorSources.find((s) => s.url.includes("garten"))!;
    const network = site({
      [garten.url]: fixture("garten-lista.html") + " ".repeat(800 * 1024),
    }, fixture("garten-feira-antiga.html"));
    // A página diz "Publicado em 16/12/2026", mas anuncia "sábado, dia 13 de julho" (de 2024).
    expect(await observe(garten, network)).toEqual([]);
    const read = network.mock.calls.slice(2).map(([url]) => url);
    expect(read[0]).toContain("feira-para-adocao-de-caes");
    expect(read.join()).toContain("feirinha-de-adocao-pet");
    expect(read.join()).not.toMatch(/exposicao|programacao|edicao/);
  });
  it("não transforma 'neste sábado' de publicação antiga em data futura", async () => {
    const { listingPage } = await import("../src/collect");
    const url = "https://www.gartenshopping.com.br/detalhes-fique-por-dentro/x/";
    const old = fixture("garten-feira-antiga.html");
    expect(listingPage(old, url, "2026-12-17T12:00:00.000Z")).toBeUndefined();
    const next = old.replaceAll("13 de julho", "9 de janeiro");
    expect(listingPage(next, url, "2026-12-17T12:00:00.000Z")?.leads?.[0].day).toBe("2027-01-09");
  });
  it("no Adotar, segue só os anúncios de Joinville e usa a data estruturada", async () => {
    const { listingPage } = await import("../src/collect");
    const adotar = monitorSources.find((s) => s.url.includes("adotar"))!;
    const page = fixture("adotar-feira.html");
    const network = site({ [adotar.url]: fixture("adotar-lista.html") }, page);
    await observe(adotar, network);
    const read = network.mock.calls.slice(2).map(([url]) => url);
    expect(read.length).toBeGreaterThan(0);
    for (const url of read) expect(url).toContain("joinville");
    const url = "https://adotar.com.br/feira-adocao/x";
    expect(listingPage(page, url, "2026-12-11T22:00:00.000Z")?.leads?.[0].day).toBe("2026-12-12");
    expect(listingPage(page, url, "2026-12-21T09:17:00.000Z")).toBeUndefined();
  });
});
