import { collector, monitorSources, observe } from "./collect";
import { insert, source } from "./db";
import { type Entry, fingerprint, now, sameOccurrence } from "./model";
export async function digest(text: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
const automatic = "coleta-automatica";

// Runs at 07h and 19h in Joinville (wrangler.cron.jsonc): archives ended events, reads every
// source once, publishes announced events that are not on the agenda yet, updates the ones
// whose source changed and archives automatic events a complete calendar no longer lists.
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
    // Pages that will never announce anything new: old news and fairs that already happened.
    const settled = new Set(
      (
        await db
          .prepare(
            "SELECT DISTINCT url FROM source_observations WHERE status IN('stale','past')",
          )
          .all<{ url: string }>()
      ).results.map((r) => r.url),
    );
    const run = collector(fetcher, { settled: (url) => settled.has(url) });
    // Upcoming agenda, kept current while this run adds events, to avoid duplicates across sources.
    const agenda = (
      await db
        .prepare(
          "SELECT slug,data,actor FROM events WHERE status='published' AND ends_at>?",
        )
        .bind(at)
        .all<{ slug: string; data: string; actor: string }>()
    ).results.map((r) => ({
      slug: r.slug,
      actor: r.actor,
      entry: JSON.parse(r.data) as Entry,
    }));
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
        const candidates = await observe(s, run);
        const stmts: D1PreparedStatement[] = [];
        let published = 0,
          updated = 0,
          archived = 0,
          noticed = 0;
        const listed = new Set<string>();
        let complete = false;
        for (const c of candidates) {
          complete ||= Boolean(c.complete);
          const upcoming = (c.drafts ?? []).filter((d) => d.end! > now());
          for (const d of upcoming) listed.add(d.slug);
          const hash = await digest(c.context);
          const prior = await db
            .prepare(
              "SELECT digest FROM source_observations WHERE source_id=? AND url=? ORDER BY observed_at DESC,id DESC LIMIT 1",
            )
            .bind(s.url, c.url)
            .first<{ digest: string }>();
          if (prior?.digest === hash) continue;
          let outcome: "published" | "duplicate" | undefined;
          for (const raw of upcoming) {
            const draft = { ...raw, verifiedAt: now().slice(0, 10) };
            const own = agenda.find((a) => a.slug === draft.slug);
            if (own) {
              // Same announcement read again with new details: refresh only what the collector wrote.
              if (
                own.actor === automatic &&
                JSON.stringify({ ...own.entry, verifiedAt: "" }) !==
                  JSON.stringify({ ...draft, verifiedAt: "" })
              ) {
                stmts.push(
                  source(db, draft.sourceUrl),
                  db
                    .prepare(
                      "UPDATE OR IGNORE events SET data=?,source_id=?,organization_id=?,identity=?,ends_at=?,revision=revision+1,updated_at=? WHERE slug=? AND actor=?",
                    )
                    .bind(
                      JSON.stringify(draft),
                      draft.sourceUrl,
                      draft.organization || null,
                      fingerprint(draft),
                      draft.end!,
                      now(),
                      draft.slug,
                      automatic,
                    ),
                );
                own.entry = draft;
                updated++;
              }
              outcome ??= own.actor === automatic ? "published" : "duplicate";
              continue;
            }
            if (agenda.some((a) => sameOccurrence(a.entry, draft))) {
              outcome ??= "duplicate";
              continue;
            }
            // Published without review, flagged as automatic; the page links the original.
            stmts.push(
              source(db, draft.sourceUrl),
              insert(db, "events", draft, automatic),
            );
            agenda.push({ slug: draft.slug, actor: automatic, entry: draft });
            published++;
            outcome = "published";
          }
          const old =
            c.published && Date.parse(c.published) < Date.now() - 21 * 86400000;
          const past =
            !upcoming.length &&
            (c.drafts ?? []).length > 0 &&
            s.kind !== "calendar";
          noticed++;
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
                  : (outcome ??
                      (old && !upcoming.length
                        ? "stale"
                        : past
                          ? "past"
                          : "pending")),
              ),
          );
        }
        // A complete calendar is authoritative: an automatic edition it dropped was cancelled.
        if (complete) {
          for (const a of agenda) {
            if (
              a.actor !== automatic ||
              a.entry.sourceUrl !== s.url ||
              listed.has(a.slug)
            )
              continue;
            stmts.push(
              db
                .prepare(
                  "UPDATE events SET status='archived',actor='coleta-removido',revision=revision+1,updated_at=? WHERE slug=? AND actor=? AND status='published'",
                )
                .bind(now(), a.slug, automatic),
            );
            a.actor = "coleta-removido";
            archived++;
          }
        }
        const notes = [
          noticed ? noticed + " observações novas" : "sem mudanças",
          published && published + " evento(s) publicados",
          updated && updated + " atualizados",
          archived && archived + " cancelados",
        ].filter(Boolean);
        stmts.push(
          db
            .prepare(
              "UPDATE scrape_runs SET status='ok',finished_at=?,summary=? WHERE id=?",
            )
            .bind(now(), notes.join(", "), id),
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
