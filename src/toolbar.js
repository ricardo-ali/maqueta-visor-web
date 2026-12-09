const toolbarIcons = {
    pipette: '<path d="m2 22 1-1h3l9-9M3 21v-3l9-9m3-3 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/>',
    folder: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
    closeFolder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z M10 10l5 5m0-5-5 5"/>',
    panelOpen: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16m-7-11 3 3-3 3"/>',
    panelClose: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16m-4-11-3 3 3 3"/>',
    search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
    binoculars: '<path d="M14 19a4 4 0 0 0 8 0v-4c0-1.4-2-3-2-4.7V8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1z M19 7V4a1 1 0 0 0-1-1h-2a1 1 0 0 0-1 1v3 M10 19a4 4 0 0 1-8 0v-4c0-1.4 2-3 2-4.7V8a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1z M5 7V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v3 M10 10h4M2 16h20"/>',
    focus: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>',
    walk: '<circle cx="13" cy="4" r="2"/><path d="m12 7-2 6-4 8m4-8 5 4 2 5M11 10l5 2m-5-4-4 2-1 4"/>',
    ruler: '<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.4 2.4 0 0 1 0-3.4l2.6-2.6a2.4 2.4 0 0 1 3.4 0Z M8.5 6.5l2-2m1 5 2-2m1 5 2-2m1 5 2-2"/>',
    highlight: '<path d="m9 11-6 6v3h9l3-3m7-5-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    isolate: '<circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2m10 0h2a2 2 0 0 1 2 2v2m0 10v2a2 2 0 0 1-2 2h-2m-10 0H5a2 2 0 0 1-2-2v-2"/>',
    paint: '<rect x="3" y="3" width="18" height="7" rx="2"/><path d="M18 10v3h-6v3"/><rect x="10" y="16" width="4" height="6" rx="1"/>',
    scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="m8 8 4 4m8-8L8 16m7-1 5 5"/>',
    filter: '<path d="M3 3h18l-7 9v7l-4 2v-9z"/>',
    filterOff: '<path d="M3 3h18l-7 9v7l-4 2v-9zM2 2l20 20"/>',
    label: '<rect x="3" y="3" width="18" height="15" rx="2"/><path d="M7 18v4l5-4M7 8h10m-10 4h7"/>',
    table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M10 3v18"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 2v5m8-5v5m-8 7h2m4 3h2"/>',
    video: '<rect x="2" y="5" width="15" height="14" rx="2"/><path d="m17 10 5-3v10l-5-3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M10 2h4l.6 3 2 .9 2.6-1.6L22 7l-1.7 2.5.7 2.2 3 .5v3.6l-3 .5-.9 2.1 1.4 2.4-2.7 2.7-2.6-1.7-2 .6-.6 2.7H10l-.6-2.7-2-.8L5 23l-2.7-2.7 1.6-2.4-.8-2L0 15.4v-3.6l3-.5.9-2.1L2.4 6.7 5 4l2.6 1.7L9.4 5z" transform="translate(2 0) scale(.83)"/>',
    home: '<path d="m3 10 9-7 9 7m-2-1v12H5V9m4 12v-7h6v7"/>',
    north: '<path d="M12 21V3m-7 7 7-7 7 7"/>',
    west: '<path d="M21 12H3m7-7-7 7 7 7"/>',
    top: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 8h18M8 3v18"/>',
    cube: '<path d="m12 2 10 5v10l-10 5-10-5V7zM2 7l10 5 10-5m-10 5v10"/>',
    zoomWindow: '<rect x="3" y="3" width="14" height="14" rx="1"/><path d="m16 16 6 6"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7zM3 3l18 18"/>',
    pencil: '<path d="m15 5 4 4M4 20l1-5L16 4a2.8 2.8 0 0 1 4 4L9 19z"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
    list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1"/>',
    camera: '<path d="M3 6h4l2-3h6l2 3h4v14H3z"/><circle cx="12" cy="12" r="4"/>',
    play: '<path d="m7 3 14 9-14 9z"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
    x: '<path d="m6 6 12 12M6 18 18 6"/>'
};

function labelIcon(button, icon, label) {
    button.classList.add("icon-button");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24">${toolbarIcons[icon]}</svg>`;
    return button;
}

function mountToolbar(actions) {
    const rail = document.getElementById("toolbar"), popup = document.getElementById("toolPopup");
    let anchor = null;
    const definitions = [
        ["panel", "panelOpen", "Ocultar panel"],
        ["model", "folder", "Abrir Maqueta", [["models", "folder", "Abrir Maqueta"], ["close", "closeFolder", "Cerrar Maqueta"]]],
        ["zoom", "binoculars", "Zoom", [["zoomWindow", "zoomWindow", "Zoom Ventana"], ["north", "north", "Norte"],
            ["west", "west", "Oeste"], ["top", "top", "Superior"], ["perspective", "cube", "Perspectiva"], ["home", "home", "Vista Inicio"]]],
        ["highlight", "highlight", "Resaltar Seleccionado"],
        ["focus", "focus", "Enfocar"],
        ["isolate", "isolate", "Mostrar solo seleccionado", [["only", "isolate", "Mostrar solo seleccionado"],
            ["hide", "eyeOff", "Ocultar lo seleccionado"], ["showAll", "eye", "Mostrar Todo"],
            ["exclude", "eyeOff", "Excluir lo seleccionado"], ["exclusions", "list", "Gestionar exclusiones"]]],
        ["walk", "walk", "Caminata"], ["measure", "ruler", "Medir Distancias"],
        ["paint", "paint", "Pintar"], ["cut", "scissors", "Recortar Maqueta"],
        ["filters", "filter", "Filtros combinados", [["filterApply", "filter", "Filtros combinados de atributos"], ["filterClear", "filterOff", "Quitar filtro"]]],
        ["labels", "label", "Etiquetas", [["labelAdd", "label", "Crear etiquetas"], ["labelList", "list", "Listar Etiquetas"], ["labelStyle", "pencil", "Formato de etiquetas"]]],
        ["quantities", "table", "Listados y cantidades"],
        ["timeline", "calendar", "Avance temporal", [["timelineSettings", "calendar", "Configurar avance temporal"], ["timelineVideo", "video", "Generar video"]]],
        ["tour", "video", "Recorrido y video", [["saveView", "camera", "Guardar Vista Actual"], ["orderViews", "list", "Ordenar vistas del recorrido"], ["manageTours", "folder", "Administrar recorridos"],
            ["playTour", "play", "Reproducir recorrido"], ["exportTour", "video", "Guardar video del recorrido"], ["stopTour", "stop", "Detener recorrido o video"]]]
    ];

    function close(restoreFocus = false) {
        popup.hidden = true;
        if (!anchor) return;
        anchor.setAttribute("aria-expanded", "false");
        if (restoreFocus) anchor.focus();
        anchor = null;
    }

    function make([id, icon, label, children]) {
        const button = labelIcon(document.createElement("button"), icon, label);
        button.type = "button";
        button.dataset.action = id;
        if (children) {
            button.setAttribute("aria-expanded", "false");
            button.setAttribute("aria-controls", "toolPopup");
        } else if (!actions[id]) button.setAttribute("aria-disabled", "true");
        button.addEventListener("click", () => {
            if (!children) { if (actions[id]) { close(); actions[id](); } return; }
            if (anchor === button) { close(); return; }
            close();
            anchor = button;
            button.setAttribute("aria-expanded", "true");
            popup.replaceChildren(...children.map(make));
            popup.hidden = false;
            popup.style.right = (innerWidth - rail.getBoundingClientRect().left + 6) + "px";
            popup.style.top = Math.max(4, Math.min(button.getBoundingClientRect().top, innerHeight - popup.offsetHeight - 5)) + "px";
        });
        return button;
    }

    rail.replaceChildren(...definitions.map(make));
    document.addEventListener("pointerdown", event => {
        if (anchor && !rail.contains(event.target) && !popup.contains(event.target)) close();
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && anchor) close(true);
    });
    window.addEventListener("resize", () => close());
}
