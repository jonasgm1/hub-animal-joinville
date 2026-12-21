import { parseHTML } from "linkedom/worker";
import robotsParser from "robots-parser";
import registry from "../data/sources.json" with { type: "json" };
import catalog from "../data/seed.json" with { type: "json" };
import { type Entry, localUTC, slugify } from "./model";

export interface MonitorSource {
  id: string;
  kind: "events" | "service" | "calendar" | "listing";
  url: string;
  title: string;
}
/** A date found in a source that still needs confirmation before it enters the agenda. */
export interface Lead {
  day: string;
  title: string;
  url: string;
  place?: string;
}
interface Observation {
  url: string;
  context: string;
  published?: string;
  draft?: Entry;
  leads?: Lead[];
}
type FetchPage = (url: string, init: RequestInit) => Promise<Response>;

const publisher = "https://www.joinville.sc.gov.br";
const calendarOrigin = "https://muellerjoinville.com.br";
// Listing pages and which detail links to follow. Both sites' robots.txt and terms were
// checked on 2026-12-15. They only yield leads ("a confirmar"): their pages do not name the
// organizer in a way the agenda can state, so nothing from them is published without review.
const listings: Record<string, { link: RegExp; topic?: RegExp; place?: string }> = {
  "https://www.gartenshopping.com.br": {
    link: /^\/detalhes-fique-por-dentro\/[a-z0-9-]+\/$/,
    topic: /ado[ct]|\b(pets?|cao|caes|caozinhos?|gat[oa]s?|animal|animais|patinhas?)\b/,
    place: "Garten Shopping",
  },
  "https://adotar.com.br": {
    link: /^\/feira-adocao\/[a-z0-9-]+\/?$/,
    // The page opens with fairs from all over Brazil; each card names its city.
    topic: /\bjoinville\b/,
  },
};
const agent = "AnimalJoinville";
const pageLimit = 700 * 1024;
export const monitorSources: MonitorSource[] = registry.map(
  ({ id, kind, url, title }) => {
    if (!(
      ((kind === "events" || kind === "service") &&
        new URL(url).origin === publisher) ||
      (kind === "calendar" && new URL(url).origin === calendarOrigin) ||
      (kind === "listing" && new URL(url).origin in listings)
    )) {
      throw new Error("Fonte fora do catálogo de coleta.");
    }
    return { id, kind, url, title };
  },
);

const clean = (value: string) =>
  value.replace(/\s+/gu, " ").normalize("NFC").trim();
const fold = (value: string) =>
  clean(value).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

async function download(
  url: string,
  fetcher: FetchPage,
  type: "text/html" | "text/plain",
  truncate = false,
) {
  const max = type === "text/plain" ? 64 * 1024 : pageLimit;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetcher(url, {
      redirect: "manual",
      credentials: "omit",
      signal: controller.signal,
      headers: { "user-agent": agent + "/1.0", accept: type },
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
      (!truncate && Number(response.headers.get("content-length")) > max) ||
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
        const room = max - bytes;
        bytes += value.byteLength;
        if (bytes > max) {
          await reader.cancel();
          if (truncate)
            return html + decoder.decode(value.subarray(0, room), { stream: true });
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
      .replace(/<[^>]*>/g, " ")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&"),
  );

// Regex instead of a DOM: the search page is ~400 KB and a DOM parse costs ~50 ms of Worker CPU.
function fairLinks(html: string) {
  const start = html.search(/<main[\s>]/i),
    end = html.lastIndexOf("</main>");
  if (start < 0 || end < start)
    throw new Error("Estrutura alterada: conteúdo principal ausente.");
  const main = html.slice(start, end);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(main)?.[1] || "";
  if (!fold(text(h1)).includes("noticias")) {
    throw new Error("Estrutura alterada: lista de notícias ausente.");
  }
  let listings = 0;
  const urls = new Set<string>();
  for (const [, href, label] of main.matchAll(
    /<a\s[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
  )) {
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
    if (
      /\b(feiras?|feirinhas?|mutirao|mutiroes|campanhas?|petfolia|vacinacao)\b/.test(title) &&
      /\b(adocao|cbea|animais|animal|caes|gatos|cachorros|filhotes|castracao|pets?)\b/.test(title)
    )
      urls.add(url.href);
  }
  if (
    !listings &&
    !/nenhum resultado|nenhuma noticia encontrada/.test(fold(text(main)))
  ) {
    throw new Error("Estrutura alterada: links das notícias ausentes.");
  }
  return [...urls].slice(0, 6);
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
const pad = (n: number | string) => String(n).padStart(2, "0");

// First day accepted by `ok`, from the publication day (Joinville time) up to `days` later.
function scanDays(published: string, days: number, ok: (d: Date) => boolean) {
  const p = new Date(Date.parse(published) - 3 * 3600000);
  const base = Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
  for (let i = 0; i <= days; i++) {
    const d = new Date(base + i * 86400000);
    if (ok(d)) return d.toISOString().slice(0, 10);
  }
}

// The announced day, read relative to the publication date in Joinville time (YYYY-MM-DD).
export function announcedDay(body: string, published: string) {
  const t = fold(body);
  const scan = (days: number, ok: (d: Date) => boolean) =>
    scanDays(published, days, ok);
  const w = new RegExp(
    String.raw`\b(?:neste|nesta|proximo|proxima)\s+(${weekdays.join("|")})(?:-feira)?(?:\s*\((\d{1,2})(?:/(\d{1,2}))?\))?`,
  ).exec(t);
  if (w) {
    const [, name, day, month] = w;
    return scan(day ? 62 : 13, (d) =>
      day
        ? d.getUTCDate() === +day && (!month || d.getUTCMonth() + 1 === +month)
        : d.getUTCDay() === weekdays.indexOf(name),
    );
  }
  // "sábado (22/8)" or "sábado (22)" without "neste"/"próximo"; the weekday must match.
  const loose = new RegExp(
    String.raw`\b(${weekdays.join("|")})(?:-feira)?,?\s*\((\d{1,2})(?:/(\d{1,2}))?\)`,
  ).exec(t);
  if (loose) {
    const [, name, day, month] = loose;
    return scan(
      62,
      (d) =>
        d.getUTCDate() === +day &&
        (!month || d.getUTCMonth() + 1 === +month) &&
        d.getUTCDay() === weekdays.indexOf(name),
    );
  }
  const numeric = /\b(\d{1,2})\/(\d{1,2})\b/.exec(t);
  const spelled = new RegExp(
    String.raw`\b(\d{1,2})o? de (${months.join("|")})\b`,
  ).exec(t);
  const [day, month] = numeric
    ? [+numeric[1], +numeric[2]]
    : spelled
      ? [+spelled[1], months.indexOf(spelled[2]) + 1]
      : [0, 0];
  if (!day || month < 1 || month > 12) return undefined;
  return scan(
    120,
    (d) => d.getUTCDate() === day && d.getUTCMonth() + 1 === month,
  );
}

/**
 * Day of a "sábado, dia 13 de julho" or "sábado, 19/12" whose weekday matches the calendar.
 * Garten re-stamped posts from 2024 and 2025 as "Publicado em 16/12/2026", so a bare "neste
 * sábado" or "13 de julho" there may belong to a past year.
 * shortcut: 2028 repeats the weekdays of 2022/2023, recheck Garten's old posts by then.
 */
function weekdayDate(body: string, published: string) {
  for (const [, name, day, number, month] of fold(body).matchAll(
    new RegExp(
      String.raw`\b(${weekdays.join("|")})(?:-feira)?,?\s*\(?(?:dia\s+)?(\d{1,2})o?(?:/(\d{1,2})\b| de (${months.join("|")})\b)`,
      "g",
    ),
  )) {
    const found = scanDays(
      published,
      120,
      (d) =>
        d.getUTCDate() === +day &&
        d.getUTCMonth() + 1 === (number ? +number : months.indexOf(month) + 1) &&
        d.getUTCDay() === weekdays.indexOf(name),
    );
    if (found) return found;
  }
}

const calledOff = /\b(?:cancelad|adiad|suspens|transferid)[oa]s?\b/;

// An automatic event, only when the day, the hours and an address-like place are all stated.
export function draftEvent(
  title: string,
  body: string,
  url: string,
  published: string,
): Entry | undefined {
  const day = announcedDay(body, published);
  const t = fold(body);
  // Cancelled, postponed or "se chover, será adiada": a person has to read it first.
  if (calledOff.test(fold(title) + " " + t)) return undefined;
  // "das 9h às 13h", "das 9 às 13h", "das 9h30min às 13 horas", "das 9:00 às 13:00".
  const unit = String.raw`(?:\s?h(?:oras?\b|(\d{2})(?:min)?)?|:(\d{2}))`;
  const found = new RegExp(
    String.raw`\b(?:das?|entre)\s+(\d{1,2})${unit}?\s*(?:as|a|ate|e)\s+(\d{1,2})${unit}`,
  ).exec(t);
  const hours = found && {
    index: found.index,
    from: [found[1], found[2] || found[3] || 0],
    to: [found[4], found[5] || found[6] || 0],
  };
  const address =
    /\b(?:no|na|nos|nas)\s+([^.;:]{3,160}?\((?:rua|r\.|avenida|av\.|rodovia|estrada|praça|praca|travessa|servidão)\s[^)]{2,120}\))/iu;
  const at = hours?.index ?? 0;
  // The address may also come right before the hours; then keep what follows the last "no/na".
  const place =
    address.exec(body.slice(at)) ??
    address
      .exec(body.slice(Math.max(0, at - 200), at))
      ?.map((s) => s.replace(/^.*\s(?:no|na|nos|nas)\s+(?=[^(]*\([^)]*\)$)/iu, ""));
  if (!day || !hours || !place) return undefined;
  let start, end;
  try {
    start = localUTC(day + "T" + pad(hours.from[0]) + ":" + pad(hours.from[1]));
    end = localUTC(day + "T" + pad(hours.to[0]) + ":" + pad(hours.to[1]));
  } catch {
    return undefined;
  }
  if (end <= start) return undefined;
  const kind = fold(title + " " + body.slice(0, 400));
  const cbea = /\bcbea\b|centro de bem-estar animal/.test(t);
  return {
    slug: slugify(title).slice(0, 70).replace(/-$/, "") + "-" + day,
    title: title.slice(0, 160),
    description: (
      body.match(/^.{40,300}?[.!](?=\s|$)/u)?.[0] || body.slice(0, 300)
    ).trim(),
    sourceUrl: url,
    verifiedAt: published.slice(0, 10),
    type:
      /\bfeira\b/.test(kind) && kind.includes("adocao")
        ? "Feira de adoção"
        : /\bmutirao\b/.test(kind)
          ? "Mutirão"
          : "Campanha",
    start,
    end,
    location: clean(place[1]).slice(0, 280) + ", Joinville/SC",
    organizer: cbea
      ? "Centro de Bem-Estar Animal (CBEA)"
      : "Prefeitura de Joinville",
    ...(cbea ? { organization: "cbea" } : {}),
    contact: url,
    automatic: true,
  };
}


const organizations = (catalog.organizations as { title: string }[]).map(
  (o) => o.title.replace(/\s*\(.*\)$/, ""),
);

/**
 * Dates in a published schedule, one lead per future date. The schedule lists each group
 * followed by its dates ("Patinhas Carentes 12/12 …"), so a date belongs to the group named
 * last before it.
 */
export function calendarLeads(
  schedule: string,
  url: string,
  today = new Date().toISOString().slice(0, 10),
): Lead[] {
  const year = /programa[cç][aã]o\s+(\d{4})/iu.exec(schedule)?.[1];
  if (!year) return [];
  const folded = fold(schedule);
  const mentions = organizations.flatMap((o) =>
    [...folded.matchAll(new RegExp(fold(o).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))].map(
      (m) => ({ at: m.index, who: o }),
    ),
  );
  const leads: Lead[] = [];
  for (const m of folded.matchAll(/\b(\d{2})\/(\d{2})\b/g)) {
    const day = year + "-" + m[2] + "-" + m[1];
    const check = new Date(day + "T12:00:00Z");
    if (!Number.isFinite(+check) || check.toISOString().slice(0, 10) !== day)
      continue;
    if (day < today) continue;
    const who = mentions
      .filter((x) => x.at < m.index)
      .sort((x, y) => y.at - x.at)[0]?.who;
    leads.push({
      day,
      title: who ? "Feira de adoção: " + who : "Feira de adoção",
      url,
      place: "Shopping Mueller",
    });
  }
  return leads;
}

function mainText(html: string) {
  const area =
    /<main[\s>][\s\S]*?<\/main>/i.exec(html)?.[0] ??
    /<article[\s>][\s\S]*?<\/article>/i.exec(html)?.[0];
  if (!area) throw new Error("Estrutura alterada: conteúdo principal ausente.");
  return text(
    area
      .replace(/<(script|style|noscript|nav|iframe)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?\s*>/gi, " "),
  );
}

// Detail links of a listing page, filtered by the per-site pattern and topic.
function listingLinks(html: string, origin: string) {
  const rule = listings[origin];
  const urls = new Set<string>();
  for (const [, href, label] of html.matchAll(
    /<a\s[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const url = URL.parse(href.replace(/&amp;/g, "&"), origin);
    if (
      !url ||
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !rule.link.test(url.pathname)
    )
      continue;
    if (rule.topic && !rule.topic.test(fold(url.pathname + " " + text(label))))
      continue;
    urls.add(url.href);
  }
  return [...urls].slice(0, 6);
}

/** One announcement page of a listing: a lead when it names a future day in Joinville. */
export function listingPage(
  html: string,
  url: string,
  now = new Date().toISOString(),
): Observation | undefined {
  const origin = new URL(url).origin;
  const rule = listings[origin];
  const title = clean(text(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] || ""));
  const raw = mainText(html);
  const shown = /Publicado em\s*(\d{2})\/(\d{2})\/(\d{4})/i.exec(raw);
  const published = shown
    ? new Date(shown[3] + "-" + shown[2] + "-" + shown[1] + "T12:00:00Z").toISOString()
    : now;
  const body = shown ? raw.replace(shown[0], " ") : raw;
  const topic = fold(title + " " + body);
  if (!title || !/\bjoinville\b/.test(topic) || !/\badocao\b/.test(topic))
    return undefined;
  const street = /"streetAddress":\s*"([^",]{3,80})/.exec(html)?.[1];
  const start = /"startDate":\s*"(\d{4}-\d{2}-\d{2})/.exec(html)?.[1];
  const full = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(body);
  const day =
    start ??
    (full
      ? full[3] + "-" + pad(full[2]) + "-" + pad(full[1])
      : weekdayDate(body, published));
  if (!day || day < now.slice(0, 10)) return undefined;
  return {
    url,
    context: [title.slice(0, 240), "Data encontrada: " + day].join("\n"),
    published,
    leads: [{ day, title: title.slice(0, 160), url, place: rule.place ?? street }],
  };
}

async function describe(
  html: string,
  url: string,
  kind: MonitorSource["kind"],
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
    (kind === "service" &&
      (!headings.includes("quem pode") || !headings.includes("quanto custa")))
  ) {
    throw new Error("Estrutura alterada: faltam seções essenciais.");
  }
  const links = Array.from(article.querySelectorAll("a[href]"), (a) =>
    a.getAttribute("href"),
  ).join("\n");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode([title, body, links].join("\n")),
  );
  const checksum = Array.from(new Uint8Array(digest), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
  const fields = [title.slice(0, 240)];
  if (kind === "service") {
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
  fields.push("Impressão digital da fonte: " + checksum);
  if (kind === "service") return { url, context: fields.join("\n") };
  const stamp =
    /<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i.exec(
      html,
    )?.[1];
  const published =
    stamp && Number.isFinite(Date.parse(stamp))
      ? new Date(stamp).toISOString()
      : undefined;
  if (published) fields.splice(1, 0, "Publicada em: " + published.slice(0, 10));
  const draft = published ? draftEvent(title, body, url, published) : undefined;
  // A date without hours or address still helps: it goes to the agenda as "a confirmar".
  const day =
    published && !draft && !calledOff.test(fold(title))
      ? announcedDay(body, published)
      : undefined;
  return {
    url,
    context: fields.join("\n"),
    published,
    draft,
    leads: day ? [{ day, title: title.slice(0, 160), url }] : undefined,
  };
}

export async function observe(
  source: MonitorSource,
  fetcher: FetchPage = fetch,
): Promise<Observation[]> {
  const known = monitorSources.find(
    (s) => s.id === source.id && s.url === source.url && s.kind === source.kind,
  );
  if (!known) throw new Error("Fonte fora do catálogo de coleta.");
  const robotsUrl = new URL("/robots.txt", known.url).href;
  const rules = await download(robotsUrl, fetcher, "text/plain");
  if (!/^\s*user-agent\s*:/im.test(rules))
    throw new Error("Diretrizes robots.txt inválidas.");
  const policy = robotsParser(robotsUrl, rules);
  const delay = policy.getCrawlDelay(agent) ?? 0;
  if (delay > 10)
    throw new Error("Intervalo de coleta da origem exige revisão.");
  const page = async (url: string, truncate = false) => {
    if (policy.isAllowed(url, agent) !== true)
      throw new Error("Consulta bloqueada por robots.txt.");
    if (delay > 0)
      await new Promise((resolve) => setTimeout(resolve, delay * 1000));
    return download(url, fetcher, "text/html", truncate);
  };
  // Garten lists every post since 2022, newest first (1 MB): the start is enough.
  const html = await page(known.url, known.kind === "listing");
  if (known.kind === "calendar") {
    const excerpt =
      /Confira a programação\s+\d{4}([\s\S]{0,9000}?)(?:Valor:|<\/article>)/i.exec(
        html,
      );
    if (!excerpt)
      throw new Error("Estrutura alterada: programação do calendário ausente.");
    const schedule = text(excerpt[0].replace(/<br\s*\/?\s*>/gi, " "));
    if (!/\b\d{2}\/\d{2}\b/.test(schedule))
      throw new Error("Estrutura alterada: datas do calendário ausentes.");
    return [
      { url: known.url, context: schedule, leads: calendarLeads(schedule, known.url) },
    ];
  }
  if (known.kind === "listing") {
    const origin = new URL(known.url).origin;
    const found: Observation[] = [];
    for (const url of listingLinks(html, origin)) {
      const seen = listingPage(await page(url), url);
      if (seen) found.push(seen);
    }
    return found;
  }
  if (known.kind === "service")
    return [await describe(html, known.url, known.kind)];
  const found = [];
  for (const url of fairLinks(html))
    found.push(await describe(await page(url), url, known.kind));
  return found;
}
