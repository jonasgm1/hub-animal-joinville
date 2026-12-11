import { parseHTML } from "linkedom/worker";
import robotsParser from "robots-parser";
import registry from "../data/sources.json" with { type: "json" };
import catalog from "../data/seed.json" with { type: "json" };
import { type Entry, localUTC, safeUrl, slugify } from "./model";

export type SourceKind = "events" | "service" | "calendar" | "listing";
export interface MonitorSource {
  id: string;
  kind: SourceKind;
  url: string;
  title: string;
  /** How the event page names the source ("notícia da Prefeitura de Joinville"). */
  label: string;
  /** Calendars only: the full address of the venue and its public contact. */
  venue?: string;
  contact?: string;
}
export interface Observation {
  url: string;
  context: string;
  published?: string;
  /** Events the page states with day, hours and place: published automatically. */
  drafts?: Entry[];
  /** The page lists every upcoming edition: automatic events missing from it were cancelled. */
  complete?: boolean;
}
type FetchPage = (url: string, init: RequestInit) => Promise<Response>;
type Policy = ReturnType<typeof robotsParser>;

/** One run of the collector: shares robots.txt and pages between sources and caps the requests. */
export interface Collector {
  fetcher: FetchPage;
  robots: Map<string, Promise<{ policy: Policy; delay: number }>>;
  pages: Map<string, Promise<string>>;
  /** Article URLs already read in this run, so overlapping searches read each news item once. */
  read: Set<string>;
  /** URLs that earlier runs settled for good (old news, past events): never read again. */
  settled: (url: string) => boolean;
  now: number;
  requests: number;
}
export function collector(
  fetcher: FetchPage = fetch,
  options: { settled?: (url: string) => boolean; now?: number } = {},
): Collector {
  return {
    fetcher,
    robots: new Map(),
    pages: new Map(),
    read: new Set(),
    settled: options.settled ?? (() => false),
    now: options.now ?? Date.now(),
    requests: 0,
  };
}

const publisher = "https://www.joinville.sc.gov.br";
// Each kind of source reads only from the origins reviewed for it (see docs/coleta.md).
const allowedOrigins: Record<SourceKind, string[]> = {
  events: [publisher],
  service: [publisher],
  calendar: ["https://muellerjoinville.com.br"],
  listing: ["https://adotar.com.br"],
};
const agent = "AnimalJoinville";
const pageLimit = 700 * 1024;
// Cloudflare's free plan allows 50 subrequests per invocation; keep a margin for retries.
export const requestBudget = 44;
const articlesPerSource = 6;

export const monitorSources: MonitorSource[] = (
  registry as Array<Record<string, string>>
).map(({ id, kind, url, title, label, venue, contact }) => {
  const k = kind as SourceKind;
  if (!allowedOrigins[k]?.includes(new URL(url).origin) || !label)
    throw new Error("Fonte fora do catálogo de coleta.");
  return { id, kind: k, url, title, label, venue, contact };
});

const clean = (value: string) =>
  value.replace(/\s+/gu, " ").normalize("NFC").trim();
const fold = (value: string) =>
  clean(value).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const pad = (n: number | string) => String(n).padStart(2, "0");

async function download(
  url: string,
  run: Collector,
  type: "text/html" | "text/plain",
) {
  if (++run.requests > requestBudget)
    throw new Error("Limite de requisições da execução atingido.");
  const max = type === "text/plain" ? 64 * 1024 : pageLimit;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await run.fetcher(url, {
      redirect: "manual",
      credentials: "omit",
      signal: controller.signal,
      headers: {
        "user-agent":
          agent + "/1.1 (+https://hubanimaljoinville.pages.dev/sobre)",
        accept: type,
        "accept-language": "pt-BR",
      },
    });
    if (response.status !== 200 || (response.url && response.url !== url)) {
      await response.body?.cancel();
      throw new Error(
        "Fonte indisponível ou redirecionada (HTTP " + response.status + ").",
      );
    }
    const mime = response.headers
      .get("content-type")
      ?.split(";")[0]
      .trim()
      .toLowerCase();
    if (
      mime !== type ||
      Number(response.headers.get("content-length")) > max ||
      !response.body
    ) {
      await response.body?.cancel();
      throw new Error("Tipo ou tamanho da resposta fora do esperado.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let html = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > max) {
          await reader.cancel();
          throw new Error("Fonte excedeu o limite de leitura.");
        }
        html += decoder.decode(value, { stream: true });
      }
      return html + decoder.decode();
    } finally {
      reader.releaseLock();
    }
  } finally {
    clearTimeout(timer);
  }
}

// robots.txt is read once per origin and run; a failure blocks every source of that origin.
function rules(origin: string, run: Collector) {
  let pending = run.robots.get(origin);
  if (!pending) {
    const robotsUrl = origin + "/robots.txt";
    pending = download(robotsUrl, run, "text/plain").then((text) => {
      if (!/^\s*user-agent\s*:/im.test(text))
        throw new Error("Diretrizes robots.txt inválidas.");
      const policy = robotsParser(robotsUrl, text);
      const delay = policy.getCrawlDelay(agent) ?? 0;
      if (delay > 10)
        throw new Error("Intervalo de coleta da origem exige revisão.");
      return { policy, delay };
    });
    run.robots.set(origin, pending);
  }
  return pending;
}

async function page(url: string, run: Collector) {
  const { policy, delay } = await rules(new URL(url).origin, run);
  if (policy.isAllowed(url, agent) !== true)
    throw new Error("Consulta bloqueada por robots.txt.");
  let pending = run.pages.get(url);
  if (!pending) {
    if (delay > 0)
      await new Promise((resolve) => setTimeout(resolve, delay * 1000));
    pending = download(url, run, "text/html");
    run.pages.set(url, pending);
  }
  return pending;
}

function contentRoot(html: string) {
  const { document } = parseHTML(html);
  const main =
    document.querySelector("main") ?? document.querySelector('[role="main"]');
  if (!main) throw new Error("Estrutura alterada: conteúdo principal ausente.");
  for (const element of main.querySelectorAll(
    'script,style,noscript,iframe,nav,[role="navigation"],[hidden]',
  ))
    element.remove();
  return main;
}

const text = (fragment: string) =>
  clean(
    fragment
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
        String.fromCodePoint(parseInt(n, 16)),
      )
      .replace(/&nbsp;/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&"),
  );

function mainSection(html: string) {
  const start = html.search(/<main[\s>]/i),
    end = html.lastIndexOf("</main>");
  if (start < 0 || end < start)
    throw new Error("Estrutura alterada: conteúdo principal ausente.");
  return html.slice(start, end);
}

const eventWords =
  /\b(feira|feirinha|mutirao|campanha|petfolia|vacinacao|microchipagem|castracao|desfile|encontro|dia d|jingle|cãominhada|caominhada)\b/;
const animalWords =
  /\b(adocao|adote|cbea|animais|animal|caes|cachorros|gatos|felinos|castracao|pets?|tutores)\b/;

// Regex instead of a DOM: the search page is ~400 KB and a DOM parse costs ~50 ms of Worker CPU.
// Results dated by the portal more than 30 days ago are skipped without being opened.
function fairLinks(html: string, run: Collector) {
  const main = mainSection(html);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(main)?.[1] || "";
  if (!fold(text(h1)).includes("noticias")) {
    throw new Error("Estrutura alterada: lista de notícias ausente.");
  }
  let listings = 0;
  const urls: string[] = [];
  for (const match of main.matchAll(
    /<a\s[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const [whole, href, label] = match;
    const url = URL.parse(href.replace(/&amp;/g, "&"), publisher);
    if (
      !url ||
      url.origin !== publisher ||
      url.username ||
      url.password ||
      !/^\/noticias\/[a-z0-9-]+\/$/.test(url.pathname) ||
      url.search ||
      url.hash
    )
      continue;
    listings++;
    const title = fold(text(label));
    if (!eventWords.test(title) || !animalWords.test(title)) continue;
    const after = main.slice(
      match.index! + whole.length,
      match.index! + whole.length + 400,
    );
    const dated = /\b(\d{2})\/(\d{2})\/(\d{4})\b/.exec(after);
    if (dated) {
      const listed = Date.UTC(+dated[3], +dated[2] - 1, +dated[1]);
      if (listed < run.now - 30 * 86400000) continue;
    }
    if (!urls.includes(url.href)) urls.push(url.href);
  }
  if (
    !listings &&
    !/nenhum resultado|nenhuma noticia encontrada/.test(fold(text(main)))
  ) {
    throw new Error("Estrutura alterada: links das notícias ausentes.");
  }
  return urls;
}

const weekdays = [
  "domingo",
  "segunda",
  "terca",
  "quarta",
  "quinta",
  "sexta",
  "sabado",
];
const months = [
  "janeiro",
  "fevereiro",
  "marco",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

// The announced day, read relative to the publication date in Joinville time (YYYY-MM-DD).
export function announcedDay(body: string, published: string) {
  const t = fold(body);
  const p = new Date(Date.parse(published) - 3 * 3600000);
  const base = Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
  const scan = (days: number, ok: (d: Date) => boolean) => {
    for (let i = 0; i <= days; i++) {
      const d = new Date(base + i * 86400000);
      if (ok(d)) return d.toISOString().slice(0, 10);
    }
  };
  const weekday = new RegExp(
    String.raw`\b(?:neste|nesta|deste|desta|proximo|proxima|no|na)\s+(${weekdays.join("|")})(?:-feira)?(?:,?\s*\(?(?:dia\s+)?(\d{1,2})(?:/(\d{1,2})|o? de (${months.join("|")}))?\)?)?`,
    "g",
  );
  for (const w of t.matchAll(weekday)) {
    // "no domingo" alone is too vague; "neste domingo" or "no domingo (18)" are not.
    if (!w[2] && !/^(neste|nesta|deste|desta|proxim)/.test(w[0])) continue;
    const [, name, day, month, spelledMonth] = w;
    const m = month
      ? +month
      : spelledMonth
        ? months.indexOf(spelledMonth) + 1
        : 0;
    return scan(day ? 62 : 13, (d) =>
      day
        ? d.getUTCDate() === +day && (!m || d.getUTCMonth() + 1 === m)
        : d.getUTCDay() === weekdays.indexOf(name),
    );
  }
  if (
    /\b(hoje)\b/.test(t) &&
    !/\d{1,2}\/\d{1,2}|de (janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)/.test(
      t,
    )
  )
    return new Date(base).toISOString().slice(0, 10);
  const numeric = /\b(\d{1,2})\/(\d{1,2})\b/.exec(t);
  const spelled = new RegExp(
    String.raw`\b(\d{1,2})o? de (${months.join("|")})\b`,
  ).exec(t);
  const first =
    numeric && spelled
      ? numeric.index < spelled.index
        ? numeric
        : spelled
      : numeric || spelled;
  const [day, month] = !first
    ? [0, 0]
    : first === numeric
      ? [+numeric[1], +numeric[2]]
      : [+spelled![1], months.indexOf(spelled![2]) + 1];
  if (!day || month < 1 || month > 12) return undefined;
  return scan(
    120,
    (d) => d.getUTCDate() === day && d.getUTCMonth() + 1 === month,
  );
}

// Hours as stated in Portuguese: "das 9h às 13h", "das 8h30 às 12h", "entre 9h e 13h",
// or only a start ("a partir das 17h", "começa às 17h"), which leaves the end estimated.
export function announcedHours(body: string) {
  const t = fold(body);
  const range =
    /\b(?:das?|entre)\s+(\d{1,2})(?:h|:)?(\d{2})?(?:h|min)?\s*(?:as|a|ate|e)\s+(\d{1,2})(?:h|:)(\d{2})?/.exec(
      t,
    ) ?? /\b(\d{1,2})h(\d{2})?\s*(?:as|a|-|–)\s*(\d{1,2})h(\d{2})?/.exec(t);
  if (range) {
    const [a, b, c, d] = [range[1], range[2], range[3], range[4]];
    if (+a < 24 && +c < 24)
      return {
        start: pad(a) + ":" + pad(b || 0),
        end: pad(c) + ":" + pad(d || 0),
        index: range.index,
      };
  }
  const open =
    /\b(?:a partir das?|comeca as?|comecam as?|inicia as?|iniciam as?|inicio as?|inicio previsto para as|abre as?|com inicio as?)\s+(\d{1,2})(?:h|:)(\d{2})?/.exec(
      t,
    );
  if (open && +open[1] < 24)
    return { start: pad(open[1]) + ":" + pad(open[2] || 0), index: open.index };
}

const venueWords =
  "praça|praca|parque|shopping|arena|ginásio|ginasio|sede|centro de bem-estar animal|centro de eventos|expoville|terminal|escola|igreja|associação|associacao|rua|avenida|av\\.|rodovia|estrada|kartódromo|kartodromo|largo|cidadela|estação|estacao|mercado|teatro|biblioteca|sociedade|clube|subprefeitura|unidade básica|ubs|cobasi|petz";

// The place, preferring a venue followed by its address in parentheses.
export function announcedPlace(body: string, from = 0) {
  const tail = body.slice(Math.max(0, from - 300));
  const withAddress =
    /\b(?:no|na|nos|nas|em)\s+([^.;:]{3,160}?\((?:rua|r\.|avenida|av\.|rodovia|estrada|praça|praca|travessa|servidão)\s[^)]{2,120}\))/iu.exec(
      tail,
    ) ??
    /\b(?:no|na|nos|nas|em)\s+([^.;:]{3,160}?\((?:rua|r\.|avenida|av\.|rodovia|estrada|praça|praca|travessa|servidão)\s[^)]{2,120}\))/iu.exec(
      body,
    );
  if (withAddress) return clean(withAddress[1]);
  const venue = new RegExp(
    String.raw`(?:^|[\s,(])(?:no|na|nos|nas|em|a|o)\s+((?:${venueWords})(?=\s)[^.;:,()]{2,90}?)(?=\s*(?:[,.;:()]|\s(?:no|na|em|de|com|e|a partir|das?|às|as|neste|nesta|que|para|durante|onde|reunindo)\s|$))`,
    "iu",
  );
  const found = venue.exec(tail) ?? venue.exec(body);
  if (!found) return undefined;
  let place = clean(found[1]);
  // Keep the neighbourhood when the text gives it right after the venue ("no Centro").
  const next = body
    .slice(body.indexOf(found[1]) + found[1].length)
    .match(
      /^,?\s*(?:no|na)\s+(?:bairro\s+)?([A-ZÀ-Ú][\wÀ-ú]+(?:\s+[A-ZÀ-Ú][\wÀ-ú]+){0,2})/u,
    );
  if (next && !/^joinville$/i.test(next[1])) place += ", " + next[1];
  return place;
}

// Addresses always end in "Joinville/SC", without repeating the city.
export function inJoinville(place: string) {
  const p = clean(place).replace(/[,.\s]+$/, "");
  if (/joinville\s*[/,-]\s*sc$/i.test(p))
    return p.replace(/joinville\s*[/,-]\s*sc$/i, "Joinville/SC");
  if (/,\s*joinville$/i.test(p)) return p + "/SC";
  return p + ", Joinville/SC";
}

function eventType(kind: string) {
  return /\b(feira|feirinha)\b/.test(kind) && /adoc|adote/.test(kind)
    ? "Feira de adoção"
    : /\bmutirao\b/.test(kind)
      ? "Mutirão"
      : /\b(campanha|vacinacao|castracao|microchipagem|dia d)\b/.test(kind)
        ? "Campanha"
        : /adoc|adote/.test(kind)
          ? "Feira de adoção"
          : "Encontro";
}

// The catalog organization a free-text organizer refers to, if any.
const organizations = (catalog as { organizations: Entry[] }).organizations;
export function organizationOf(name: string) {
  const n = fold(name);
  if (!n) return undefined;
  return organizations.find((o) => {
    const title = fold(o.title);
    const acronym = /\(([a-z]{3,})\)/.exec(title)?.[1];
    return (
      n.includes(title) ||
      n.includes(o.slug.replaceAll("-", " ")) ||
      (acronym && new RegExp("\\b" + acronym + "\\b").test(n))
    );
  })?.slug;
}

function estimate(day: string, start: string, end: string | undefined) {
  const s = localUTC(day + "T" + start);
  if (end)
    return { start: s, end: localUTC(day + "T" + end), estimated: false };
  // Only a start was announced: show three hours, or until 23h, and say so on the page.
  const limit = Date.parse(localUTC(day + "T23:00"));
  return {
    start: s,
    end: new Date(Math.min(Date.parse(s) + 3 * 3600000, limit)).toISOString(),
    estimated: true,
  };
}

const summary = (body: string) =>
  (body.match(/^.{40,300}?[.!](?=\s|$)/u)?.[0] || body.slice(0, 300)).trim();

// An automatic event, only when the day, the hours and a place are all stated.
export function draftEvent(
  title: string,
  body: string,
  url: string,
  published: string,
  collectedFrom = "notícia da Prefeitura de Joinville",
): Entry | undefined {
  const day = announcedDay(body, published);
  const hours = announcedHours(body);
  if (!day || !hours) return undefined;
  const place = announcedPlace(body, hours.index);
  if (!place) return undefined;
  let when;
  try {
    when = estimate(day, hours.start, hours.end);
  } catch {
    return undefined;
  }
  if (when.end <= when.start) return undefined;
  const t = fold(body);
  const kind = fold(title + " " + body.slice(0, 400));
  const cbea = /\bcbea\b|centro de bem-estar animal/.test(t);
  return {
    slug: slugify(title).slice(0, 70).replace(/-$/, "") + "-" + day,
    title: title.slice(0, 160),
    description: summary(body),
    sourceUrl: url,
    verifiedAt: published.slice(0, 10),
    type: eventType(kind),
    start: when.start,
    end: when.end,
    ...(when.estimated ? { endEstimated: true } : {}),
    location: inJoinville(place.slice(0, 280)),
    organizer: cbea
      ? "Centro de Bem-Estar Animal (CBEA)"
      : "Prefeitura de Joinville",
    ...(cbea ? { organization: "cbea" } : {}),
    contact: url,
    automatic: true,
    collectedFrom,
  };
}

async function checksum(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}

async function describe(
  html: string,
  url: string,
  source: MonitorSource,
): Promise<Observation> {
  const main = contentRoot(html);
  const title = clean(main.querySelector("h1")?.textContent || "");
  const article =
    main.querySelector("article") ??
    main.querySelector('[itemprop="articleBody"]');
  if (!title || !article)
    throw new Error("Estrutura alterada: título ou artigo ausente.");
  const body = clean(article.innerText);
  const headings = fold(
    Array.from(article.querySelectorAll("h2,h3"), (h) => h.textContent).join(
      " ",
    ),
  );
  if (
    body.length < 80 ||
    (source.kind === "service" &&
      (!headings.includes("quem pode") || !headings.includes("quanto custa")))
  ) {
    throw new Error("Estrutura alterada: faltam seções essenciais.");
  }
  const links = Array.from(article.querySelectorAll("a[href]"), (a) =>
    a.getAttribute("href"),
  ).join("\n");
  const fields = [title.slice(0, 240)];
  if (source.kind === "service") {
    const revision = body.match(
      /Última atualização:\s*(\d{2}\/\d{2}\/\d{4}(?:\s+às\s+\d\d:\d\d)?)/iu,
    )?.[1];
    if (revision) fields.push("Revisão indicada na carta: " + revision);
    const phones = [...new Set(body.match(/\(\d{2}\)\s*\d{4,5}[- ]\d{4}/g))];
    if (phones.length)
      fields.push("Telefones encontrados: " + phones.join(", "));
  } else {
    const announced = body.match(/\b\d{1,2}\/\d{1,2}(?:\/\d{4})?\b/g);
    const hours = body.match(/\b\d{1,2}h(?:\d{2})?\b/gi);
    if (announced)
      fields.push(
        "Datas mencionadas no texto: " +
          [...new Set(announced)].slice(0, 8).join(", "),
      );
    if (hours)
      fields.push(
        "Horários mencionados no texto: " +
          [...new Set(hours)].slice(0, 8).join(", "),
      );
  }
  fields.push(
    "Impressão digital da fonte: " +
      (await checksum([title, body, links].join("\n"))),
  );
  if (source.kind === "service") return { url, context: fields.join("\n") };
  const stamp =
    /<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i.exec(
      html,
    )?.[1];
  const published =
    stamp && Number.isFinite(Date.parse(stamp))
      ? new Date(stamp).toISOString()
      : undefined;
  if (published) fields.splice(1, 0, "Publicada em: " + published.slice(0, 10));
  const draft = published
    ? draftEvent(title, body, url, published, source.label)
    : undefined;
  return {
    url,
    context: fields.join("\n"),
    published,
    drafts: draft ? [draft] : [],
  };
}

// Shopping calendar: "Grupo – 2º sábado de cada mês 10/01 14/02 …" followed by "Horário: a partir das 10h".
export function calendarEvents(
  html: string,
  source: MonitorSource,
  today: number,
) {
  const excerpt =
    /Confira a programação\s+(\d{4})([\s\S]{0,9000}?)(?:Valor:|<\/article>)/i.exec(
      html,
    );
  if (!excerpt)
    throw new Error("Estrutura alterada: programação do calendário ausente.");
  const schedule = text(excerpt[0].replace(/<br\s*\/?\s*>/gi, " "));
  if (!/\b\d{2}\/\d{2}\b/.test(schedule))
    throw new Error("Estrutura alterada: datas do calendário ausentes.");
  const year = +excerpt[1];
  const hours = announcedHours(schedule);
  const where =
    /\bOnde:\s*([^:]{3,120}?)(?=\s+(?:Horário|Quando|Valor):|$)/i.exec(
      schedule,
    )?.[1];
  const drafts: Entry[] = [];
  const program = schedule
    .replace(/^Confira a programação\s+\d{4}\s*/i, "")
    .split(/\bServiço\b/i)[0];
  let header = "";
  let cursor = 0;
  for (const run of program.matchAll(/(?:\b\d{2}\/\d{2}\b\s*)+/g)) {
    header = program.slice(cursor, run.index).trim() || header;
    cursor = run.index! + run[0].length;
    const group = clean(header.split(/\s+[–—-]\s+/)[0]).slice(0, 80);
    if (!group || !hours || !source.venue) continue;
    for (const [, dd, mm] of run[0].matchAll(/(\d{2})\/(\d{2})/g)) {
      const day = year + "-" + mm + "-" + dd;
      let when;
      try {
        when = estimate(day, hours.start, hours.end);
      } catch {
        continue;
      }
      if (Date.parse(when.end) <= today) continue;
      const organization = organizationOf(group);
      drafts.push({
        slug: "feira-" + slugify(group) + "-" + day,
        title:
          "Feira de adoção " +
          (/^(grupo|turma|ong|associa)/i.test(group) ? "da " : "do ") +
          group,
        type: "Feira de adoção",
        description:
          "Feira gratuita de adoção" +
          (where ? " (" + clean(where).replace(/\.$/, "") + ")" : "") +
          ". A data consta no calendário anual divulgado pelo shopping.",
        start: when.start,
        end: when.end,
        ...(when.estimated ? { endEstimated: true } : {}),
        location: source.venue,
        organizer: group,
        ...(organization ? { organization } : {}),
        contact: source.contact || source.url,
        sourceUrl: source.url,
        verifiedAt: new Date(today).toISOString().slice(0, 10),
        automatic: true,
        collectedFrom: source.label,
      });
    }
  }
  return { schedule, drafts };
}

// Adotar.com.br city page: the cards above the first <h2> are the city's upcoming fairs.
function listingLinks(html: string, origin: string) {
  const main = mainSection(html);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(main);
  if (!h1 || !fold(text(h1[1])).includes("feiras de adocao em joinville"))
    throw new Error("Estrutura alterada: título da lista de feiras ausente.");
  const rest = main.slice(h1.index + h1[0].length);
  const past = rest.search(/<h2[^>]*>\s*Eventos Anteriores/i);
  if (past < 0)
    throw new Error("Estrutura alterada: seções da lista de feiras ausentes.");
  const upcoming = rest.slice(0, past);
  const firstSection = upcoming.search(/<h2[\s>]/i);
  const urls: string[] = [];
  for (const [, href, card] of upcoming.matchAll(
    /<a\s[^>]*?href\s*=\s*["'](\/feira-adocao\/[^"'?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const inCity = firstSection < 0 || upcoming.indexOf(href) < firstSection;
    if (!inCity && !fold(text(card)).includes("joinville")) continue;
    const url = new URL(href, origin).href;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

function tagWithClass(html: string, name: string) {
  return new RegExp(
    String.raw`<([a-z][a-z0-9]*)\b[^>]*\bclass\s*=\s*["'][^"']*\b${name}\b[^"']*["'][^>]*>`,
    "i",
  ).exec(html);
}
function classText(html: string, name: string) {
  const open = tagWithClass(html, name);
  if (!open) return "";
  const from = open.index + open[0].length;
  const close = html.indexOf("</" + open[1], from);
  return close < 0 ? "" : text(html.slice(from, close));
}
const attr = (tag: string, name: string) =>
  new RegExp(String.raw`\b${name}\s*=\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
const definition = (html: string, term: string) => {
  const m = new RegExp(
    String.raw`<dt[^>]*>\s*${term}[^<]*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>`,
    "i",
  ).exec(html);
  return m ? text(m[1]) : "";
};

// One fair page, described with microformats (h-event, p-name, dt-start, dt-end, p-location).
export function listingEvent(html: string, url: string, source: MonitorSource) {
  const main = mainSection(html);
  const card = main.slice(Math.max(0, main.search(/\bh-event\b/)));
  const title = classText(card, "p-name");
  const startTag = tagWithClass(card, "dt-start")?.[0];
  if (!title || !startTag || !/\bh-event\b/.test(main))
    throw new Error("Estrutura alterada: ficha da feira sem h-event.");
  const startAt = attr(startTag, "datetime") || "";
  const endTag = tagWithClass(card, "dt-end")?.[0];
  const endAt = endTag ? attr(endTag, "datetime") || "" : "";
  const city = definition(card, "Cidade");
  const organizer = definition(card, "Organiza");
  const place = classText(card, "p-location");
  const resume = classText(card, "p-summary");
  const credit =
    /class=["'][^"']*feira-fonte[^"']*["'][^>]*>[\s\S]{0,200}?href=["'](https:[^"']+)["']/i.exec(
      card,
    )?.[1];
  const fields = [
    title.slice(0, 240),
    "Início: " + startAt,
    endAt ? "Término: " + endAt : "Término não informado",
    "Local: " + place,
    "Cidade: " + city,
    "Organização: " + organizer,
  ];
  if (credit) fields.push("Publicação original: " + credit);
  const context = fields.join("\n");
  const local = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(startAt);
  const localEnd = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(endAt);
  if (!local || !place || fold(city) !== "joinville/sc")
    return { url, context, drafts: [] };
  let when;
  try {
    when =
      localEnd && localEnd[1] === local[1]
        ? estimate(local[1], local[2], localEnd[2])
        : estimate(local[1], local[2], undefined);
    if (localEnd && localEnd[1] !== local[1])
      when = {
        start: when.start,
        end: localUTC(localEnd[1] + "T" + localEnd[2]),
        estimated: false,
      };
  } catch {
    return { url, context, drafts: [] };
  }
  if (when.end <= when.start) return { url, context, drafts: [] };
  const organization = organizationOf(organizer) ?? organizationOf(title);
  const draft: Entry = {
    slug: slugify(title).slice(0, 70).replace(/-$/, "") + "-" + local[1],
    title: title.slice(0, 160),
    description: (resume || title).slice(0, 300),
    type: eventType(fold(title + " " + resume)),
    start: when.start,
    end: when.end,
    ...(when.estimated ? { endEstimated: true } : {}),
    location: inJoinville(place.slice(0, 240)),
    organizer: organizer.slice(0, 120) || "Organização não informada na fonte",
    ...(organization ? { organization } : {}),
    contact: credit && safeUrl(credit) ? credit : url,
    sourceUrl: url,
    verifiedAt: new Date().toISOString().slice(0, 10),
    automatic: true,
    collectedFrom: source.label,
  };
  return { url, context, drafts: [draft] };
}

export async function observe(
  source: MonitorSource,
  run: Collector | FetchPage = fetch,
): Promise<Observation[]> {
  const ctx = typeof run === "function" ? collector(run) : run;
  const known = monitorSources.find(
    (s) => s.id === source.id && s.url === source.url && s.kind === source.kind,
  );
  if (!known) throw new Error("Fonte fora do catálogo de coleta.");
  const html = await page(known.url, ctx);
  if (known.kind === "calendar") {
    const { schedule, drafts } = calendarEvents(html, known, ctx.now);
    return [{ url: known.url, context: schedule, drafts, complete: true }];
  }
  if (known.kind === "service") return [await describe(html, known.url, known)];
  const links =
    known.kind === "listing"
      ? listingLinks(html, new URL(known.url).origin)
      : fairLinks(html, ctx);
  const found: Observation[] = [];
  for (const url of links) {
    if (ctx.read.has(url) || ctx.settled(url)) continue;
    if (found.length >= articlesPerSource) break;
    ctx.read.add(url);
    const content = await page(url, ctx);
    found.push(
      known.kind === "listing"
        ? listingEvent(content, url, known)
        : await describe(content, url, known),
    );
  }
  return found;
}
