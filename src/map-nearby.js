const panel = document.querySelector("#proximidade");
const trigger = document.querySelector("#ordenar-locais");
const list = document.querySelector("#locais-revisados");
const status = document.querySelector("#status-proximidade");
const km = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const radians = (degrees) => (degrees * Math.PI) / 180;

if (panel && trigger && list && status && navigator.geolocation) {
  panel.hidden = false;
  trigger.addEventListener("click", () => {
    trigger.disabled = true;
    status.textContent = "Buscando sua localização…";
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const origin = radians(coords.latitude);
        const sorted = Array.from(list.children, (item) => {
          const latitude = radians(Number(item.dataset.lat));
          const longitude = radians(
            Number(item.dataset.lon) - coords.longitude,
          );
          const halfChord =
            Math.sin((latitude - origin) / 2) ** 2 +
            Math.cos(origin) *
              Math.cos(latitude) *
              Math.sin(longitude / 2) ** 2;
          const distance = 12742 * Math.asin(Math.sqrt(Math.min(1, halfChord)));
          const label = item.querySelector(".distancia");
          label.textContent = km.format(distance) + " km em linha reta";
          label.hidden = false;
          return { item, distance };
        }).sort((a, b) => a.distance - b.distance);
        list.append(...sorted.map(({ item }) => item));
        status.textContent = "Locais ordenados por distância em linha reta.";
        trigger.disabled = false;
      },
      () => {
        status.textContent =
          "Localização indisponível. Use os filtros para procurar um local.";
        trigger.disabled = false;
      },
      { timeout: 8000, maximumAge: 0 },
    );
  });
}
