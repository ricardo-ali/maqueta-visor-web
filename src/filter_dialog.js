function createFilterDialog(engine, apply) {
    const get = id => document.getElementById(id);
    const dialog = get("filterDialog"), tree = get("filterTree");
    const freshRule = () => ({ field: "Name", op: "Contiene", value: "" });
    const freshGroup = () => ({ join: "AND", children: [freshRule()] });
    let root = freshGroup(), active = root, template = root.children[0];
    const status = text => { get("filterStatus").textContent = text; };

    function button(label, action, title = label) {
        const control = document.createElement("button");
        control.type = "button";
        control.textContent = label;
        control.title = title;
        control.setAttribute("aria-label", title);
        control.addEventListener("click", action);
        return control;
    }
    function select(values, current, label, change) {
        const input = document.createElement("select");
        input.setAttribute("aria-label", label);
        for (const value of values) input.add(new Option(value, value));
        input.value = current;
        input.addEventListener("change", () => change(input.value));
        return input;
    }
    function textbox(label, value, change) {
        const field = document.createElement("input");
        field.setAttribute("aria-label", label);
        field.value = value;
        field.addEventListener("input", () => change(field.value));
        return field;
    }
    function activate(group) {
        active = group;
        for (const box of tree.querySelectorAll("fieldset")) box.classList.toggle("active", box.filterGroup === group);
    }
    function redraw() {
        function renderGroup(group, parent, depth) {
            const box = document.createElement("fieldset");
            box.className = "filter-group";
            box.filterGroup = group;
            const legend = document.createElement("legend");
            legend.append(select(["AND", "OR"], group.join, "Operador del grupo", value => { group.join = value; }));
            box.append(legend);
            box.addEventListener("focusin", event => { if (event.target.closest("fieldset") === box) activate(group); });
            function remove(node) {
                group.children.splice(group.children.indexOf(node), 1);
                activate(group);
                redraw();
            }
            for (const node of group.children) {
                if (node.children) { box.append(renderGroup(node, group, depth + 1)); continue; }
                const line = document.createElement("div");
                line.className = "filter-row";
                const field = textbox("Atributo", node.field, value => { node.field = value; });
                field.setAttribute("list", "filterFields");
                const value = textbox("Valor", node.value, text => { node.value = text; });
                const comparison = select(engine.comparisons, node.op, "Comparación", op => {
                    node.op = op;
                    value.disabled = op === "Vacío" || op === "No vacío";
                });
                value.disabled = node.op === "Vacío" || node.op === "No vacío";
                line.addEventListener("focusin", () => { template = node; });
                line.append(field, comparison, value, button("×", () => remove(node), "Quitar condición"));
                box.append(line);
            }
            const tools = document.createElement("div");
            tools.className = "filter-tools";
            tools.append(button("Añadir condición", () => { group.children.push(freshRule()); activate(group); redraw(); }));
            if (depth < 15) tools.append(button("Añadir subgrupo", () => { const child = freshGroup(); group.children.push(child); activate(child); redraw(); }));
            if (parent) tools.append(button("Quitar subgrupo", () => {
                parent.children.splice(parent.children.indexOf(group), 1);
                activate(parent); redraw();
            }));
            box.append(tools);
            return box;
        }
        tree.replaceChildren(renderGroup(root, null, 0));
        activate(active);
    }
    labelIcon(get("closeFilters"), "x", "Cerrar filtros");
    get("closeFilters").addEventListener("click", () => dialog.close());
    get("loadFilter").addEventListener("click", () => get("filterFile").click());
    get("filterFile").addEventListener("change", async event => {
        const [file] = event.target.files;
        event.target.value = "";
        if (!file) return;
        try {
            if (file.size > 16 * 1024 * 1024) throw new Error("El filtro excede los 16 MiB.");
            const bytes = new Uint8Array(await file.arrayBuffer());
            const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
            root = bytes[0]<=16&&bytes[1]===0?decodeNativeFilter(bytes,engine.comparisons):parseExcelFilter(new TextDecoder(encoding).decode(bytes), engine);
            active = root; template = freshRule();
            redraw(); status("Filtro importado.");
        } catch (error) { status(error.message); }
    });
    get("saveFilter").addEventListener("click", () => {
        try {
            const blob = new Blob([excelFilterXml(root, engine)], { type: "application/xml" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url; link.download = "Filtro.pmfilter"; link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) { status(error.message); }
    });
    get("applyFilterPaste").addEventListener("click", () => {
        const control = get("filterPaste");
        const cells = control.value.trim().split(/[\t\r\n]+/).map(cell => cell.trim()).filter(Boolean);
        if (!cells.length || cells.length > 200) { status("Pegá entre 1 y 200 celdas con valores."); return; }
        // Multiple values for the same attribute are alternatives within the current group.
        const group = { join: "OR", children: cells.map(value => ({ ...template, value })) };
        active.children = active.children.filter(row => row.children || row.value || row.op === "Vacío" || row.op === "No vacío");
        active.children.push(group);
        control.value = "";
        redraw(); status(`${cells.length} condiciones añadidas.`);
    });
    get("applyFilter").addEventListener("click", () => {
        try { engine.compile(root); if (apply(root)) dialog.close(); }
        catch (error) { status(error.message); }
    });
    return { open() { redraw(); status(""); dialog.showModal(); } };
}
