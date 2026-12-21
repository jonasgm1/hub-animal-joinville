// Small HTML pieces shared by the home, the agenda and the detail pages.
import { monitorSources } from "./collect";
import { esc, link } from "./html";
import { dateLabel, norm, paths, safeUrl, type Entry, type Table } from "./model";

const zone = "America/Sao_Paulo";
export const clock = new Intl.DateTimeFormat("pt-BR", {
  timeZone: zone,
  hour: "2-digit",
  minute: "2-digit",
});
const dayFormat = new Intl.DateTimeFormat("pt-BR", {
  timeZone: zone,
  day: "2-digit",
});
const weekdayFormat = new Intl.DateTimeFormat("pt-BR", {
  timeZone: zone,
  weekday: "short",
});
const monthFormat = new Intl.DateTimeFormat("pt-BR", {
  timeZone: zone,
  month: "short",
});
const isoDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: zone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const short = (f: Intl.DateTimeFormat, d: Date) =>
  f.format(d).replace(".", "");

/** The calendar day (YYYY-MM-DD) of an instant in Joinville. */
export const localDay = (d: Date | string | number) =>
  isoDay.format(new Date(d));

/** Whole days from today to the day of `iso`, both in Joinville. */
export function daysUntil(iso: string, today = new Date()) {
  return Math.round(
    (Date.parse(localDay(iso)) - Date.parse(localDay(today))) / 86400000,
  );
}
export function countdown(iso: string, today = new Date()) {
  const n = daysUntil(iso, today);
  if (n < 0) return "";
  if (n === 0) return "Hoje";
  if (n === 1) return "Amanhã";
  return "Em " + n + " dias";
}

/** "10h–15h", or "10h30–15h" when the minutes matter. */
export function hours(start: string, end?: string) {
  const h = (iso: string) => clock.format(new Date(iso)).replace(/:00$/, "h").replace(":", "h");
  return end ? h(start) + "–" + h(end) : h(start);
}

export const href = (table: Table, e: Entry) =>
  "/" + paths[table] + "/" + encodeURIComponent(e.slug);
export const tag = (label?: string, kind = "") =>
  label ? `<span class="tag${kind ? " badge-" + kind : ""}">${esc(label)}</span>` : "";
export const empty = (text: string) => `<p class="empty">${esc(text)}</p>`;
export function sectionHeading(title: string, more = "", id = "") {
  return `<div class="section-head"><h2${id ? ` id="${esc(id)}"` : ""}>${esc(title)}</h2>${more}</div>`;
}

export function phoneMarkup(value: string, whatsapp = false) {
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
export function telHref(value: string) {
  const digits = value.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  return digits.length === 3 ? "tel:" + digits : "tel:+55" + digits;
}
export function publicContact(value: string) {
  if (safeUrl(value)) return link(value, value);
  if (/^[\w.!%+-]+@[\w.-]+\.[a-z]{2,}$/i.test(value))
    return link("mailto:" + value, value);
  return phoneMarkup(value);
}

const icon = (d: string) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export const icons = {
  phone: icon("M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2Z"),
  arrow: icon("M5 12h14m-6-6 6 6-6 6"),
  previous: icon("m15 5-7 7 7 7"),
  next: icon("m9 5 7 7-7 7"),
};

export const eventReminder =
  "Antes de sair, confirme data, horário e local na página do evento ou diretamente com a ONG ou organização responsável.";
export const submitLink = `<a class="cta-dark" href="/divulgar"><span>Organiza uma feira em Joinville? Divulgue aqui</span>${icons.arrow}</a>`;

/** Violet date stamp: day and month (and weekday in the large version). */
export function dateBlock(iso: string, big = false, past = false) {
  const d = new Date(iso);
  const extra = big
    ? short(monthFormat, d) + " · " + short(weekdayFormat, d)
    : short(monthFormat, d);
  return `<time class="date-block${big ? " big" : ""}${past ? " past" : ""}" datetime="${esc(iso)}" aria-label="${esc(dateLabel(iso))}"><b>${esc(dayFormat.format(d))}</b><span aria-hidden="true">${esc(extra)}</span></time>`;
}

export function origin(e: Entry) {
  return e.automatic
    ? tag("Coletado automaticamente", "auto")
    : tag("Conferido pela equipe");
}

export function placeName(e: Entry) {
  return (e.location || "").replace(/, Joinville\/SC$/, "");
}

export function eventCard(e: Entry, today = new Date()) {
  const ended = Date.parse(e.end!) <= +today;
  const soon = ended ? "" : countdown(e.start!, today);
  return `<li class="event-card" id="evento-${esc(e.slug)}">${dateBlock(e.start!, true, ended)}<div>
    <div class="badges">${origin(e)}${soon ? tag(soon, "soon") : ""}${ended ? tag("Encerrado", "check") : ""}</div>
    <h3>${link(href("events", e), e.title)}</h3>
    <p class="where">${esc([hours(e.start!, e.end), placeName(e)].filter(Boolean).join(" · "))}</p></div></li>`;
}

// Most recent successful automatic search, so visitors can tell the agenda is not stale.
export async function lastCheck(db: D1Database) {
  const row = await db
    .prepare("SELECT max(finished_at) AS at FROM scrape_runs WHERE status='ok'")
    .first<{ at: string | null }>();
  return row?.at
    ? `<p class="last-check">Última busca automática nas fontes oficiais: <time datetime="${esc(row.at)}">${esc(dateLabel(row.at, true))}</time>. A data em que cada evento foi conferido com a publicação original aparece na página dele.</p>`
    : "";
}

export interface SourceRun {
  title: string;
  url: string;
  status: "ok" | "failed" | "running" | "never";
  at: string | null;
}
export async function sourceRuns(db: D1Database): Promise<SourceRun[]> {
  const { results } = await db
    .prepare(
      "SELECT source_id,status,finished_at FROM scrape_runs r WHERE started_at=(SELECT max(started_at) FROM scrape_runs WHERE source_id=r.source_id)",
    )
    .all<{ source_id: string; status: string; finished_at: string | null }>();
  return monitorSources.map((s) => {
    const r = results.find((r) => r.source_id === s.url);
    return {
      title: s.title,
      url: s.url,
      status: !r
        ? "never"
        : r.status === "ok" || r.status === "failed"
          ? r.status
          : "running",
      at: r?.finished_at ?? null,
    };
  });
}

/** Compact source list: "Prefeitura · notícias ... — lida". */
export function sourcesBox(runs: SourceRun[]) {
  const last = runs
    .filter((r) => r.status === "ok")
    .map((r) => r.at)
    .filter(Boolean)
    .sort()
    .pop();
  const state = (r: SourceRun) =>
    r.status === "ok"
      ? `<span class="ok">lida</span>`
      : r.status === "failed"
        ? `<span class="fail">falhou</span>`
        : `<span>aguardando</span>`;
  return `<details class="sources-box"><summary>${last ? `Fontes lidas em <time datetime="${esc(last)}">${esc(dateLabel(last, true))}</time>` : "Fontes da coleta automática"}</summary>
    <ul>${runs.map((r) => `<li><span>${link(r.url, r.title)}</span>${state(r)}</li>`).join("")}</ul></details>`;
}

export function fairSources() {
  return `<details class="fair-sources"><summary>Onde procurar mais feiras</summary>
    <ul>
      <li>${link("https://muellerjoinville.com.br/atracao/shopping-mueller-divulga-calendario-de-feirinhas-de-adocao-animal-para-2026/", "Shopping Mueller")} · calendário com Patinhas Carentes e Turma do Gatil.</li>
      <li>${link("https://www.gartenshopping.com.br/fique-por-dentro/", "Garten Shopping")} · publicações do shopping, incluindo feiras com grupos locais.</li>
      <li>${link("https://abrigoanimal.org.br/", "Abrigo Animal")} e ${link("https://frada.com.br/", "FRADA")} · canais oficiais das organizações.</li>
      <li>${link("https://adotar.com.br/feiras-adocao/joinville-sc", "Adotar.com.br")} · lista complementar. Confirme no anúncio original.</li>
    </ul></details>`;
}

export interface LeadRow {
  url: string;
  day: string;
  title: string;
  place: string | null;
}
/**
 * Future dates from the sources that no event covers yet. An event covers a lead on the same
 * day at the same place; a lead without a place is covered by any event that day. Events that
 * ended today still count, so a fair does not come back as "a confirmar" after it closes.
 */
export async function openLeads(db: D1Database) {
  const today = localDay(new Date());
  const { results } = await db
    .prepare(
      "SELECT url,day,title,place FROM leads WHERE day>=? GROUP BY day,url ORDER BY day,title LIMIT 24",
    )
    .bind(today)
    .all<LeadRow>();
  const { results: events } = await db
    .prepare(
      "SELECT json_extract(data,'$.start') AS start,json_extract(data,'$.location') AS location FROM events WHERE ends_at>=? AND (status='published' OR actor='agenda')",
    )
    .bind(today + "T03:00:00.000Z")
    .all<{ start: string; location: string | null }>();
  return results.filter(
    (l) =>
      !events.some(
        (e) =>
          localDay(e.start) === l.day &&
          (!l.place || norm(e.location || "").includes(norm(l.place))),
      ),
  );
}
export function leadList(leads: LeadRow[]) {
  return `<ul class="leads">${leads
    .map((l) => {
      const host = safeUrl(l.url) ? new URL(l.url).hostname.replace(/^www\./, "") : "";
      return `<li><span class="badges">${tag("A confirmar", "soon")}</span><strong>${esc(l.title)}</strong>
      <span><time datetime="${esc(l.day)}">${esc(dateLabel(l.day))}</time>${l.place ? " · " + esc(l.place) : ""}</span>
      ${host ? `<span>Fonte: ${link(l.url, host)}</span>` : ""}</li>`;
    })
    .join("")}</ul>`;
}
