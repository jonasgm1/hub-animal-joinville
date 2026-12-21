import { listed, raw } from "./db";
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
import {
  countdown,
  dateBlock,
  empty,
  eventCard,
  eventReminder,
  fairSources,
  hours,
  href,
  icons,
  lastCheck,
  leadList,
  localDay,
  openLeads,
  type LeadRow,
  phoneMarkup,
  placeName,
  publicContact,
  sectionHeading,
  sourceRuns,
  sourcesBox,
  submitLink,
  tag,
  telHref,
} from "./parts";

const sectionNames: Record<Table, string> = {
  services: "Serviços",
  organizations: "Organizações",
  events: "Agenda",
};
const collate = new Intl.Collator("pt-BR", { sensitivity: "base" });
const castrationForm = "https://castracaojoinville.pages.dev/";
const castrationGuide = `<section class="request-box" aria-labelledby="solicitar-ficha">
  <h2 id="solicitar-ficha">Pedir a ficha de castração</h2>
  <p>O formulário da iniciativa independente Castração Gratuita Joinville prepara a mensagem para o WhatsApp do CBEA.</p>
  <a class="primary-link" href="${castrationForm}">Preencher formulário de castração</a>
</section>`;
const unique = (items: string[]) =>
  [...new Set(items)].filter(Boolean).sort(collate.compare);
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
      ) => `<li class="row"><h3>${link(href("services", e), e.title)}</h3><p>${esc(e.description)}</p>
    <div class="row-info">${tag(costs[e.cost || ""])}<span class="meta">${esc([e.category, e.audience].filter(Boolean).join(" · "))}</span></div></li>`,
    )
    .join("")}</ul>`;
}
// Urgência primeiro; uma categoria nova cai no último grupo até ser incluída aqui.
const serviceGroups: [string, string[]][] = [
  ["Socorro, denúncia e riscos à saúde", ["Resgate de animais", "Animais silvestres", "Denúncias de maus-tratos", "Zoonoses"]],
  ["Cuidar do meu animal", ["Castração", "Animais desaparecidos", "Vacinação", "Atendimento veterinário gratuito"]],
  ["Adotar e ajudar", ["Adoção", "Voluntariado", "Apoio a protetores"]],
];
const group = (title: string, list: string) =>
  `<section class="group"><h2>${esc(title)}</h2>${list}</section>`;
function groupedServices(services: Entry[]) {
  const known = serviceGroups.flatMap(([, c]) => c);
  return [...serviceGroups, ["Outros serviços", []] as [string, string[]]]
    .map(([title, cats]) => {
      const found = services
        .filter((e) => (cats.length ? cats.includes(e.category || "") : !known.includes(e.category || "")))
        .sort((a, b) => cats.indexOf(a.category || "") - cats.indexOf(b.category || ""));
      return found.length ? group(title, serviceList(found)) : "";
    })
    .join("");
}
const submitForm =
  "https://docs.google.com/forms/d/e/1FAIpQLSdeThkDiXmmIJ0nktbtWrwLHUJnzwisaAbtH90OXUxb96C19Q/viewform";
const eventList = (events: Entry[], today = new Date()) =>
  `<ul class="event-list">${events.map((e) => eventCard(e, today)).join("")}</ul>`;
const host = (u: string) => (safeUrl(u) ? new URL(u).hostname : "");

/** Which rescue number answers now: office line on weekdays 7h–19h, the after-hours line otherwise. */
function rescueLines(rescue: Entry, at = new Date()) {
  const text = rescue.hours || "";
  const office = /Emergência:\s*[^,]*?\d{4}\s+em\s+([^.]+)\./.exec(text)?.[1];
  const shift = /Plantão[^:]*:\s*(\(\d\d\)\s*\d{4,5}-\d{4})/.exec(text)?.[1];
  // Holidays are not detected here, so the strip always shows both numbers.
  const local = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(at);
  const wd = local.find((p) => p.type === "weekday")?.value;
  const h = Number(local.find((p) => p.type === "hour")?.value);
  const daytime = wd !== "Sat" && wd !== "Sun" && h >= 7 && h < 19;
  return { office, shift, now: daytime || !shift ? rescue.phone! : shift };
}

/** Strip shown on every page: who answers an injured street animal, by time of day. */
export function emergency(services: Entry[], at = new Date()) {
  const rescue = services.find((e) => e.slug === "socorro-animal-de-rua");
  if (!rescue?.phone) return "";
  const { office, shift, now } = rescueLines(rescue, at);
  const wild = services.find((e) => e.slug === "socorro-animal-silvestre");
  const wildCall = /\b190\b/.test(wild?.hours || "");
  const parts = [
    `<span>${esc(office ? office[0].toUpperCase() + office.slice(1) : "Emergência")}: ${phoneMarkup(rescue.phone)}</span>`,
    shift ? `<span>Fora desse horário: ${phoneMarkup(shift)}</span>` : "",
    wildCall && wild
      ? `<span>${link(href("services", wild), "Animal silvestre")} em extrema urgência: ${phoneMarkup("190")}</span>`
      : "",
  ];
  return `<aside class="alert" aria-label="Animal de rua ferido"><div class="wrap alert-inner"><strong>Animal de rua ferido?</strong>${parts.join("")}</div></aside>
  <a class="call-bar" href="${esc(telHref(now))}">${icons.phone} Socorro animal: <b>${esc(now)}</b></a>`;
}

interface Triage {
  key: string;
  label: string;
  slug: string;
  urgent?: boolean;
}
const triage: Triage[] = [
  { key: "ferido", label: "Animal de rua ferido", slug: "socorro-animal-de-rua", urgent: true },
  { key: "castrar", label: "Quero castrar", slug: "castracao" },
  { key: "adotar", label: "Quero adotar", slug: "adotar-no-cbea" },
  { key: "maus-tratos", label: "Vi maus-tratos", slug: "denunciar-maus-tratos" },
  { key: "silvestre", label: "Achei um animal silvestre", slug: "socorro-animal-silvestre" },
  { key: "perdido", label: "Meu animal sumiu", slug: "animal-desaparecido" },
];
const sentences = (s = "", n = 3) =>
  s
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean)
    .slice(0, n);
function triageAction(e: Entry) {
  if (e.slug === "castracao")
    return `<a class="btn btn-primary" href="${castrationForm}">Preencher formulário de castração</a>`;
  if (e.phone) {
    const number = e.slug === "socorro-animal-de-rua" ? rescueLines(e).now : e.phone;
    return `<a class="btn btn-primary" href="${esc(telHref(number))}">Ligar ${esc(number)}</a>`;
  }
  if (e.whatsapp)
    return `<a class="btn btn-primary" href="https://wa.me/55${esc(e.whatsapp.replace(/\D/g, ""))}">Mandar mensagem ${esc(e.whatsapp)}</a>`;
  if (e.website && safeUrl(e.website))
    return `<a class="btn btn-primary" href="${esc(e.website)}">Abrir o canal oficial</a>`;
  return "";
}
function triagePanel(t: Triage, e: Entry, orgs: Entry[], open: boolean) {
  const org = orgs.find((o) => o.slug === e.organization);
  const steps = sentences(e.steps);
  return `<div class="triage-panel" id="painel-${t.key}" data-painel="${t.key}"${open ? "" : " hidden"}>
    <div>
      <div class="badges">${t.urgent ? tag("Urgente", "urgent") : ""}${tag(e.category)}${e.cost ? tag(costs[e.cost], "check") : ""}</div>
      <h3>${esc(e.title)}</h3>
      ${e.eligibility ? `<p class="who">${esc(sentences(e.eligibility, 2).join(" "))}</p>` : ""}
      ${org ? `<p class="org">Responsável: ${link(href("organizations", org), org.title)}</p>` : ""}
    </div>
    ${steps.length ? `<ol class="steps">${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}
    <div class="triage-actions">
      ${triageAction(e)}
      ${e.hours ? `<p class="hours">${esc(e.hours)}</p>` : ""}
      <a class="btn btn-ghost" href="${href("services", e)}">Ver a ficha completa</a>
      <p class="source-note">Fonte: ${esc(host(e.sourceUrl) || "publicação oficial")} · conferido em <time datetime="${esc(e.verifiedAt)}">${esc(dateLabel(e.verifiedAt))}</time></p>
    </div>
  </div>`;
}

const searchIcon = `<svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>`;

async function home(db: D1Database, query: URLSearchParams, origin: string): Promise<PublicView> {
  const [services, orgs, events, checked] = await Promise.all([
    listed(db, "services"),
    listed(db, "organizations"),
    listed(db, "events"),
    lastCheck(db),
  ]);
  const today = new Date();
  const upcoming = events.filter((e) => Date.parse(e.end!) > +today);
  const fairs = upcoming.filter((e) => e.type === "Feira de adoção");
  const next = fairs[0];
  const options = triage.flatMap((t) => {
    const e = services.find((s) => s.slug === t.slug);
    return e ? [{ t, e }] : [];
  });
  const chosen =
    options.find((o) => o.t.key === query.get("ajuda"))?.t.key ||
    options[0]?.t.key;
  const find = (slug: string) => services.find((e) => e.slug === slug);
  const adopt = find("adotar-no-cbea");
  const foster = find("lar-temporario");
  const nextCard = next
    ? `<a class="next-card" href="${href("events", next)}">${dateBlock(next.start!)}<span>
        <span class="when">Próxima feira · ${esc(countdown(next.start!, today))}</span>
        <strong>${esc(next.title)}</strong>
        <span class="where">${esc([hours(next.start!, next.end), placeName(next)].filter(Boolean).join(" · "))}</span></span></a>`
    : "";
  return {
    wide: true,
    title: "Proteção animal em Joinville: resgate, castração e adoção",
    structured: {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "Hub Animal Joinville",
      url: origin + "/",
      inLanguage: "pt-BR",
    },
    description:
      "Encontre serviços de proteção animal, contatos oficiais, feiras de adoção e organizações de Joinville, Santa Catarina.",
    body: `<div class="hero-band"><section class="wrap hero" aria-labelledby="titulo">
      <div class="hero-text">
        <h1 id="titulo">Ajuda para animais <em>em Joinville</em></h1>
        <p class="lede">Contatos oficiais, castração gratuita, adoção e as próximas feiras, com a fonte de cada informação.</p>
        <form class="search-pill" action="/servicos" role="search">
          <label>${searchIcon}<span class="sr-only">Buscar serviços</span><input type="search" name="q" placeholder="Ex.: castração" maxlength="200"></label>
          <button>Buscar</button>
        </form>
      </div>
      <div class="hero-figure">
        <img src="/plates/joinville-depois-da-chuva.webp" alt="Um cachorro caramelo e um gato malhado numa varanda depois da chuva, entre hibiscos." width="1152" height="768" fetchpriority="high">
        ${nextCard}
      </div>
    </section></div>
    ${
      options.length
        ? `<section class="band-deep" id="triagem" aria-labelledby="triagem-titulo"><div class="wrap band-inner">
      <div class="band-head"><h2 id="triagem-titulo">O que está acontecendo?</h2><p>Escolha a situação. Mostramos quem atende, como pedir e o contato certo.</p></div>
      <ul class="chips">${options
        .map(
          ({ t }) =>
            `<li><a class="chip" href="/?ajuda=${t.key}#triagem" data-ajuda="${t.key}" aria-controls="painel-${t.key}" aria-current="${t.key === chosen}">${esc(t.label)}</a></li>`,
        )
        .join("")}</ul>
      <p class="sr-only" id="triagem-aviso" aria-live="polite"></p>
      ${options.map(({ t, e }) => triagePanel(t, e, orgs, t.key === chosen)).join("")}
    </div></section>`
        : ""
    }
    <section class="wrap split" aria-labelledby="feiras">
      <div class="stack">
        <h2 id="feiras">Próximas feiras de adoção</h2>
        <p class="lede">Toda manhã o site lê as fontes oficiais. O que traz dia, horário e local entra na agenda com o link da publicação.</p>
        ${checked}
      </div>
      <div class="stack-tight">
        ${
          fairs.length
            ? `<p class="event-reminder">${esc(eventReminder)}</p>` + eventList(fairs.slice(0, 3), today)
            : `<div class="empty-card"><p>Nenhuma feira confirmada por enquanto. Você também pode conhecer os cães e gatos acolhidos pelo CBEA e pedir a adoção pelo Joinville Fácil.</p>${adopt ? `<a class="btn btn-primary" href="${href("services", adopt)}">Ver como adotar no CBEA</a>` : ""}</div>`
        }
        <a class="more" href="/agenda">Ver a agenda completa</a>
        ${submitLink}
      </div>
    </section>
    <section class="wrap cards" aria-label="Outras formas de ajudar">
      ${adopt ? `<a class="card" href="${href("services", adopt)}"><img src="/plates/feira-ilustrada.webp" alt="" width="498" height="498" loading="lazy"><span class="card-body"><strong>Adotar</strong><span>Conheça cães e gatos do CBEA na feira virtual ou numa feira de adoção.</span></span></a>` : ""}
      ${foster ? `<a class="card" href="${href("services", foster)}"><img src="/plates/atendimento-ilustrado.webp" alt="" width="498" height="498" loading="lazy"><span class="card-body"><strong>Ajudar sem adotar</strong><span>Ofereça lar temporário para um animal acolhido pelo CBEA.</span></span></a>` : ""}
      <div class="trust-card">
        <p>${services.length} serviços e ${orgs.length} organizações, cada um com a fonte.</p>
        <ul><li>Toda ficha mostra a publicação original e a data da conferência.</li><li>Site independente, sem cadastro e sem cookies próprios.</li></ul>
        <a href="/sobre">Como o site funciona</a>
      </div>
    </section>`,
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
    title: "Serviços para animais em Joinville",
    description:
      "Resgate, castração gratuita, microchipagem, denúncia de maus-tratos e adoção em Joinville: quem atende, quem pode pedir e o contato oficial.",
    body: `
    ${pageHeading("Serviços para animais em Joinville", "Confira os critérios e o canal de solicitação de cada atendimento.")}
    <form action="/servicos" role="search"><div class="searchbar"><label>Palavra-chave<input type="search" name="q" value="${esc(query.get("q") || "")}" placeholder="Serviço ou necessidade" maxlength="200"></label><button>Buscar</button></div>
    <details class="filter-box"${["categoria", "especie", "acesso", "publico"].some((k) => query.get(k)) ? " open" : ""}><summary>Filtrar por categoria, espécie ou público</summary><div class="filters">${menu("Categoria", "categoria", choices(categories), query)}${menu("Espécie", "especie", choices(unique(all.flatMap((e) => e.species || []))), query)}
    ${menu("Condição de acesso", "acesso", Object.entries(costs), query)}${menu("Público", "publico", choices(unique(all.map((e) => e.audience || ""))), query)}
    <button>Aplicar filtros</button>${link("/servicos", "Limpar filtros")}</div></details></form>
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
            ? entries.length === all.length
              ? groupedServices(entries)
              : serviceList(entries)
            : empty(
                "Nenhum serviço corresponde a esta seleção. Tente outra palavra ou remova um filtro.",
              ))
    }</section>`,
  };
}

const monthName = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});
function calendar(
  events: Entry[],
  leads: LeadRow[],
  month: string,
  base: string,
  today: string,
) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const shift = (n: number) => {
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    return d.toISOString().slice(0, 7);
  };
  const cells: string[] = Array(first.getUTCDay()).fill("<td></td>");
  for (let d = 1; d <= days; d++) {
    const iso = month + "-" + String(d).padStart(2, "0");
    const found = events.filter((e) => localDay(e.start!) === iso);
    const lead = leads.find((l) => l.day === iso);
    const label = dateLabel(iso);
    const now = iso === today ? ' aria-current="date"' : "";
    cells.push(
      found.length
        ? `<td><a class="has-event" href="${found.length > 1 ? "#evento-" + esc(found[0].slug) : href("events", found[0])}" aria-label="${esc(label + ": " + found.map((e) => e.title).join("; "))}"${now}>${d}</a></td>`
        : lead
          ? `<td><a class="has-lead" href="#a-confirmar" aria-label="${esc(label + ": " + lead.title + ", a confirmar")}"${now}>${d}</a></td>`
          : `<td><span${iso === today ? ' class="today"' : ""}${now}>${d}</span></td>`,
    );
  }
  while (cells.length % 7) cells.push("<td></td>");
  const rows = [];
  for (let i = 0; i < cells.length; i += 7)
    rows.push("<tr>" + cells.slice(i, i + 7).join("") + "</tr>");
  const week = [
    ["D", "domingo"],
    ["S", "segunda"],
    ["T", "terça"],
    ["Q", "quarta"],
    ["Q", "quinta"],
    ["S", "sexta"],
    ["S", "sábado"],
  ];
  const sep = base.includes("?") ? "&" : "?";
  return `<section class="calendar" aria-labelledby="mes">
    <div class="calendar-head"><a href="${esc(base + sep + "mes=" + shift(-1) + "#mes")}" aria-label="Mês anterior">${icons.previous}</a><h2 id="mes">${esc(monthName.format(first))}</h2><a href="${esc(base + sep + "mes=" + shift(1) + "#mes")}" aria-label="Próximo mês">${icons.next}</a></div>
    <table><thead><tr>${week.map(([s, l]) => `<th scope="col"><abbr title="${l}">${s}</abbr></th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>
    <ul class="legend"><li>Dia com evento</li>${leads.length ? '<li class="l-lead">Data a confirmar</li>' : ""}<li class="l-today">Hoje</li></ul>
  </section>`;
}

async function agendaView(
  db: D1Database,
  query: URLSearchParams,
  archived: boolean,
): Promise<PublicView> {
  const type = query.get("tipo");
  const all = await listed(db, "events", archived);
  const events = all.filter(
    (e) =>
      (!type || e.type === type) &&
      (!archived || Date.parse(e.end!) <= Date.now()),
  );
  const path = archived ? "/agenda/arquivo" : "/agenda";
  const title = archived ? "Arquivo da agenda" : "Agenda de feiras e campanhas";
  const lead = archived
    ? "Consulte os eventos encerrados em Joinville."
    : "Datas divulgadas pelos organizadores e coletadas das fontes oficiais. Os horários são de Joinville.";
  const filters = `<form class="filters" action="${path}">${menu("Tipo de evento", "tipo", choices(eventTypes), query)}<button>Filtrar eventos</button></form>`;
  if (archived)
    return {
      title,
      body: `${pageHeading(title, lead)}
    <div class="actions">${link("/agenda", "Voltar à agenda")}</div>${filters}
    <section>${sectionHeading("Eventos encerrados")}${events.length ? eventList(events) : empty("Nenhum evento encerrado nesta seleção.")}</section>`,
    };
  const today = localDay(new Date());
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(query.get("mes") || "")
    ? query.get("mes")!
    : today.slice(0, 7);
  const base = type ? "/agenda?tipo=" + encodeURIComponent(type) : "/agenda";
  const [leads, runs] = await Promise.all([openLeads(db), sourceRuns(db)]);
  return {
    wide: true,
    title: "Feiras de adoção e campanhas em Joinville",
    description:
      "Próximas feiras de adoção, mutirões e campanhas para animais em Joinville, com data, horário, local e link da publicação original.",
    body: `<div class="wrap page">${pageHeading(title, lead)}
    <div class="agenda-grid">
      ${calendar(events, leads, month, base, today)}
      <section class="stack-tight" aria-labelledby="proximos">
        ${sectionHeading("Próximos eventos", link("/agenda/arquivo", "Ver eventos encerrados"), "proximos")}
        ${filters}
        <p class="event-reminder">${esc(eventReminder)}</p>${await lastCheck(db)}
        ${events.length ? eventList(events) : empty("Nenhum evento confirmado nesta seleção. Consulte a agenda novamente mais tarde.")}
        ${
          leads.length
            ? `<section class="stack-tight" aria-labelledby="a-confirmar">${sectionHeading("A confirmar", "", "a-confirmar")}<p>Datas que as fontes citam, mas sem todos os detalhes. Confira na publicação antes de ir.</p>${leadList(leads)}</section>`
            : ""
        }
        ${fairSources()}
        ${sourcesBox(runs)}
        ${submitLink}
      </section>
    </div></div>
    <section class="band-deep" aria-labelledby="como"><div class="wrap band-inner">
      <div class="band-head"><h2 id="como">Como a agenda se atualiza sozinha</h2><p>Sem planilha manual: uma rotina lê as fontes toda manhã e guarda o que encontrou.</p></div>
      <ol class="how">
        <li><strong>Toda manhã, às 06h17</strong><span>A rotina lê notícias da Prefeitura, sites de shoppings e o Adotar.com.br. A lista completa está na caixa de fontes, acima.</span></li>
        <li><strong>Só entra o que está completo</strong><span>Um evento é publicado quando a fonte oficial traz dia, horário e endereço. Datas incompletas aparecem como “a confirmar”.</span></li>
        <li><strong>Cada evento leva a fonte</strong><span>A página do evento mostra o link da publicação original e quando ela foi lida.</span></li>
        <li><strong>Organizadores também enviam</strong><span>Quem organiza uma feira pode ${link("/divulgar", "divulgar pelo formulário")}. A equipe confere antes de publicar.</span></li>
      </ol>
    </div></section>`,
  };
}

async function organizationsView(db: D1Database): Promise<PublicView> {
  const entries = await listed(db, "organizations");
  const isPublic = (e: Entry) => (e.area || "").startsWith("Órgão");
  const rows = (items: Entry[]) =>
    `<ul class="list">${items.map((e) => `<li class="row"><h3>${link(href("organizations", e), e.title)}</h3><p>${esc(e.description)}</p>${e.area ? `<p class="meta">${esc(e.area)}</p>` : ""}</li>`).join("")}</ul>`;
  const groups: [string, Entry[]][] = [
    ["ONGs e grupos voluntários", entries.filter((e) => !isPublic(e))],
    ["Órgãos públicos", entries.filter(isPublic)],
  ];
  return {
    title: "ONGs e órgãos de proteção animal em Joinville",
    description:
      "ONGs, grupos voluntários e órgãos públicos que cuidam de animais em Joinville, com contatos, serviços e fonte de cada informação.",
    body: `${pageHeading("Organizações", "ONGs, grupos voluntários e órgãos públicos que atuam na proteção animal em Joinville.")}
    <div>${entries.length ? groups.map(([title, items]) => (items.length ? group(title, rows(items)) : "")).join("") : empty("Nenhuma organização verificada até o momento.")}</div>`,
  };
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
    ? `<section class="contact-box"><h2>Contatos e atendimento</h2><dl>${fields}</dl></section>`
    : "";
}
function evidence(e: Entry) {
  const status = e.automatic
    ? "Coletado automaticamente de notícia da Prefeitura · confira a publicação original"
    : e.cost === "incerto"
      ? "Fonte consultada · Gratuidade sem confirmação"
      : "Informações conferidas na fonte";
  const host = safeUrl(e.sourceUrl) ? new URL(e.sourceUrl).hostname : "";
  return `<section class="evidence"><h2>Fonte e verificação</h2><p>${tag(status)}</p>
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
    title: /joinville/i.test(e.title) ? e.title : e.title + " em Joinville",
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
      ${term("Término", `<time datetime="${esc(e.end)}">${esc(dateLabel(e.end!, true))}</time>`)}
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
      endDate: e.end,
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
  const runs = (await sourceRuns(db))
    .map((r) => {
      const state =
        r.status === "never"
          ? "ainda sem execução"
          : r.status === "ok"
            ? "concluída em " + dateLabel(r.at!, true)
            : r.status === "failed"
              ? "falhou em " + dateLabel(r.at!, true)
              : "em andamento";
      return `<li>${link(r.url, r.title)}: ${esc(state)}</li>`;
    })
    .join("");
  return {
    title: "Sobre o projeto",
    body: `<article class="detail">${pageHeading("Sobre o Hub Animal Joinville", "Um diretório independente para quem busca ajuda com animais em Joinville, Santa Catarina.")}
    ${paragraph("De onde vêm as informações", "Cada serviço, organização e evento tem uma publicação de referência e a data em que foi conferido. A gratuidade, os documentos e os limites de atendimento aparecem na ficha do serviço.")}
    ${paragraph("Como a agenda é atualizada", "Uma vez por semana a equipe revisa as publicações das ONGs, protetores e órgãos públicos e atualiza a agenda. Além disso, diariamente às 06h17, no horário de Joinville, uma rotina automática lê as notícias públicas da Prefeitura de Joinville, o calendário de feiras do Shopping Mueller, as publicações do Garten Shopping e a lista de feiras do Adotar.com.br. Quando uma notícia da Prefeitura traz dia, horário e local, o evento entra na agenda com o selo de coleta automática e o link da notícia original. As outras datas aparecem como “a confirmar”, com o link da fonte, até alguém da equipe conferir. Eventos encerrados ficam no arquivo.")}
    <section><h2>Última busca automática por fonte</h2><ul>${runs}</ul></section>
    <p class="actions">${link("/privacidade", "Consultar o aviso de privacidade")}</p></article>`,
  };
}

export async function publicView(
  env: Env,
  url: URL,
): Promise<PublicView | null> {
  const [view, services] = await Promise.all([
    route(env, url),
    listed(env.DB, "services"),
  ]);
  if (view) view.alert = emergency(services);
  return view;
}

async function route(env: Env, url: URL): Promise<PublicView | null> {
  const path = url.pathname.replace(/\/$/, "") || "/";
  if (path === "/") return home(env.DB, url.searchParams, url.origin);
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
