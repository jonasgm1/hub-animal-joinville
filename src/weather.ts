import publicPlaces from "../data/public-places.json";
import { listed } from "./db";
import type { Entry } from "./model";

const hour = 3600;
const day = 24 * hour;
const source = "https://open-meteo.com/";
type ForecastRow = {
  hour: number;
  temperature: number | null;
  precipitation: number | null;
};
type Forecast = { fetchedAt: number; hours: ForecastRow[] };

function publicOutdoorPlace(event: Entry) {
  if (event.outdoor !== true || event.automatic) return;
  return publicPlaces.find(
    (place) =>
      place.reviewStatus === "reviewed" &&
      place.addresses.includes(event.location || ""),
  );
}

function parseForecast(body: unknown, fetchedAt: number): Forecast | null {
  if (!body || typeof body !== "object") return null;
  const result = body as {
    hourly?: Record<string, unknown>;
    hourly_units?: Record<string, unknown>;
  };
  if (
    result.hourly_units?.temperature_2m !== "°C" ||
    result.hourly_units?.precipitation_probability !== "%"
  )
    return null;
  const hours = result.hourly?.time;
  const temperatures = result.hourly?.temperature_2m;
  const probabilities = result.hourly?.precipitation_probability;
  if (
    !Array.isArray(hours) ||
    !hours.length ||
    hours.length > 168 ||
    !Array.isArray(temperatures) ||
    temperatures.length !== hours.length ||
    !Array.isArray(probabilities) ||
    probabilities.length !== hours.length ||
    !hours.every(
      (value, index) =>
        Number.isSafeInteger(value) &&
        (index === 0 || value === hours[index - 1] + hour),
    )
  )
    return null;
  const number = (value: unknown, min: number, max: number) =>
    typeof value === "number" && value >= min && value <= max ? value : null;
  const entries = hours.map((value, index) => ({
    hour: value,
    temperature: number(temperatures[index], -100, 70),
    precipitation: number(probabilities[index], 0, 100),
  }));
  return entries.some(
    (row) => row.temperature !== null || row.precipitation !== null,
  )
    ? { fetchedAt, hours: entries }
    : null;
}

function key(place: (typeof publicPlaces)[number]) {
  return "weather-v1:" + place.id + ":" + place.lat + ":" + place.lon;
}

export async function refreshEventWeather(
  db: D1Database,
  request = fetch,
  now = Math.floor(Date.now() / 1000),
) {
  const events = await listed(db, "events");
  const places = new Map<string, (typeof publicPlaces)[number]>();
  for (const event of events) {
    const start = Date.parse(event.start || "") / 1000;
    if (!(start >= now && start < now + 7 * day)) continue;
    const place = publicOutdoorPlace(event);
    if (place) places.set(key(place), place);
    if (places.size === 4) break;
  }
  for (const [cacheKey, place] of places) {
    try {
      const existing = await db
        .prepare("SELECT value FROM settings WHERE key=?")
        .bind(cacheKey)
        .first<{ value: string }>();
      if (existing && now - JSON.parse(existing.value)?.fetchedAt < 6 * hour)
        continue;
      const url = new URL("https://api.open-meteo.com/v1/forecast");
      url.search = new URLSearchParams({
        latitude: String(place.lat),
        longitude: String(place.lon),
        hourly: "temperature_2m,precipitation_probability",
        timezone: "America/Sao_Paulo",
        timeformat: "unixtime",
        forecast_days: "7",
      }).toString();
      const response = await request(url, {
        signal: AbortSignal.timeout(3500),
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const forecast = parseForecast(await response.json(), now);
      if (!forecast) continue;
      await db
        .prepare(
          "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value " +
            "WHERE json_extract(settings.value,'$.fetchedAt') <= json_extract(excluded.value,'$.fetchedAt')",
        )
        .bind(cacheKey, JSON.stringify(forecast))
        .run();
    } catch {
      console.warn(
        "Previsão horária indisponível para local revisado",
        place.id,
      );
    }
  }
}

export async function eventWeather(
  db: D1Database,
  event: Entry,
  now = Math.floor(Date.now() / 1000),
) {
  const place = publicOutdoorPlace(event);
  const start = Date.parse(event.start || "") / 1000;
  if (!place || !Number.isFinite(start) || start < now) return undefined;
  if (start >= now + 7 * day) return null;
  try {
    const record = await db
      .prepare("SELECT value FROM settings WHERE key=?")
      .bind(key(place))
      .first<{ value: string }>();
    if (!record) return null;
    const forecast = JSON.parse(record.value) as Forecast;
    if (!(
      now - forecast.fetchedAt >= 0 && now - forecast.fetchedAt < 18 * hour
    ))
      return null;
    const startHour = Math.floor(start / hour) * hour;
    const temperature =
      forecast.hours.find((row) => row.hour === startHour)?.temperature ?? null;
    // A probabilidade mede a hora anterior ao instante do modelo.
    const precipitation =
      forecast.hours.find((row) => row.hour === startHour + hour)
        ?.precipitation ?? null;
    if (temperature === null && precipitation === null) return null;
    return {
      source,
      temperature,
      precipitation,
      startHour,
      fetchedAt: forecast.fetchedAt,
    };
  } catch {
    return null;
  }
}
