async function readModelStyleCatalog(file) {
    const [definitions, codes, namedFilters] = await workbookRows(file, ["Definition", "CodeList", "Filter"]);
    const filters = new Map(namedFilters.slice(1).map(([name, expression]) => [name, expression]));
    const palettes = new Map();
    let palette;
    for (const [name, value, color] of codes.slice(1)) {
        if (name) { palette = palettes.get(name) ?? new Map(); palettes.set(name, palette); }
        if (value && /^#(?:[\da-f]{2})?[\da-f]{6}$/i.test(color)) palette?.set(value.trim().toLowerCase(), "#" + color.slice(-6));
    }
    return definitions.slice(1).flatMap(([id, name, field, filter, type, fallback, codeList]) => {
        if (!id || !name || !field || !/^(?:codelist|freetext)$/i.test(type)) return [];
        const expression = filters.get(filter) ?? filter;
        return [{ id, name, field, expression, fallback, palette: palettes.get(codeList) }];
    });
}

function modelStyleFilter(expression) {
    if (!expression?.trim()) return null;
    const oneOf = /^\s*(.+?)\s+IN\s*\((.*)\)\s*$/i.exec(expression);
    if (oneOf) {
        const terms = oneOf[2].match(/"[^"]*"|[^,]+/g) ?? [];
        return { join:"OR", children:terms.map(term=>({field:oneOf[1],op:"Igual",value:term.trim().replace(/^"|"$/g,"")})) };
    }
    const equal = /^\s*([^=<>!]+?)\s*=\s*([^=]+?)\s*$/.exec(expression);
    if (!equal) throw new Error("La condición de este atributo personalizado requiere un operador todavía no migrado.");
    return {field:equal[1],op:"Igual",value:equal[2].replace(/^"|"$/g,"")};
}

async function readModelStyleValues(file, wantedId, signal) {
    if(!file)return new Map();
    if (file.size > 96 * 1024 * 1024) throw new Error("Los datos de atributos personalizados superan los 96 MiB.");
    const zip = workbookZip(new Uint8Array(await file.arrayBuffer()));
    const sheets = await workbookSheets(zip);
    const path = sheets.get("Definition");
    if (!path) throw new Error("Falta la hoja Definition de los atributos personalizados.");
    const strings = zip.has("xl/sharedStrings.xml") ?
        workbookNodes(await zip.xml("xl/sharedStrings.xml"),"si").map(item=>item.textContent) : [];
    const {stream,size} = zip.part(path,384 * 1024 * 1024);
    const reader = stream.getReader(), decoder = new TextDecoder("utf-8",{fatal:true}), values = new Map();
    let carry = "", seen = 0, rows = 0, last = performance.now();
    const normalize = value => String(value ?? "").trim().toLowerCase();
    const entities = new Map([["amp","&"],["lt","<"],["gt",">"],["quot",'"'],["apos","'"]]);
    const unescape = value => value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_,entity) => {
        if (entity[0] !== "#") return entities.get(entity) ?? "";
        const code = entity[1]?.toLowerCase() === "x" ? Number.parseInt(entity.slice(2),16) : Number(entity.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
    try {
        for (;;) {
            signal.throwIfAborted();
            const {value,done} = await reader.read();
            if (done) break;
            seen += value.byteLength;
            if (seen > size) throw new Error("La hoja de datos excede su tamaño declarado.");
            carry += decoder.decode(value,{stream:true});
            const boundary = carry.lastIndexOf("</row>");
            if (boundary >= 0) {
                for(const row of carry.slice(0,boundary+6).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
                    const data=[];
                    for(const cell of row[1].matchAll(/<c\b(?![^>]*\/>)([^>]*?\br="([ABC])\d+"[^>]*?)>([\s\S]*?)<\/c>/g)) {
                        const raw=/<v>([^<]*)<\/v>/.exec(cell[3])?.[1] ?? /<t(?: [^>]*)?>([^<]*)<\/t>/.exec(cell[3])?.[1] ?? "";
                        data[cell[2].charCodeAt(0)-65]=/\bt="s"/.test(cell[1]) ? strings[Number(raw)] ?? "" : unescape(raw);
                    }
                    if (++rows===1 && data.join("|")!=="Id|SourceValue|CustomValue") throw new Error("Columnas de datos de atributos desconocidas.");
                    if (normalize(data[1]) && wantedId==null && data[0]) {
                        if(!values.has(data[0]))values.set(data[0],new Map());
                        values.get(data[0]).set(normalize(data[1]),data[2]??"");
                    } else if (data[0]===wantedId && normalize(data[1])) values.set(normalize(data[1]), normalize(data[2]));
                }
                carry=carry.slice(boundary+6);
            }
            if (carry.length > 512 * 1024) throw new Error("Se encontró una fila de atributos demasiado grande.");
            if(performance.now()-last>35){await new Promise(resolve=>setTimeout(resolve,0));last=performance.now();}
        }
        if (seen !== size || !rows) throw new Error("Hoja de atributos incompleta.");
        return values;
    } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}
