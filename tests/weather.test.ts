import { expect, it, vi } from "vitest";
import { handle } from "../src/app";
import { insert, seed, source } from "../src/db";
import { eventWeather, refreshEventWeather } from "../src/weather";
import { memoryDb } from "./sqlite";

function fixture() {
  const { db } = memoryDb();
  const now = Math.floor(Date.now() / 1000 / 3600) * 3600;
  const hour = now + 24 * 3600;
  const event = {
    ...seed.events[0],
    organization: undefined,
    slug: "feira-teste-externa",
    start: new Date((hour + 1800) * 1000).toISOString(),
    end: new Date((hour + 7200) * 1000).toISOString(),
    outdoor: true,
  };
  const valid = {
    hourly_units: { temperature_2m: "°C", precipitation_probability: "%" },
    hourly: {
      time: [hour, hour + 3600],
      temperature_2m: [24.5, 25],
      precipitation_probability: [10, 70],
    },
  };
  return { db, now, hour, event, valid };
}

it("reaproveita cache por local e lê temperatura e precipitação na hora correta", async () => {
  const { db, now, hour, event, valid } = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(valid));
  await db.batch([
    source(db, event.sourceUrl),
    insert(db, "events", event, "teste"),
  ]);
  await refreshEventWeather(db, fetcher, now);
  await refreshEventWeather(db, fetcher, now + 3600);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const url = fetcher.mock.calls[0][0] as URL;
  expect(url.origin).toBe("https://api.open-meteo.com");
  expect(url.searchParams.get("timezone")).toBe("America/Sao_Paulo");
  expect(await eventWeather(db, event, now)).toMatchObject({
    temperature: 24.5,
    precipitation: 70,
    startHour: hour,
    fetchedAt: now,
  });
  const html = await (
    await handle(new Request("https://local.example/agenda/" + event.slug), {
      DB: db,
    })
  ).text();
  expect(html).toContain("70%");
  expect(html).toContain("Fonte: Open-Meteo");
  expect(html).toContain("Confirme a realização com o organizador");
});

it("preserva o último dado válido após falha e oculta previsões vencidas", async () => {
  const { db, now, event, valid } = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(valid))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ ...valid, hourly: { ...valid.hourly, time: [] } }),
    );
  await db.batch([
    source(db, event.sourceUrl),
    insert(db, "events", event, "teste"),
  ]);
  await refreshEventWeather(db, fetcher, now);
  await refreshEventWeather(db, fetcher, now + 7 * 3600);
  await refreshEventWeather(db, fetcher, now + 8 * 3600);
  expect(await eventWeather(db, event, now + 9 * 3600)).toMatchObject({
    precipitation: 70,
  });
  expect(await eventWeather(db, event, now + 18 * 3600)).toBeNull();
});

it("não consulta eventos internos, automáticos, distantes ou sem local revisado", async () => {
  const { db, now, event } = fixture();
  const future = new Date((now + 9 * 86400) * 1000).toISOString();
  const items = [
    { ...event, slug: "interno", title: "Interno", outdoor: false },
    { ...event, slug: "automatico", title: "Automático", automatic: true },
    {
      ...event,
      slug: "sem-revisao",
      title: "Sem revisão",
      location: "Local sem ponto verificado",
    },
    {
      ...event,
      slug: "distante",
      title: "Distante",
      start: future,
      end: future,
    },
  ];
  await db.batch([
    source(db, event.sourceUrl),
    ...items.map((e) => insert(db, "events", e, "teste")),
  ]);
  const fetcher = vi.fn<typeof fetch>();
  await refreshEventWeather(db, fetcher, now);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await eventWeather(db, items[0], now)).toBeUndefined();
  expect(await eventWeather(db, items[3], now)).toBeNull();
});
