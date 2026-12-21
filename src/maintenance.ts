import { monitorSources, observe } from "./collect";
import { insert, source } from "./db";
import { fingerprint, now } from "./model";
export async function digest(text: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
export async function maintenance(
  db: D1Database,
  fetcher: typeof fetch = fetch,
) {
  const at = now(),
    owner = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        "UPDATE events SET status='archived',actor='agenda',revision=revision+1,updated_at=? WHERE status='published' AND ends_at<=?",
      )
      .bind(at, at),
    db
      .prepare("DELETE FROM scrape_runs WHERE started_at<?")
      .bind(new Date(Date.now() - 90 * 86400000).toISOString()),
  ]);
  const lock = await db
    .prepare(
      "INSERT INTO settings(key,value) VALUES('monitor-lock',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE substr(settings.value,1,24)<?",
    )
    .bind(new Date(Date.now() + 5 * 60000).toISOString() + owner, at)
    .run();
  if (!lock.meta.changes) return;
  try {
    for (const s of monitorSources) {
      const id = crypto.randomUUID();
      await db.batch([
        source(db, s.url, s.kind),
        db
          .prepare(
            "INSERT INTO scrape_runs(id,source_id,started_at,status) VALUES(?,?,?,'running')",
          )
          .bind(id, s.url, now()),
      ]);
      try {
        const candidates = await observe(s, fetcher);
        const stmts = [];
        let fresh = 0;
        // Leads are a snapshot: whatever the source lists today replaces what it listed before.
        const leads = candidates.flatMap((c) => c.leads ?? []);
        if (s.kind !== "service") {
          stmts.push(db.prepare("DELETE FROM leads WHERE source_id=?").bind(s.url));
          for (const l of leads)
            stmts.push(
              db
                .prepare(
                  "INSERT INTO leads(id,source_id,url,day,title,place,observed_at) VALUES(?,?,?,?,?,?,?)",
                )
                .bind(crypto.randomUUID(), s.url, l.url, l.day, l.title, l.place ?? null, now()),
            );
        }
        for (const c of candidates) {
          const hash = await digest(c.context);
          const prior = await db
            .prepare(
              "SELECT digest FROM source_observations WHERE source_id=? AND url=? ORDER BY observed_at DESC,id DESC LIMIT 1",
            )
            .bind(s.url, c.url)
            .first<{ digest: string }>();
          if (prior?.digest === hash) continue;
          const draft = c.draft && c.draft.end! > now() ? c.draft : undefined;
          // The news changed: drop what it had published before under another day or title.
          if (prior && s.kind === "events")
            stmts.push(
              db
                .prepare(
                  "UPDATE events SET status='archived',actor='coleta-substituida',revision=revision+1,updated_at=? WHERE source_id=? AND actor='coleta-automatica' AND status='published' AND slug<>?",
                )
                .bind(now(), c.url, draft?.slug ?? ""),
            );
          if (prior && draft) {
            const e = { ...draft, verifiedAt: now().slice(0, 10) };
            stmts.push(
              db
                .prepare(
                  "UPDATE OR IGNORE events SET data=?,identity=?,ends_at=?,revision=revision+1,updated_at=? WHERE slug=? AND actor='coleta-automatica' AND status='published'",
                )
                .bind(JSON.stringify(e), fingerprint(e), e.end!, now(), e.slug),
            );
          }
          // Published without review, flagged as automatic; the page links the original news.
          if (draft)
            stmts.push(
              source(db, draft.sourceUrl),
              insert(
                db,
                "events",
                { ...draft, verifiedAt: now().slice(0, 10) },
                "coleta-automatica",
              ),
            );
          const stale =
            c.published && Date.parse(c.published) < Date.now() - 21 * 86400000;
          fresh++;
          stmts.push(
            db
              .prepare(
                "INSERT INTO source_observations(id,source_id,url,digest,context,observed_at,status) VALUES(?,?,?,?,?,?,?)",
              )
              .bind(
                crypto.randomUUID(),
                s.url,
                c.url,
                hash,
                c.context,
                now(),
                s.kind === "service"
                  ? prior
                    ? "pending"
                    : "baseline"
                  : draft
                    ? "published"
                    : stale
                      ? "stale"
                      : "pending",
              ),
          );
        }
        stmts.push(
          db
            .prepare(
              "UPDATE scrape_runs SET status='ok',finished_at=?,summary=? WHERE id=?",
            )
            .bind(
              now(),
              fresh +
                " observações novas" +
                (leads.length ? ", " + leads.length + " datas a confirmar" : ""),
              id,
            ),
        );
        await db.batch(stmts);
      } catch (e) {
        const message =
          e instanceof Error ? e.message.slice(0, 180) : "Falha de leitura";
        await db
          .prepare(
            "UPDATE scrape_runs SET status='failed',finished_at=?,summary=? WHERE id=?",
          )
          .bind(now(), message, id)
          .run();
      }
    }
  } finally {
    await db
      .prepare(
        "DELETE FROM settings WHERE key='monitor-lock' AND substr(value,25)=?",
      )
      .bind(owner)
      .run();
  }
}
