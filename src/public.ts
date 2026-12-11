import { listed, raw } from "./db";
import { monitorSources } from "./collect";
import {
  esc,
  heading as pageHeading,
  link,
  type View as PublicView,
} from "./html";
import {
  categories,
  costs,
  dateLabel,
  eventTypes,
  matchService,
  paths,
  safeUrl,
  type Entry,
  type Env,
  type Table,
} from "./model";

const sectionNames: Record<Table, string> = {
  services: "Serviços",
  organizations: "Organizações",
  events: "Agenda",
};
const collate = new Intl.Collator("pt-BR", { sensitivity: "base" });
const clock = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  hour: "2-digit",
  minute: "2-digit",
});
const day = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
});
const weekday = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  weekday: "short",
});
const month = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  month: "short",
});

const castrationGuide = `<section class="request-box" aria-labelledby="solicitar-ficha">
  <h2 id="solicitar-ficha">Pedir a ficha de castração</h2>
  <p>O formulário da iniciativa independente Castração Gratuita Joinville prepara a mensagem para o WhatsApp do CBEA.</p>
  <a class="primary-link" href="https://castracaojoinville.pages.dev/">Preencher formulário de castração</a>
</section>`;
const href = (table: Table, e: Entry) =>
  "/" + paths[table] + "/" + encodeURIComponent(e.slug);
const tag = (label?: string) =>
  label ? `<span class="tag">${esc(label)}</span>` : "";
const empty = (text: string) => `<p class="empty">${esc(text)}</p>`;
const unique = (items: string[]) =>
  [...new Set(items)].filter(Boolean).sort(collate.compare);

function sectionHeading(title: string, more = "") {
  return `<div class="section-head"><h2>${esc(title)}</h2>${more}</div>`;
}
function menu(
  label: string,
  name: string,
  pairs: string[][],
  query: URLSearchParams,
) {
  return `<label>${esc(label)}<select name="${esc(name)}"><option value="">Todos</option>${pairs
    .map(
      ([value, title]) =>
        `<option value="${esc(value)}"${query.get(name) === value ? " selected" : ""}>${esc(title)}</option>`,
    )
    .join("")}</select></label>`;
}
const choices = (items: string[]) => items.map((x) => [x, x]);
function serviceList(services: Entry[]) {
  return `<ul class="list">${services
    .map(
      (
        e,
      ) => `<li class="tag-entry row"><h3>${link(href("services", e), e.title)}</h3><p>${esc(e.description)}</p>
    <div class="row-info">${tag(costs[e.cost || ""])}<span class="meta">${esc([e.category, e.audience].filter(Boolean).join(" · "))}</span></div></li>`,
    )
    .join("")}</ul>`;
}
const stamp = (iso: string) => {
  const d = new Date(iso);
  return `<time class="stamp" datetime="${esc(iso)}" aria-label="${esc(dateLabel(iso))}"><span class="stamp-day">${esc(day.format(d))}</span> <span class="stamp-month">${esc(month.format(d).replace(".", ""))}</span></time>`;
};
const eventReminder =
  "Antes de sair, confirme data, horário e local na página do evento ou diretamente com a ONG ou organização responsável.";

const submitForm =
  "https://docs.google.com/forms/d/e/1FAIpQLSdeThkDiXmmIJ0nktbtWrwLHUJnzwisaAbtH90OXUxb96C19Q/viewform";
const submitLink = `<p class="actions">${link("/divulgar", "Organiza uma feira em Joinville? Divulgue aqui")}</p>`;

function fairSources() {
  return `<details class="fair-sources"><summary>Onde procurar mais feiras</summary>
    <ul>
      <li>${link("https://muellerjoinville.com.br/atracao/shopping-mueller-divulga-calendario-de-feirinhas-de-adocao-animal-para-2026/", "Shopping Mueller")} · calendário com Patinhas Carentes e Turma do Gatil.</li>
      <li>${link("https://www.gartenshopping.com.br/fique-por-dentro/", "Garten Shopping")} · publicações do shopping, incluindo feiras com grupos locais.</li>
      <li>${link("https://abrigoanimal.org.br/", "Abrigo Animal")} e ${link("https://frada.com.br/", "FRADA")} · canais oficiais das organizações.</li>
      <li>${link("https://adotar.com.br/feiras-adocao/joinville-sc", "Adotar.com.br")} · lista complementar. Confirme no anúncio original.</li>
    </ul></details>`;
}

function eventList(events: Entry[], compact = false) {
  return `<ul class="${compact ? "tags" : "list"}">${events
    .map((e) => {
      const title = `<h3>${link(href("events", e), e.title)}</h3>`;
      if (compact)
        return `<li class="tag-entry fair">${stamp(e.start!)}<div class="fair-text line">${title} <p class="place">${esc(
          [
            weekday.format(new Date(e.start!)).replace(".", ""),
            e.endEstimated
              ? "a partir das " + clock.format(new Date(e.start!))
              : clock.format(new Date(e.start!)) +
                "–" +
                clock.format(new Date(e.end!)),
            e.location?.split(",")[0],
          ]
            .filter(Boolean)
            .join(" · "),
        )}</p></div></li>`;
      const endText =
        dateLabel(e.start!) === dateLabel(e.end!)
          ? clock.format(new Date(e.end!))
          : dateLabel(e.end!, true);
      return `<li class="tag-entry fair">${stamp(e.start!)}<div class="fair-text">${title}
      <p class="when"><time datetime="${esc(e.start)}">${esc(dateLabel(e.start!, true))}</time>${
        e.endEstimated
          ? " · término não informado"
          : ` até <time datetime="${esc(e.end)}">${esc(endText)}</time>`
      }</p>
      <p class="where">${esc([e.type, e.location].filter(Boolean).join(" · "))}</p></div></li>`;
    })
    .join("")}</ul>`;
}

// Most recent successful automatic search, so visitors can tell the agenda is not stale.
async function lastCheck(db: D1Database) {
  const row = await db
    .prepare("SELECT max(finished_at) AS at FROM scrape_runs WHERE status='ok'")
    .first<{ at: string | null }>();
  return row?.at
    ? `<p class="last-check">Última busca automática nas fontes: <time datetime="${esc(row.at)}">${esc(dateLabel(row.at, true))}</time>. A data em que cada evento foi conferido com a publicação original aparece na página dele.</p>`
    : "";
}

async function home(db: D1Database): Promise<PublicView> {
  const [services, events, checked] = await Promise.all([
    listed(db, "services"),
    listed(db, "events"),
    lastCheck(db),
  ]);
  const find = (slug: string) => services.find((e) => e.slug === slug);
  const shortcuts = [
    {
      slug: "castracao",
      title: "Castração gratuita",
      description: "Peça a ficha pelo WhatsApp do CBEA.",
      symbol: "＋",
    },
    {
      slug: "adotar-no-cbea",
      title: "Adotar um animal",
      description: "Veja como conhecer cães e gatos acolhidos pelo CBEA.",
      symbol: "♡",
    },
    {
      slug: "microchipagem",
      title: "Microchipagem",
      description: "Saiba como agendar a identificação do seu animal.",
      symbol: "⌖",
    },
  ].flatMap((item) => {
    const service = find(item.slug);
    if (!service) return [];
    return [
      `<li><a href="${href("services", service)}"><span class="shortcut-icon" aria-hidden="true">${item.symbol}</span>
      <span><strong>${item.title}</strong><span class="shortcut-description">${item.description}</span></span>
      <span class="shortcut-arrow" aria-hidden="true"></span></a></li>`,
    ];
  });
  const urgent = [
    ["socorro-animal-de-rua", "Animal de rua ferido"],
    ["denunciar-maus-tratos", "Denunciar maus-tratos"],
  ].flatMap(([slug, label]) => {
    const entry = find(slug);
    return entry ? [link(href("services", entry), label)] : [];
  });
  const rescue = find("socorro-animal-de-rua");
  if (rescue?.phone)
    urgent.push(
      `<span class="urgent-call">Socorro a animais de rua: ${phoneMarkup(rescue.phone)}</span>`,
    );
  const next = events
    .filter((event) => event.type === "Feira de adoção")
    .slice(0, 2);
  return {
    title: "Proteção animal em Joinville",
    description:
      "Encontre serviços de proteção animal, contatos oficiais, feiras de adoção e organizações de Joinville, Santa Catarina.",
    body: `<div class="home">
      <section class="hero" aria-labelledby="pergunta">
          <div class="wrap hero-title">
            <h1 id="pergunta">Encontre ajuda para animais <span>em Joinville</span></h1>
          </div>
        <div class="finder">
          <div class="wrap finder-inner">
            <p>Consulte serviços gratuitos, contatos oficiais e feiras de adoção.</p>
            <form class="searchtag" action="/servicos" role="search">
              <label><span class="sr-only">Buscar serviços</span><input type="search" name="q" placeholder="Ex.: castração ou resgate" maxlength="200"></label>
              <button>Buscar</button>
            </form>
          </div>
        </div>
        ${urgent.length ? `<nav class="urgent" aria-label="Ajuda urgente"><div class="wrap urgent-inner"><strong>Ajuda urgente</strong>${urgent.join("")}</div></nav>` : ""}
          <img class="hero-art" src="/plates/joinville-depois-da-chuva.webp" alt="" width="1152" height="768" fetchpriority="high">
          <a class="hero-tile hero-fairs" href="/agenda"><img src="/plates/feira-ilustrada.webp" alt="" width="498" height="498"><span>Feiras de adoção</span></a>
          <a class="hero-tile hero-services" href="${rescue ? href("services", rescue) : "/servicos"}"><img src="/plates/atendimento-ilustrado.webp" alt="" width="498" height="498"><span>Atendimento a animais de rua</span></a>
      </section>
      <div class="wrap home-content">
      ${shortcuts.length ? `<section class="home-block">${sectionHeading("Serviços em destaque", link("/servicos", "Ver todos os serviços"))}<ul class="shortcuts">${shortcuts.join("")}</ul></section>` : ""}
      <section class="home-block fair-board" aria-labelledby="feiras">
        <div class="section-head"><h2 id="feiras">Próximas feiras</h2>${link("/agenda", "Ver agenda completa")}</div>
        <p class="event-reminder">${esc(eventReminder)}</p>${checked}
        ${next.length ? eventList(next, true) : empty("Nenhuma feira confirmada para as próximas datas.")}
        ${submitLink}
      </section>
      </div>
    </div>`,
  };
}

async function servicesView(
  db: D1Database,
  query: URLSearchParams,
): Promise<PublicView> {
  const all = await listed(db, "services");
  const entries = all.filter((e) => matchService(e, query));
  const relatedCategory = query.get("categoria");
  const relatedSlug =
    relatedCategory === "Vacinação"
      ? "cadastro-de-protetores"
      : relatedCategory === "Atendimento veterinário gratuito"
        ? "socorro-animal-de-rua"
        : "";
  const related =
    !entries.length && relatedSlug
      ? all.find((e) => e.slug === relatedSlug)
      : undefined;
  return {
    title: "Diretório de serviços",
    description:
      "Busque por necessidade, público, espécie ou condição de acesso em Joinville.",
    body: `
    ${pageHeading("Diretório de serviços", "Confira os critérios e o canal de solicitação de cada atendimento em Joinville.")}
    <form action="/servicos" role="search"><div class="searchbar"><label>Palavra-chave<input type="search" name="q" value="${esc(query.get("q") || "")}" placeholder="Serviço ou necessidade" maxlength="200"></label><button>Buscar</button></div>
    <div class="filters">${menu("Categoria", "categoria", choices(categories), query)}${menu("Espécie", "especie", choices(unique(all.flatMap((e) => e.species || []))), query)}
    ${menu("Condição de acesso", "acesso", Object.entries(costs), query)}${menu("Público", "publico", choices(unique(all.map((e) => e.audience || ""))), query)}
    <button>Aplicar filtros</button>${link("/servicos", "Limpar filtros")}</div></form>
    <section>${
      related
        ? sectionHeading("Nenhum serviço próprio desta categoria") +
          "<p>Este programa relacionado atende parte da necessidade. Consulte os limites de atendimento.</p>" +
          serviceList([related])
        : sectionHeading(
            entries.length === 1
              ? "1 serviço encontrado"
              : entries.length + " serviços encontrados",
          ) +
          (entries.length
            ? serviceList(entries)
            : empty(
                "Nenhum serviço corresponde a esta seleção. Tente outra palavra ou remova um filtro.",
              ))
    }</section>`,
  };
}

async function agendaView(
  db: D1Database,
  query: URLSearchParams,
  archived: boolean,
): Promise<PublicView> {
  const type = query.get("tipo");
  const events = (await listed(db, "events", archived)).filter(
    (e) =>
      (!type || e.type === type) &&
      (!archived || Date.parse(e.end!) <= Date.now()),
  );
  const path = archived ? "/agenda/arquivo" : "/agenda";
  const title = archived ? "Arquivo da agenda" : "Agenda de feiras e campanhas";
  return {
    title,
    body: `${pageHeading(title, archived ? "Consulte os eventos encerrados em Joinville." : "Datas divulgadas pelos organizadores. Os horários são de Joinville.")}
    <div class="actions">${link(archived ? "/agenda" : "/agenda/arquivo", archived ? "Voltar à agenda" : "Ver eventos encerrados")}</div>
    <form class="filters" action="${path}">${menu("Tipo de evento", "tipo", choices(eventTypes), query)}<button>Filtrar eventos</button></form>
    <section>${sectionHeading(archived ? "Eventos encerrados" : "Próximos eventos")}${archived ? "" : `<p class="event-reminder">${esc(eventReminder)}</p>${await lastCheck(db)}`}${events.length ? eventList(events) : empty(archived ? "Nenhum evento encerrado nesta seleção." : "Nenhum evento confirmado nesta seleção. Consulte a agenda novamente mais tarde.")}</section>${archived ? "" : fairSources() + submitLink}`,
  };
}

async function organizationsView(db: D1Database): Promise<PublicView> {
  const entries = await listed(db, "organizations");
  return {
    title: "Diretório de organizações",
    body: `${pageHeading("Organizações", "ONGs, grupos voluntários e órgãos públicos que atuam na proteção animal em Joinville.")}
    <section>${sectionHeading(entries.length === 1 ? "1 organização" : entries.length + " organizações")}
    ${entries.length ? `<ul class="list">${entries.map((e) => `<li class="tag-entry row"><h3>${link(href("organizations", e), e.title)}</h3><p>${esc(e.description)}</p>${e.area ? `<p class="meta">${esc(e.area)}</p>` : ""}</li>`).join("")}</ul>` : empty("Nenhuma organização verificada até o momento.")}</section>`,
  };
}

function phoneMarkup(value: string, whatsapp = false) {
  const match =
    /^\s*(?:\+?55\s*)?\(?([1-9]\d)\)?[\s.-]*(\d{4,5})[\s.-]*(\d{4})\s*$/.exec(
      value,
    );
  if (match)
    return link(
      (whatsapp ? "https://wa.me/55" : "tel:+55") + match.slice(1).join(""),
      value,
    );
  if (!whatsapp && /^\d{3}$/.test(value)) return link("tel:" + value, value);
  return esc(value);
}
function publicContact(value: string) {
  if (safeUrl(value)) return link(value, value);
  if (/^[\w.!%+-]+@[\w.-]+\.[a-z]{2,}$/i.test(value))
    return link("mailto:" + value, value);
  return phoneMarkup(value);
}
function term(name: string, content: string) {
  return content ? `<dt>${esc(name)}</dt><dd>${content}</dd>` : "";
}
function contactDetails(e: Entry, table: Table) {
  const fields = [
    term("Horário", esc(e.hours || "")),
    term("Local", esc(e.location || e.address || "")),
    term("Telefone", e.phone ? phoneMarkup(e.phone) : ""),
    term("WhatsApp", e.whatsapp ? phoneMarkup(e.whatsapp, true) : ""),
    term("E-mail", e.email ? publicContact(e.email) : ""),
    term(
      table === "services" ? "Canal de solicitação" : "Site",
      e.website && safeUrl(e.website)
        ? link(
            e.website,
            table === "services"
              ? "Abrir canal de atendimento"
              : "Acessar o site",
          )
        : "",
    ),
    term(
      "Rede social",
      e.social && safeUrl(e.social)
        ? link(e.social, "Abrir perfil público")
        : "",
    ),
    term(
      "Contato público do evento",
      e.contact ? publicContact(e.contact) : "",
    ),
  ].join("");
  return fields
    ? `<section class="contact-box tag-entry"><h2>Contatos e atendimento</h2><dl>${fields}</dl></section>`
    : "";
}
function evidence(e: Entry) {
  const status = e.automatic
    ? "Coletado automaticamente de " +
      (e.collectedFrom || "notícia da Prefeitura de Joinville") +
      " · confira a publicação original"
    : e.cost === "incerto"
      ? "Fonte consultada · Gratuidade sem confirmação"
      : "Informações conferidas na fonte";
  const host = safeUrl(e.sourceUrl) ? new URL(e.sourceUrl).hostname : "";
  return `<section class="evidence tag-entry"><h2>Fonte e verificação</h2><p>${tag(status)}</p>
    <p>${e.automatic ? "Coletado em" : "Última verificação em"} <time datetime="${esc(e.verifiedAt)}">${esc(dateLabel(e.verifiedAt))}</time>.</p>
    ${host ? `<p>${link(e.sourceUrl, "Consultar publicação original em " + host)}</p>` : ""}</section>`;
}
function paragraph(title: string, value?: string) {
  return value
    ? `<section><h2>${esc(title)}</h2><p>${esc(value)}</p></section>`
    : "";
}
async function detail(
  db: D1Database,
  t: Table,
  slug: string,
  url: URL,
): Promise<PublicView | null> {
  const row = await raw(db, t, slug);
  if (!row) return null;
  const e = JSON.parse(row.data) as Entry;
  const ended = t === "events" && Date.parse(e.end!) <= Date.now();
  if (
    row.status !== "published" &&
    !(ended && (row as typeof row & { actor?: string }).actor === "agenda")
  )
    return null;
  const orgRow = e.organization
    ? await raw(db, "organizations", e.organization)
    : null;
  const org: Entry | null =
    orgRow?.status === "published" ? JSON.parse(orgRow.data) : null;
  let body = `<nav class="crumb" aria-label="Caminho da página">${link("/", "Início")} / ${link("/" + paths[t], sectionNames[t])}</nav>
    <article class="detail"><header class="page-head"><h1>${esc(e.title)}</h1><p>${esc(e.description)}</p><p class="row-info">${tag(e.category || e.type || e.area || sectionNames[t])}${t === "services" ? tag(costs[e.cost || ""]) : ""}</p></header>`;
  const page: PublicView = {
    title: e.title,
    description: e.description,
    body: "",
  };
  if (t === "services") {
    const isCastration = e.slug === "castracao";
    body += `${paragraph("Quem pode solicitar", e.eligibility)}${isCastration ? castrationGuide : ""}${paragraph("Como solicitar", e.steps)}
      ${contactDetails(e, t)}${paragraph("Documentos e informações", e.documents)}
      <dl>${term("Espécies", esc(e.species?.join(", ") || ""))}${term("Responsável", org ? link(href("organizations", org), org.title) : "")}</dl>`;
  } else if (t === "events") {
    const address = href("events", e);
    const permalink = new URL(address, url.origin).href;
    const confirmation = ended
      ? empty("Evento encerrado.")
      : `<p class="event-reminder">${esc(eventReminder)}
      ${safeUrl(e.sourceUrl) ? link(e.sourceUrl, "Abrir a publicação do evento") : ""}</p>`;
    body += `${confirmation}<section><h2>Quando acontece</h2><dl>
      ${term("Início", `<time datetime="${esc(e.start)}">${esc(dateLabel(e.start!, true))}</time>`)}
      ${term("Término", e.endEstimated ? "Não informado pela fonte" : `<time datetime="${esc(e.end)}">${esc(dateLabel(e.end!, true))}</time>`)}
      ${term("Organização", org ? link(href("organizations", org), e.organizer || org.title) : esc(e.organizer || ""))}</dl></section>
      ${contactDetails(e, t)}<section><h2>Compartilhar evento</h2><div class="actions">
      ${link("https://wa.me/?text=" + encodeURIComponent(e.title + " " + permalink), "Enviar pelo WhatsApp")}
      ${link("mailto:?subject=" + encodeURIComponent(e.title) + "&body=" + encodeURIComponent(permalink), "Enviar por e-mail")}</div></section>`;
    page.structured = {
      "@context": "https://schema.org",
      "@type": "Event",
      name: e.title,
      description: e.description,
      startDate: e.start,
      ...(e.endEstimated ? {} : { endDate: e.end }),
      url: permalink,
      location: { "@type": "Place", name: e.location, address: e.location },
      organizer: { "@type": "Organization", name: e.organizer },
    };
  } else {
    const [services, events] = await Promise.all([
      listed(db, "services"),
      listed(db, "events"),
    ]);
    const orgServices = services.filter((s) => s.organization === e.slug);
    const orgEvents = events.filter((s) => s.organization === e.slug);
    body += `${contactDetails(e, t)}${paragraph("Projetos e campanhas", e.projects)}${paragraph("Voluntariado", e.volunteering)}
      ${orgServices.length ? "<section><h2>Serviços da organização</h2>" + serviceList(orgServices) + "</section>" : ""}
      ${orgEvents.length ? `<section><h2>Próximos eventos</h2><p class="event-reminder">${esc(eventReminder)}</p>` + eventList(orgEvents) + "</section>" : ""}`;
  }
  page.body = body + evidence(e) + "</article>";
  return page;
}

async function about(db: D1Database): Promise<PublicView> {
  const { results } = await db
    .prepare(
      "SELECT source_id,status,finished_at FROM scrape_runs r WHERE started_at=(SELECT max(started_at) FROM scrape_runs WHERE source_id=r.source_id)",
    )
    .all<{ source_id: string; status: string; finished_at: string | null }>();
  const runs = monitorSources
    .map((s) => {
      const r = results.find((r) => r.source_id === s.url);
      const state = !r
        ? "ainda sem execução"
        : r.status === "ok"
          ? "concluída em " + dateLabel(r.finished_at!, true)
          : r.status === "failed"
            ? "falhou em " + dateLabel(r.finished_at!, true)
            : "em andamento";
      return `<li>${link(s.url, s.title)}: ${esc(state)}</li>`;
    })
    .join("");
  return {
    title: "Sobre o projeto",
    body: `<article class="detail">${pageHeading("Sobre o Hub Animal Joinville", "Um diretório independente para quem busca ajuda com animais em Joinville, Santa Catarina.")}
    ${paragraph("De onde vêm as informações", "Cada serviço, organização e evento tem uma publicação de referência e a data em que foi conferido. A gratuidade, os documentos e os limites de atendimento aparecem na ficha do serviço.")}
    ${paragraph("Como a agenda é atualizada", "Uma vez por semana a equipe revisa as publicações das ONGs, protetores e órgãos públicos e atualiza a agenda. Além disso, todos os dias às 7h e às 19h, no horário de Joinville, uma rotina automática lê as notícias públicas da Prefeitura de Joinville, o calendário de feiras do Shopping Mueller e a lista de feiras de Joinville do Adotar.com.br. Quando a fonte traz dia, horário e local, o evento entra na agenda com o selo de coleta automática e o link da publicação original. A rotina não repete um evento que já está na agenda, atualiza mudanças de horário e retira edições canceladas do calendário. Eventos encerrados ficam no arquivo.")}
    <section><h2>Última busca automática por fonte</h2><ul>${runs}</ul></section>
    <p class="actions">${link("/privacidade", "Consultar o aviso de privacidade")}</p></article>`,
  };
}

export async function publicView(
  env: Env,
  url: URL,
): Promise<PublicView | null> {
  const path = url.pathname.replace(/\/$/, "") || "/";
  if (path === "/") return home(env.DB);
  if (path === "/servicos") return servicesView(env.DB, url.searchParams);
  if (path === "/agenda" || path === "/agenda/arquivo")
    return agendaView(env.DB, url.searchParams, path.endsWith("/arquivo"));
  if (path === "/organizacoes") return organizationsView(env.DB);
  if (path === "/sobre") return about(env.DB);
  if (path === "/divulgar")
    return {
      title: "Divulgue sua feira",
      body: `<article class="detail">${pageHeading("Divulgue sua feira de adoção", "Para ONGs, protetores, shoppings e órgãos públicos de Joinville/SC.")}
    ${paragraph("Como funciona", "Você preenche um Formulário Google com data, horário, local, organizador e o link da publicação original. A equipe confere cada envio com essa publicação antes de colocar o evento na agenda. Nada é publicado automaticamente.")}
    <h2>O que aceitamos</h2><ul>
      <li>Feiras de adoção, campanhas, mutirões e encontros abertos ao público em Joinville.</li>
      <li>Eventos já divulgados publicamente pelo organizador, em post, página ou notícia com link.</li>
      <li>Apenas contatos que o próprio organizador já tornou públicos.</li>
    </ul>
    <p>Envios sem uma publicação pública que confirme data, horário e local não entram na agenda. O contato público informado aparece no site; não use número ou e-mail pessoal que o organizador não tenha divulgado.</p>
    <p class="actions">${link(submitForm, "Abrir o formulário de envio")}</p>
    <p>O formulário fica no Google, fora deste site. Veja o ${link("/privacidade", "aviso de privacidade")}.</p></article>`,
    };
  if (path === "/privacidade")
    return {
      title: "Privacidade",
      body: `<article class="detail">${pageHeading("Privacidade", "A consulta ao diretório é aberta e dispensa cadastro.")}
    ${paragraph("Dados coletados", "O site não tem formulários, cadastro nem cookies próprios. A Cloudflare, que hospeda o site, processa os registros técnicos de acesso necessários ao funcionamento e à segurança.")}
    ${paragraph("Envio de eventos", "Quem quer divulgar uma feira usa um Formulário Google, fora deste site. As respostas ficam na conta Google da equipe, sob a política de privacidade do Google, e servem só para conferir e publicar o evento. O e-mail é opcional, serve para tirar dúvidas sobre o envio e nunca é publicado. Envios recusados ou já publicados são apagados da planilha de respostas.")}
    ${paragraph("Contatos publicados", "Os contatos exibidos são os divulgados publicamente pelos próprios órgãos, organizações e organizadores de eventos, com link para a publicação de origem.")}
    <h2>Denúncias de maus-tratos</h2><p>Encaminhe o relato e as informações pessoais diretamente ao canal oficial indicado no ${link("/servicos?categoria=" + encodeURIComponent("Denúncias de maus-tratos"), "diretório de serviços")}.</p></article>`,
    };
  const match =
    /^\/(servicos|agenda|organizacoes)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path);
  if (!match) return null;
  const t = (Object.keys(paths) as Table[]).find((t) => paths[t] === match[1]);
  return t ? detail(env.DB, t, match[2], url) : null;
}
