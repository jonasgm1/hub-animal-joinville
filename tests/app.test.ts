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
import { localDay, openLeads } from "../src/parts";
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
    const home = await (await call("/")).text();
    expect(home).toContain("confirme data, horário e local na página do evento");
    expect(home).toContain("date-block");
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
  expect(agenda).toContain("confirme data, horário e local na página do evento");
  // Sem feira marcada, a home não mostra data nenhuma nem pede para confirmar um evento.
  expect(home).toContain("Nenhuma feira confirmada por enquanto");
  expect(home).not.toContain("date-block");
  expect(agenda).toContain("Onde procurar mais feiras");
  expect(agenda).toContain("https://abrigoanimal.org.br/");
});

it("registra alterações do calendário do shopping como pendentes, sem criar eventos", async () => {
  const { db, sql, call } = setup();
  await call("/");
  const baseline = sql.prepare("SELECT count(*) AS n FROM events").get()?.n;
  const source = monitorSources.find((item) => item.kind === "calendar")!;
  function network(date: string): typeof fetch {
    return async (input) => {
      const url = String(input);
      if (url === new URL("/robots.txt", source.url).href)
        return new Response("User-agent: *\nAllow: /\n", {
          headers: { "Content-Type": "text/plain" },
        });
      if (url === source.url)
        return new Response(
          `<article>Confira a programação 2026<p>Patinhas Carentes<br>${date}</p><p>Horário: a partir das 10h</p><p>Valor: gratuito</p></article>`,
          { headers: { "Content-Type": "text/html" } },
        );
      return new Response(null, { status: 503 });
    };
  }
  await maintenance(db, network("12/12"));
  await maintenance(db, network("12/12"));
  await maintenance(db, network("13/12"));
  const observations = sql
    .prepare(
      "SELECT status, context FROM source_observations WHERE source_id=?",
    )
    .all(source.url);
  expect(observations).toHaveLength(2);
  expect(observations.every((row) => row.status === "pending")).toBe(true);
  expect(
    observations.some((row) => String(row.context).includes("13/12")),
  ).toBe(true);
  expect(sql.prepare("SELECT count(*) AS n FROM events").get()?.n).toBe(
    baseline,
  );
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
  expect(home).toContain("Última busca automática nas fontes oficiais");
  expect(await (await call("/agenda")).text()).toContain(
    "Última busca automática nas fontes oficiais",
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

it("mostra datas a confirmar na agenda sem criar eventos e esconde as já cobertas", async () => {
  const { sql, call } = setup();
  await call("/");
  const year = new Date().getUTCFullYear() + 1;
  sql.prepare("INSERT INTO sources(id,url,kind) VALUES('s','s','listing')").run();
  const add = sql.prepare(
    "INSERT INTO leads(id,source_id,url,day,title,place,observed_at) VALUES(?,?,?,?,?,?,?)",
  );
  add.run("a", "s", "https://adotar.com.br/feira-adocao/teste", year + "-03-07", "Feira de adoção de teste", null, "x");
  add.run("b", "s", "https://adotar.com.br/feira-adocao/velha", "2000-01-01", "Feira antiga", null, "x");
  const agenda = await (await call("/agenda?mes=" + year + "-03")).text();
  expect(agenda).toContain("A confirmar");
  expect(agenda).toContain("Feira de adoção de teste");
  expect(agenda).toContain('class="has-lead"');
  expect(agenda).not.toContain("Feira antiga");
});

it("só esconde a data a confirmar quando há evento no mesmo dia e lugar, mesmo já encerrado", async () => {
  const { db, sql } = setup();
  const today = localDay(new Date());
  sql.prepare("INSERT INTO sources(id,url,kind) VALUES('s','s','listing')").run();
  sql
    .prepare(
      "INSERT INTO events(slug,data,source_id,identity,ends_at,status,actor,updated_at) VALUES('hoje',?,'s','id',?,'archived','agenda','x')",
    )
    .run(
      JSON.stringify({ start: today + "T13:00:00.000Z", location: "Shopping Mueller, Joinville/SC" }),
      today + "T18:00:00.000Z",
    );
  const add = sql.prepare(
    "INSERT INTO leads(id,source_id,url,day,title,place,observed_at) VALUES(?,'s',?,?,'Feira',?,'x')",
  );
  add.run("a", "https://a.example/1", today, "Shopping Mueller");
  add.run("b", "https://b.example/2", today, "Garten Shopping");
  add.run("c", "https://c.example/3", today, null);
  expect((await openLeads(db)).map((l) => l.place)).toEqual(["Garten Shopping"]);
});

it("atualiza ou retira o evento coletado quando a notícia muda", async () => {
  const { db, sql } = setup();
  await syncCatalog(db);
  const link =
    "https://www.joinville.sc.gov.br/noticias/cbea-realiza-feira-de-adocao-teste/";
  const run = (text: string) =>
    maintenance(db, (async (url: string) => {
      if (url.endsWith("/robots.txt"))
        return new Response("User-agent: *\nAllow: /\n", { headers: { "content-type": "text/plain" } });
      const page = url.includes("post_type=noticia")
        ? `<main><h1>Buscando em Notícias</h1><a href="${link}">CBEA realiza feira de adoção</a></main>`
        : `<html><head><meta property="article:published_time" content="${new Date().toISOString()}"></head><body><main><h1>CBEA realiza feira de adoção</h1><article><p>${text}</p></article></main></body></html>`;
      return new Response(page, { headers: { "content-type": "text/html" } });
    }) as typeof fetch);
  const soon = new Date(Date.now() + 10 * 86400000);
  const day = localDay(soon).slice(8) + "/" + localDay(soon).slice(5, 7);
  const news = (hours: string) =>
    `A feira de adoção do CBEA acontece em ${day}, ${hours}, na Arena Joinville (rua Inácio Bastos, 1.084).`;
  const rows = () =>
    sql
      .prepare("SELECT status,substr(ends_at,12,5) AS ends FROM events WHERE source_id=?")
      .all(link)
      .map((r) => ({ ...r }));
  await run(news("das 9h às 13h"));
  expect(rows()).toEqual([{ status: "published", ends: "16:00" }]);
  await run(news("das 9h às 15h"));
  expect(rows()).toEqual([{ status: "published", ends: "18:00" }]);
  await run("O evento foi adiado. " + news("das 9h às 15h"));
  expect(rows()).toEqual([{ status: "archived", ends: "18:00" }]);
});

it("mostra a triagem no início e troca de painel pelo link, sem JavaScript", async () => {
  const { call } = setup();
  const home = await (await call("/")).text();
  expect(home).toContain('data-painel="ferido"');
  expect(home).toMatch(/id="painel-castrar"[^>]*hidden/);
  const castrar = await (await call("/?ajuda=castrar")).text();
  expect(castrar).not.toMatch(/id="painel-castrar"[^>]*hidden/);
  expect(castrar).toMatch(/id="painel-ferido"[^>]*hidden/);
  expect(castrar).toContain("Preencher formulário de castração");
});

it("marca a seção atual no menu e liga a faixa de emergência", async () => {
  const { call } = setup();
  const agenda = await (await call("/agenda")).text();
  expect(agenda).toContain('href="/agenda" aria-current="page"');
  expect(agenda).toContain("Animal de rua ferido?");
  expect(agenda).toContain('href="tel:+554734173554"');
  const res = await call("/");
  expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  expect((await call("/app.js")).headers.get("Content-Type")).toContain("javascript");
});

it("escolhe o número de socorro pelo horário de Joinville", async () => {
  const { emergency } = await import("../src/public");
  const services = seed.services;
  const weekdayNoon = new Date("2026-12-16T15:00:00Z"); // quarta, 12h em Joinville
  const sundayNight = new Date("2026-12-20T02:00:00Z"); // sábado, 23h em Joinville
  expect(emergency(services, weekdayNoon)).toContain('class="call-bar" href="tel:+554734250827"');
  expect(emergency(services, sundayNight)).toContain('class="call-bar" href="tel:+554734173554"');
});

it("agrupa os serviços por urgência e mantém todos na lista", async () => {
  const { db, call } = setup();
  const html = await (await call("/servicos")).text();
  for (const e of await listed(db, "services"))
    expect(html.split(`href="/servicos/${e.slug}">${e.title}`).length, e.slug).toBe(2);
  expect(html.indexOf("Socorro, denúncia")).toBeLessThan(html.indexOf("Cuidar do meu animal"));
  expect(html).not.toContain("Outros serviços");
  expect(await (await call("/servicos?q=castracao")).text()).not.toContain("Cuidar do meu animal");
});
