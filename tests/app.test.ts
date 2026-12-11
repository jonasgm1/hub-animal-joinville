import { describe, it, expect } from "vitest";
import { memoryDb } from "./sqlite";
import { handle } from "../src/app";
import { seed, syncCatalog, listed, raw } from "../src/db";
import {
  type Env,
  type Table,
  localUTC,
  matchService,
  Problem,
  validateEntry,
} from "../src/model";
import { maintenance } from "../src/maintenance";
import { monitorSources } from "../src/collect";
import { readFileSync } from "node:fs";
const origin = "https://local.example";
function setup() {
  const { db, sql } = memoryDb();
  const env: Env = { DB: db };
  return {
    db,
    sql,
    call: (path: string, init: RequestInit = {}) =>
      handle(new Request(origin + path, init), env),
  };
}
const tables: Table[] = ["organizations", "services", "events"];
// Forces syncCatalog to run again, as a new version of data/seed.json would.
const forget = (sql: ReturnType<typeof memoryDb>["sql"]) =>
  sql.prepare("DELETE FROM settings WHERE key LIKE 'catalog-%'").run();

describe("Catálogo semanal (data/seed.json)", () => {
  it("todas as entradas são válidas, únicas e apontam para organizações existentes", () => {
    for (const t of tables) {
      const slugs = seed[t].map((e) => e.slug);
      expect(new Set(slugs).size, t).toBe(slugs.length);
      for (const e of seed[t])
        expect(() => validateEntry(t, e), e.slug).not.toThrow();
    }
    const orgs = new Set(seed.organizations.map((o) => o.slug));
    for (const e of [...seed.services, ...seed.events])
      if (e.organization) expect(orgs.has(e.organization), e.slug).toBe(true);
  });
  it("sincroniza uma vez, atualiza edições, arquiva removidos e preserva a coleta", async () => {
    const { db, sql, call } = setup();
    await call("/");
    expect(await listed(db, "services")).toHaveLength(seed.services.length);
    const castracao = seed.services.find((e) => e.slug === "castracao")!;
    expect(
      matchService(
        castracao,
        new URLSearchParams("q=castracao&acesso=criterios"),
      ),
    ).toBe(true);
    const revision = (slug: string) =>
      sql.prepare("SELECT revision FROM services WHERE slug=?").get(slug)
        ?.revision;
    const [edited, removed] = seed.services;
    const first = revision(edited.slug);
    forget(sql);
    await syncCatalog(db);
    expect(revision(edited.slug)).toBe(first);

    sql
      .prepare("INSERT INTO sources(id,url,kind) VALUES('x','x','reference')")
      .run();
    sql
      .prepare(
        "INSERT INTO events(slug,data,source_id,identity,ends_at,status,actor,updated_at) VALUES('coletado','{}','x','id','2999-01-01','published','coleta-automatica','x')",
      )
      .run();
    const all = seed.services;
    try {
      seed.services = [
        { ...edited, title: "Título revisado" },
        ...all.slice(2),
      ];
      forget(sql);
      await syncCatalog(db);
      expect(
        JSON.parse((await raw(db, "services", edited.slug))!.data).title,
      ).toBe("Título revisado");
      expect((await raw(db, "services", removed.slug))!.status).toBe(
        "archived",
      );
      expect((await raw(db, "events", "coletado"))!.status).toBe("published");
      seed.services = all;
      forget(sql);
      await syncCatalog(db);
      expect((await raw(db, "services", removed.slug))!.status).toBe(
        "published",
      );
      expect(
        JSON.parse((await raw(db, "services", edited.slug))!.data).title,
      ).toBe(edited.title);
    } finally {
      seed.services = all;
    }
  });
  it("mantém texto do catálogo escapado", async () => {
    const e = seed.services[0];
    const original = e.description;
    e.description = "Texto <b>literal</b>";
    try {
      const { call } = setup();
      const html = await (await call("/servicos/" + e.slug)).text();
      expect(html).toContain("&lt;b&gt;literal&lt;/b&gt;");
    } finally {
      e.description = original;
    }
  });
});

describe("Site somente leitura", () => {
  it("serve as páginas públicas e recusa qualquer escrita", async () => {
    const { call } = setup();
    for (const path of [
      "/",
      "/servicos",
      "/agenda",
      "/organizacoes",
      "/sobre",
      "/privacidade",
    ]) {
      const res = await call(path);
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).not.toContain("enviar-evento");
    }
    expect((await call("/enviar-evento")).status).toBe(404);
    expect((await call("/admin")).status).toBe(404);
    expect(
      (await call("/agenda", { method: "POST", body: "x=1" })).status,
    ).toBe(405);
    const head = await call("/agenda", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
  it("converte horário de Joinville e rejeita datas impossíveis", () => {
    expect(() => localUTC("2027-02-30T10:00")).toThrow(Problem);
    expect(localUTC("2027-01-01T23:50")).toBe("2027-01-02T02:50:00.000Z");
  });
});

describe("Coleta automática", () => {
  it("arquiva vencidos e protege o catálogo se o portal de origem falhar", async () => {
    const { db, sql, call } = setup();
    await call("/");
    sql
      .prepare(
        "UPDATE events SET ends_at='2000-01-01T00:00:00.000Z', revision=revision+1",
      )
      .run();
    await maintenance(db, async () => new Response("", { status: 503 }));
    expect(await listed(db, "events")).toHaveLength(0);
    expect(await listed(db, "events", true)).toHaveLength(seed.events.length);
    expect(
      sql
        .prepare("SELECT count(*) AS n FROM scrape_runs WHERE status='failed'")
        .get()?.n,
    ).toBe(monitorSources.length);
    expect(await listed(db, "services")).toHaveLength(seed.services.length);
    expect(await (await call("/sobre")).text()).toContain("falhou em");
  });
  it("publica notícia nova com selo de coleta automática, sem duplicar", async () => {
    const { db, call } = setup();
    await call("/");
    const day = new Date(Date.now() + 10 * 86400000);
    const ddmm = day.getUTCDate() + "/" + (day.getUTCMonth() + 1);
    const article =
      "https://www.joinville.sc.gov.br/noticias/cbea-promove-feira-de-adocao-teste/";
    const fixture = (name: string) =>
      readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8");
    const page = (s: string, type = "text/html") =>
      new Response(s, {
        headers: { "content-type": type + "; charset=utf-8" },
      });
    const network = async (url: string) => {
      if (url.endsWith("/robots.txt"))
        return page(fixture("pmj-robots.txt"), "text/plain");
      if (url.includes("/servicos/")) return page(fixture("pmj-carta.html"));
      if (url === article)
        return page(
          `<head><meta property="article:published_time" content="${new Date().toISOString()}"></head><main><h1>CBEA promove feira de adoção de teste</h1><article><p>O Centro de Bem-Estar Animal (CBEA) promove feira de adoção na próxima sexta-feira (${ddmm}). O evento ocorre das 9h às 13h, na Praça de Teste (rua do Príncipe, 100 – Centro).</p></article></main>`,
        );
      return page(
        `<main><h1>Buscando em Notícias</h1><a href="${article}">CBEA promove feira de adoção de teste</a></main>`,
      );
    };
    await maintenance(db, network as typeof fetch);
    await maintenance(db, network as typeof fetch);
    const found = (await listed(db, "events")).filter((e) => e.automatic);
    expect(found).toHaveLength(1);
    expect(await (await call("/agenda")).text()).toContain(
      "CBEA promove feira de adoção de teste",
    );
    const detail = await (await call("/agenda/" + found[0].slug)).text();
    expect(detail).toContain("Coletado automaticamente");
    expect(detail).toContain(article);
  });
});

it("mostra o caminho de castração para tutores sem Cadastro Único", async () => {
  const { call } = setup();
  const home = await (await call("/")).text();
  expect(home).toContain('href="/servicos/castracao"');
  const page = await (await call("/servicos/castracao")).text();
  expect(page).toContain("Não é preciso ir ao CRAS nem ter Cadastro Único");
  expect(page).toContain("marque “Não” e continue");
  expect(page).toContain('href="https://castracaojoinville.pages.dev/"');
  expect(page).toContain('href="https://wa.me/5547988801911"');
});

it("orienta a confirmação na agenda e na ficha e disponibiliza fontes complementares", async () => {
  const { call } = setup();
  const home = await (await call("/")).text();
  const agenda = await (await call("/agenda")).text();
  for (const html of [home, agenda]) {
    expect(html).toContain(
      "confirme data, horário e local na página do evento",
    );
  }
  expect(agenda).toContain("Onde procurar mais feiras");
  expect(agenda).toContain("https://abrigoanimal.org.br/");
});

describe("Calendário do shopping e deduplicação", () => {
  const source = monitorSources.find((item) => item.kind === "calendar")!;
  const ddmm = (d: Date) =>
    String(d.getUTCDate()).padStart(2, "0") +
    "/" +
    String(d.getUTCMonth() + 1).padStart(2, "0");
  const ahead = (days: number) => new Date(Date.now() + days * 86400000);
  function network(
    dates: Date[],
    year = ahead(0).getUTCFullYear(),
  ): typeof fetch {
    return async (input) => {
      const url = String(input);
      if (url === new URL("/robots.txt", source.url).href)
        return new Response("User-agent: *\nAllow: /\n", {
          headers: { "Content-Type": "text/plain" },
        });
      if (url === source.url)
        return new Response(
          `<article>Confira a programação ${year}<p>Grupo Teste Calendário – 2º sábado<br>${dates.map(ddmm).join("<br>")}</p><p>Onde: Piso térreo</p><p>Horário: a partir das 10h</p><p>Valor: gratuito</p></article>`,
          { headers: { "Content-Type": "text/html" } },
        );
      return new Response(null, { status: 503 });
    };
  }
  const automaticEvents = async (db: D1Database) =>
    (await listed(db, "events")).filter((e) => e.automatic);

  it("publica as datas futuras, não duplica e arquiva a data retirada do calendário", async () => {
    const { db, sql, call } = setup();
    await call("/");
    // Dates in the same year as today, at least two days ahead.
    const dates = [ahead(2), ahead(3)].filter(
      (d) => d.getUTCFullYear() === ahead(0).getUTCFullYear(),
    );
    if (dates.length < 2) return; // last days of December: covered on other days of the year
    await maintenance(db, network(dates));
    await maintenance(db, network(dates));
    let found = await automaticEvents(db);
    expect(found.map((e) => e.organizer)).toEqual([
      "Grupo Teste Calendário",
      "Grupo Teste Calendário",
    ]);
    expect(found[0]).toMatchObject({
      endEstimated: true,
      collectedFrom: "calendário do Shopping Mueller",
      location: source.venue,
    });
    const agenda = await (await call("/agenda")).text();
    expect(agenda).toContain("término não informado");
    const detail = await (await call("/agenda/" + found[0].slug)).text();
    expect(detail).toContain(
      "Coletado automaticamente de calendário do Shopping Mueller",
    );
    expect(detail).toContain("Não informado pela fonte");
    await maintenance(db, network([dates[0]]));
    found = await automaticEvents(db);
    expect(found).toHaveLength(1);
    expect(
      sql
        .prepare(
          "SELECT count(*) AS n FROM events WHERE actor='coleta-removido'",
        )
        .get()?.n,
    ).toBe(1);
  });

  it("não publica de novo uma feira que a curadoria já cadastrou", async () => {
    const { db, sql, call } = setup();
    await call("/");
    const curated = (await listed(db, "events"))[0];
    if (!curated) return;
    const day = new Date(Date.parse(curated.start!) - 3 * 3600000);
    const before = sql.prepare("SELECT count(*) AS n FROM events").get()?.n;
    // Same day, same venue (the shopping), another group name: the same occurrence.
    await maintenance(db, network([day], day.getUTCFullYear()));
    expect(sql.prepare("SELECT count(*) AS n FROM events").get()?.n).toBe(
      before,
    );
    expect(
      sql
        .prepare(
          "SELECT status FROM source_observations WHERE source_id=? ORDER BY observed_at DESC LIMIT 1",
        )
        .get(source.url)?.status,
    ).toBe("duplicate");
  });
});

it("atualiza o horário de um evento automático quando a notícia muda", async () => {
  const { db, call } = setup();
  await call("/");
  const day = new Date(Date.now() + 10 * 86400000);
  const ddmm = day.getUTCDate() + "/" + (day.getUTCMonth() + 1);
  const article =
    "https://www.joinville.sc.gov.br/noticias/cbea-promove-feira-de-adocao-com-horario/";
  const fixture = (name: string) =>
    readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8");
  const page = (s: string, type = "text/html") =>
    new Response(s, { headers: { "content-type": type + "; charset=utf-8" } });
  const network = (hours: string) =>
    (async (url: string) => {
      if (url.endsWith("/robots.txt"))
        return page(fixture("pmj-robots.txt"), "text/plain");
      if (url.includes("/servicos/")) return page(fixture("pmj-carta.html"));
      if (url === article)
        return page(
          `<head><meta property="article:published_time" content="${new Date().toISOString()}"></head><main><h1>CBEA promove feira de adoção com horário</h1><article><p>O Centro de Bem-Estar Animal (CBEA) promove feira de adoção na próxima sexta-feira (${ddmm}). O evento ocorre ${hours}, na Praça de Teste (rua do Príncipe, 100 – Centro).</p></article></main>`,
        );
      if (url.includes("joinville.sc.gov.br/?"))
        return page(
          `<main><h1>Buscando em Notícias</h1><a href="${article}">CBEA promove feira de adoção com horário</a></main>`,
        );
      return new Response(null, { status: 503 });
    }) as typeof fetch;
  await maintenance(db, network("das 9h às 13h"));
  await maintenance(db, network("das 10h às 14h"));
  const found = (await listed(db, "events")).filter((e) => e.automatic);
  expect(found).toHaveLength(1);
  expect(new Date(found[0].start!).getUTCHours()).toBe(13);
});

it("mostra horário das feiras, telefone de socorro, última verificação e filtro sem contagem zero", async () => {
  const { call, sql } = setup();
  await call("/");
  sql
    .prepare(
      "INSERT INTO scrape_runs(id,source_id,started_at,finished_at,status) VALUES('r1',(SELECT id FROM sources LIMIT 1),'2026-12-10T09:17:00.000Z','2026-12-10T09:18:00.000Z','ok')",
    )
    .run();
  const home = await (await call("/")).text();
  expect(home).toContain('href="tel:+554734250827"');
  expect(home).toContain("Última busca automática nas fontes");
  expect(await (await call("/agenda")).text()).toContain(
    "Última busca automática nas fontes",
  );
  const vacina = await (
    await call("/servicos?categoria=Vacina%C3%A7%C3%A3o")
  ).text();
  expect(vacina).toContain("Nenhum serviço próprio desta categoria");
  expect(vacina).not.toContain("0 serviços encontrados");
});

it("leva organizadores ao formulário externo de divulgação", async () => {
  const { call } = setup();
  for (const path of ["/", "/agenda"])
    expect(await (await call(path)).text(), path).toContain('href="/divulgar"');
  const page = await (await call("/divulgar")).text();
  expect(page).toContain("https://docs.google.com/forms/d/e/");
  expect(page).toContain("Nada é publicado automaticamente");
  expect(page).toContain("não entram na agenda");
  expect(await (await call("/privacidade")).text()).toContain(
    "Formulário Google",
  );
  expect(await (await call("/sitemap.xml")).text()).toContain("/divulgar");
});
