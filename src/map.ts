import reviewedPlaces from "../data/public-places.json";
import { listed } from "./db";
import { esc, heading, link, type View } from "./html";
import { dateLabel, matchService, norm, paths } from "./model";

const checkedPlaces = reviewedPlaces.filter(
  (place) =>
    place.reviewStatus === "reviewed" &&
    Number.isFinite(place.lat) &&
    Math.abs(place.lat) <= 90 &&
    Number.isFinite(place.lon) &&
    Math.abs(place.lon) <= 180,
);

export async function mapView(
  db: D1Database,
  query: URLSearchParams,
): Promise<View> {
  const [services, events] = await Promise.all([
    listed(db, "services"),
    listed(db, "events"),
  ]);
  const type = query.get("tipo") || "";
  const search = query.get("q") || "";
  const results = checkedPlaces.flatMap((place) => {
    const matchingServices =
      type === "eventos"
        ? []
        : services.filter(
            (item) =>
              place.addresses.includes(item.address || "") &&
              (norm(place.name).includes(norm(search)) ||
                matchService(item, query)),
          );
    const matchingEvents =
      type === "servicos"
        ? []
        : events.filter(
            (item) =>
              place.addresses.includes(item.location || "") &&
              norm([place.name, item.title, item.location].join(" ")).includes(
                norm(search),
              ),
          );
    return matchingServices.length || matchingEvents.length
      ? [{ place, matchingServices, matchingEvents }]
      : [];
  });
  const selected = results.find(
    ({ place }) => place.id === query.get("local"),
  )?.place;
  const choose = (id: string) =>
    "/mapa?" +
    new URLSearchParams({ q: search, tipo: type, local: id }).toString() +
    "#visualizacao";
  const title = "Mapa de serviços e feiras";
  let map = "";
  if (selected) {
    const { lat, lon } = selected;
    const embed = new URL("https://www.openstreetmap.org/export/embed.html");
    embed.search = new URLSearchParams({
      bbox: [lon - 0.006, lat - 0.004, lon + 0.006, lat + 0.004].join(","),
      layer: "mapnik",
      marker: [lat, lon].join(","),
    }).toString();
    map = `<section id="visualizacao" aria-labelledby="local-mapa"><h2 id="local-mapa">${esc(selected.name)}</h2>
    <iframe src="${esc(embed.href)}" title="Mapa de ${esc(selected.name)}" width="600" height="360" class="map-frame" allow="geolocation 'none'"></iframe>
    <p>© ${link("https://www.openstreetmap.org/copyright", "Colaboradores do OpenStreetMap")} · ${link("https://www.openstreetmap.org/fixthemap", "Relatar problema no mapa")}</p></section>`;
  }
  return {
    title,
    body: `${heading(title, "Consulte endereços revisados. Confirme horários e local com o responsável.")}
      <form action="/mapa" class="filters">
        <label>Nome do local ou serviço <input name="q" type="search" maxlength="100" value="${esc(search)}"></label>
        <label>Tipo <select name="tipo"><option value="">Todos</option>
          <option value="servicos"${type === "servicos" ? " selected" : ""}>Serviços</option>
          <option value="eventos"${type === "eventos" ? " selected" : ""}>Eventos</option>
        </select></label><button>Filtrar locais</button>
      </form>
      ${map}
      <section aria-labelledby="locais-lista"><h2 id="locais-lista">Locais revisados</h2>
      ${
        results.length
          ? `<div id="proximidade" hidden><p>A localização só será usada neste navegador para ordenar a lista.</p>
        <button type="button" id="ordenar-locais">Usar minha localização</button><p id="status-proximidade" role="status"></p></div>
        <ul class="list" id="locais-revisados">${results
          .map(
            ({ place, matchingServices, matchingEvents }) => `
          <li class="tag-entry" data-lat="${place.lat}" data-lon="${place.lon}"><h3>${esc(place.name)}</h3>
          <p>${esc(place.addresses[0])}</p><p class="distancia" hidden></p>
          <ul>${[
            ...matchingServices.map((e) =>
              link("/" + paths.services + "/" + e.slug, e.title),
            ),
            ...matchingEvents.map((e) =>
              link("/" + paths.events + "/" + e.slug, e.title),
            ),
          ]
            .map((item) => "<li>" + item + "</li>")
            .join("")}</ul>
          <p>${link(choose(place.id), "Ver mapa de " + place.name)} ·
          ${link("https://www.openstreetmap.org/?mlat=" + place.lat + "&mlon=" + place.lon + "#map=17/" + place.lat + "/" + place.lon, "Abrir no OpenStreetMap")} · ${link("https://www.waze.com/ul?ll=" + place.lat + "," + place.lon + "&navigate=yes", "Traçar rota no Waze")}</p>
          <p>${link(place.addressSource, "Fonte do endereço")} · ${link(place.coordinateSource, "Fonte da localização")} · Revisão em ${esc(dateLabel(place.reviewedAt))}</p></li>`,
          )
          .join("")}</ul>
        <script src="/map-nearby.js" defer></script>`
          : "<p>Nenhum local revisado corresponde à busca.</p>"
      }
      </section>`,
  };
}
