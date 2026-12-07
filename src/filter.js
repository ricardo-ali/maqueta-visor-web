function createFilterEngine() {
    const columns = ["ID", "Padre", "Tipo", "Unión", "Atributo", "Comparación", "Valor"];
    const comparisons = ["Contiene", "Igual", "Distinto", ">", ">=", "<", "<=", "Vacío", "No vacío"];
    const normalize = s => String(s ?? "").trim().toLowerCase();
    function numeric(value){
        const parts=/^([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?)\s*(.*)$/i.exec(value??"");
        if(!parts||parts[2].length>32||/^[.,_\-{0-9]/.test(parts[2]))return null;
        const amount=Number(parts[1].replace(",","."));
        return Number.isFinite(amount)?{amount,unit:parts[2]}:null;
    }
    const fieldName = s => /^línea$/i.test(s.trim()) ? "pipeline" : normalize(s);

    function textMatch(raw, contains = false) {
        const pattern = normalize(raw).replaceAll("%", "*").replace(/\*+/g, "*");
        if (!pattern.includes("*")) return value => contains ? value.includes(pattern) : value === pattern;
        const pieces = pattern.split("*");
        const prefix = contains ? "" : pieces[0], suffix = contains ? "" : pieces.at(-1);
        const middle = pieces.slice(contains ? 0 : 1, contains ? pieces.length : -1).filter(Boolean);
        return value => {
            if (!value.startsWith(prefix) || !value.endsWith(suffix) || value.length < prefix.length + suffix.length) return false;
            let at = prefix.length;
            const end = value.length - suffix.length;
            for (const part of middle) {
                const found = value.indexOf(part, at);
                if (found < 0 || found + part.length > end) return false;
                at = found + part.length;
            }
            return true;
        };
    }

    function exactAttribute(name, value) {
        const key = String(name ?? "").toLowerCase(), expected = normalize(value);
        return { fields:new Set([key]), test: row=>row[key]===expected };
    }

    function anySubstring(values) {
        const root = { edges: new Map(), match: false };
        for (const value of values) {
            let node = root;
            for (let i = 0; i < value.length; i++) {
                const character = value[i];
                if (!node.edges.has(character)) node.edges.set(character, { edges: new Map(), match: false });
                node = node.edges.get(character);
            }
            node.match = true;
        }
        const pending = [...root.edges.values()];
        for (const node of pending) node.fallback = root;
        for (let i = 0; i < pending.length; i++) {
            const node = pending[i];
            for (const [character, child] of node.edges) {
                let tail = node.fallback;
                while (tail !== root && !tail.edges.has(character)) tail = tail.fallback;
                child.fallback = tail.edges.get(character) ?? root;
                child.match ||= child.fallback.match;
                pending.push(child);
            }
        }
        return text => {
            let node = root;
            for (let i = 0; i < text.length; i++) {
                const character = text[i];
                while (node !== root && !node.edges.has(character)) node = node.fallback;
                node = node.edges.get(character) ?? root;
                if (node.match) return true;
            }
            return false;
        };
    }

    function compile(root) {
        const fields = new Set();
        let count = 0;
        function visit(node, depth) {
            if (++count > 1024 || depth > 16) throw new Error("El filtro excede los límites de tamaño o profundidad.");
            if (Array.isArray(node.children)) {
                if (!node.children.length || !["AND", "OR"].includes(node.join)) throw new Error("Cada grupo debe tener condiciones y una unión AND u OR.");
                const first = node.children[0];
                if (node.join === "OR" && first.op === "Contiene" && node.children.length >= 32 &&
                    typeof first.field === "string") {
                    const field = fieldName(first.field);
                    const values = new Set();
                    const eligible = field && node.children.every(row => {
                        if (row.op !== "Contiene" || typeof row.field !== "string" || fieldName(row.field) !== field ||
                            Array.isArray(row.children)) return false;
                        const value = normalize(row.value);
                        if (!value || !row.literal && /[*%]/.test(value)) return false;
                        values.add(value);
                        return true;
                    });
                    if (eligible && values.size >= 32 && depth < 16 &&
                        [...values].reduce((length, value) => length + value.length, 0) <= 32768) {
                        if ((count += node.children.length) > 1024) throw new Error("El filtro excede los límites de tamaño o profundidad.");
                        fields.add(field);
                        const matches = anySubstring(values);
                        return row => matches(row[field] ?? "");
                    }
                }
                if (node.join === "OR" && first.op === "Igual" && node.children.every(row => row.op === "Igual" &&
                    fieldName(row.field) === fieldName(first.field) && !/[*%]/.test(row.value))) {
                    const field = fieldName(first.field);
                    if (!field || (count += node.children.length) > 1024) throw new Error("Grupo de filtro inválido.");
                    fields.add(field);
                    const values = new Set(node.children.map(row => normalize(row.value)));
                    return row => values.has(row[field] ?? "");
                }
                const children = node.children.map(child => visit(child, depth + 1));
                return node.join === "AND" ? row => children.every(test => test(row)) : row => children.some(test => test(row));
            }
            const key = fieldName(String(node.field ?? ""));
            if (!key || !comparisons.includes(node.op)) throw new Error("Revisá el atributo y la comparación de cada condición.");
            fields.add(key);
            const value = normalize(node.value);
            if (!value && !["Vacío", "No vacío", "Igual", "Distinto"].includes(node.op)) throw new Error("Ingresá el valor de la condición.");
            const compare=contains=>node.literal?(contains?text=>text.includes(value):text=>text===value):textMatch(value,contains);
            switch (node.op) {
                case "Vacío": return row => !row[key];
                case "No vacío": return row => !!row[key];
                case "Distinto": { const test = compare(false); return row => !test(row[key] ?? ""); }
                case "Igual":
                case "Contiene": { const test = compare(node.op==="Contiene"); return row => test(row[key] ?? ""); }
                default: {
                    const sought=numeric(value);
                    return row => {
                        const found=numeric(row[key]);
                        if(!sought||!found||sought.unit&&sought.unit!==found.unit)return false;
                        const actual=found.amount,expected=sought.amount;
                        if (node.op === ">") return actual > expected;
                        if (node.op === ">=") return actual >= expected;
                        if (node.op === "<") return actual < expected;
                        return actual <= expected;
                    };
                }
            }
        }
        return { test: visit(root, 0), fields };
    }

    function explain(root) {
        function prepare(node){
            const {test}=compile(node);
            if(!node.children){
                const field=fieldName(node.field);
                return (row,fields)=>{if(test(row))fields.add(field);};
            }
            const first=node.children[0];
            if(!first.children&&node.children.every(child=>!child.children&&fieldName(child.field)===fieldName(first.field))){
                const field=fieldName(first.field);
                return (row,fields)=>{if(test(row))fields.add(field);};
            }
            const children=node.children.map(prepare);
            return (row,fields)=>{if(test(row))for(const child of children)child(row,fields);};
        }
        const visit=prepare(root);
        return row=>{const fields=new Set();visit(row,fields);return fields;};
    }

    function fromRows(rows) {
        if (rows.length > 1025 || !columns.every((label, i) => normalize(rows[0]?.[i]) === normalize(label))) {
            throw new Error("Se esperaba la tabla de filtros de Planta Mínima con sus siete columnas.");
        }
        const map = new Map();
        let root;
        for (const row of rows.slice(1)) {
            const [rawId, parent, kind, join, field, op, value] = row;
            const id = Number(rawId);
            if (!/^[1-9]\d{0,8}$/.test(rawId) || map.has(id) || !(normalize(kind) === "grupo" || /^condici[oó]n$/i.test(kind))) throw new Error("ID o tipo de fila inválido.");
            const node = normalize(kind) === "grupo" ? { join: join.toUpperCase(), children: [] } : { field, op, value };
            map.set(id, { parent: Number(parent), node });
            if (!parent) {
                if (root) throw new Error("El filtro debe tener una sola raíz.");
                root = node;
            }
        }
        for (const { parent, node } of map.values()) {
            if (!parent) continue;
            const group = map.get(parent)?.node;
            if (!group?.children) throw new Error("Cada condición o subgrupo necesita un grupo padre.");
            group.children.push(node);
        }
        let seen = 0;
        function verify(node, depth) {
            if (depth > 16) throw new Error("El filtro excede los 16 niveles.");
            seen++;
            for (const child of node.children ?? []) verify(child, depth + 1);
        }
        if (!root?.children) throw new Error("Falta el grupo principal.");
        verify(root, 0);
        if (seen !== map.size) throw new Error("Hay filas desconectadas en el filtro.");
        compile(root);
        return root;
    }

    function toRows(root) {
        compile(root);
        const rows = [columns];
        function visit(node, parent) {
            const id = String(rows.length);
            rows.push(node.children ? [id, parent, "Grupo", node.join, "", "", ""] : [id, parent, "Condición", "", node.field, node.op, node.value]);
            for (const child of node.children ?? []) visit(child, id);
        }
        visit(root, "");
        return rows;
    }
    return { compile, exactAttribute, comparisons, fromRows, toRows, normalize, textMatch, fieldName, explain };
}

function parseExcelFilter(text, engine) {
    if (/<!DOCTYPE/i.test(text)) throw new Error("El archivo contiene una declaración XML no admitida.");
    const document = new DOMParser().parseFromString(text, "application/xml");
    const space = "urn:schemas-microsoft-com:office:spreadsheet";
    const tables = document.getElementsByTagNameNS(space, "Table");
    if (tables.length !== 1) throw new Error("Elegí un filtro .pmfilter o XML de Excel con una sola tabla.");
    const rows = [];
    for (const node of tables[0].children) {
        if (node.localName !== "Row") continue;
        if (rows.length > 1024) throw new Error("El filtro excede las 1.024 filas.");
        const row = Array(7).fill("");
        let column = 0;
        for (const cell of node.children) {
            if (cell.localName !== "Cell") continue;
            const index = cell.getAttributeNS(space, "Index");
            const target = index ? Number(index) - 1 : column;
            if (!Number.isInteger(target) || target < column || target >= 7 || cell.hasAttributeNS(space, "Formula")) throw new Error("Celda de filtro inválida.");
            row[target] = cell.getElementsByTagNameNS(space, "Data")[0]?.textContent.trim() ?? "";
            column = target + 1;
        }
        if (row.some(Boolean)) rows.push(row);
    }
    return engine.fromRows(rows);
}

function excelFilterXml(root, engine) {
    const safe = value => String(value ?? "").replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
    const rows = engine.toRows(root).map(row => `<Row>${row.map(cell => `<Cell><Data ss:Type="String">${safe(cell)}</Data></Cell>`).join("")}</Row>`).join("\n");
    return `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Filtro"><Table>${rows}</Table></Worksheet></Workbook>`;
}

if (typeof module === "object" && module.exports) module.exports = createFilterEngine;
