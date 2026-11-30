import { type Entry, safeUrl } from "./model";

const encoder = new TextEncoder();
const text = (value: string) =>
  value
    .replaceAll("\\", "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replaceAll(",", "\\,")
    .replaceAll(";", "\\;");
const utc = (value: string) =>
  new Date(value).toISOString().replace(/[-:]|\.\d{3}/g, "");

function fold(line: string) {
  let result = "";
  let octets = 0;
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (octets + size > 75) {
      result += "\r\n ";
      octets = 1;
    }
    result += character;
    octets += size;
  }
  return result;
}

export function eventCalendar(
  event: Entry,
  permalink: URL,
  updatedAt: string,
  revision: number,
) {
  const source = safeUrl(event.sourceUrl) ? new URL(event.sourceUrl).href : "";
  const description = [
    event.description,
    source && "Fonte: " + source,
    "Confira alterações na agenda: " + permalink.href,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Hub Animal Joinville//Agenda//PT-BR",
    "BEGIN:VEVENT",
    "UID:" + event.slug + "@hubanimaljoinville.pages.dev",
    "DTSTAMP:" + utc(updatedAt),
    "SEQUENCE:" + revision,
    "DTSTART:" + utc(event.start!),
    ...(event.end ? ["DTEND:" + utc(event.end)] : []),
    "SUMMARY:" + text(event.title),
    "DESCRIPTION:" + text(description),
    ...(event.location ? ["LOCATION:" + text(event.location)] : []),
    "URL:" + permalink.href,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}

export function calendarAvailable(event: Entry, now = Date.now()) {
  const start = Date.parse(event.start || "");
  const end = event.end === undefined ? start : Date.parse(event.end);
  return (
    Number.isFinite(start) &&
    (event.end === undefined || end > start) &&
    end > now
  );
}
