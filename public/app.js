// Melhoria progressiva: o site funciona sem este arquivo.
// Troca o painel da triagem no início sem recarregar a página.
(() => {
  // No celular o menu rola na horizontal: traz a página atual para a parte visível.
  const nav = document.querySelector(".nav");
  const current = nav?.querySelector('[aria-current="page"]');
  if (current)
    nav.scrollLeft =
      current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
  const chips = document.querySelectorAll("a.chip[data-ajuda]");
  const notice = document.getElementById("triagem-aviso");
  if (!chips.length) return;
  for (const chip of chips)
    chip.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
      const key = chip.dataset.ajuda;
      const panel = document.querySelector(`[data-painel="${key}"]`);
      if (!panel) return;
      event.preventDefault();
      for (const other of chips)
        other.setAttribute("aria-current", String(other === chip));
      for (const p of document.querySelectorAll("[data-painel]"))
        p.hidden = p !== panel;
      if (notice) notice.textContent = "Mostrando: " + chip.textContent;
      history.replaceState(null, "", chip.getAttribute("href"));
    });
})();
