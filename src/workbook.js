function tableDocument(text) {
    if (/<!DOCTYPE/i.test(text)) throw new Error("El libro contiene una declaración XML no admitida.");
    const xml = new DOMParser().parseFromString(text, "application/xml");
    if (xml.querySelector("parsererror")) throw new Error("No se pudo leer el XML del libro.");
    return xml;
}

const workbookNodes = (node, local) => Array.from(node.getElementsByTagNameNS("*", local));

async function workbookRows(file, sheets) {
    const limit = 24 * 1024 * 1024;
    if (file.size > limit) throw new Error("El libro supera los 24 MiB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const descendants = workbookNodes;
    if (bytes[0] !== 80 || bytes[1] !== 75) {
        const text = new TextDecoder(bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : "utf-8").decode(bytes).trim();
        if (text.startsWith("<")) {
            const xml = tableDocument(text), ns = "urn:schemas-microsoft-com:office:spreadsheet";
            const tables = descendants(xml,"Worksheet");
            function readRows(sheet) {
                const rows = sheet ? descendants(sheet,"Row") : [];
                if (rows.length > 20_000) throw new Error("El libro excede 20.000 filas.");
                return rows.map(row => {
                    const values = [];
                    for (const cell of descendants(row,"Cell")) {
                        const index = Number(cell.getAttributeNS(ns,"Index")) || values.length+1;
                        if (!Number.isInteger(index) || index < 1 || index > 256) throw new Error("Índice de celda fuera de rango.");
                        values[index-1] = descendants(cell,"Data")[0]?.textContent ?? "";
                    }
                    return values;
                });
            }
            return sheets ? sheets.map(name=>readRows(tables.find(sheet=>sheet.getAttributeNS(ns,"Name")===name))) : readRows(tables[0]??xml);
        }
        const line = text.split(/\r?\n/)[0] || "", separator = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
        const rows = [], row = [];
        let value = "", quoted = false;
        for (let i = 0; i <= text.length; i++) {
            const char = text[i];
            if (char === '"' && quoted && text[i + 1] === '"') { value += char; i++; continue; }
            if (char === '"' && (quoted || !value)) { quoted = !quoted; continue; }
            if (char === undefined || (!quoted && (char === separator || char === "\n"))) {
                row.push(value.replace(/\r$/, "")); value = "";
                if (char !== separator) rows.push(row.splice(0));
                if (rows.length > 20_000 || row.length > 256) throw new Error("La tabla excede el tamaño permitido.");
            } else value += char;
        }
        if (quoted) throw new Error("Celda entre comillas incompleta.");
        return rows;
    }
    const zip = workbookZip(bytes);
    const paths = await workbookSheets(zip);
    const strings = zip.has("xl/sharedStrings.xml") ? descendants(await zip.xml("xl/sharedStrings.xml"), "si").map(node => descendants(node,"t").map(t => t.textContent).join("")) : [];
    async function rows(name) {
        const path = name == null ? paths.values().next().value : paths.get(name);
        if (!path) return [];
        return workbookSheetRows(await zip.xml(path), strings);
    }
    return sheets ? await Promise.all(sheets.map(rows)) : rows();
}

function workbookZip(bytes) {
    const utf8 = new TextDecoder();
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = p => data.getUint16(p, true), u32 = p => data.getUint32(p, true);
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557) && u32(end) !== 0x06054b50) end--;
    if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 10) > 4000) throw new Error("El archivo XLSX tiene un directorio ZIP inválido.");
    const entries = new Map();
    for (let p = u32(end + 16), i = 0; i < u16(end + 10); i++) {
        if (p + 46 > end || u32(p) !== 0x02014b50) throw new Error("Directorio del libro truncado.");
        const length = u16(p + 28), name = utf8.decode(bytes.subarray(p + 46, p + 46 + length));
        entries.set(name, { compressed: u32(p + 20), size: u32(p + 24), method: u16(p + 10), local: u32(p + 42) });
        p += 46 + length + u16(p + 30) + u16(p + 32);
    }
    function part(name, limit) {
        const entry = entries.get(name);
        if (!entry || entry.size > limit || entry.local + 30 > bytes.length || u32(entry.local) !== 0x04034b50) throw new Error("Falta una parte válida del libro.");
        const at = entry.local + 30 + u16(entry.local + 26) + u16(entry.local + 28);
        if (at + entry.compressed > bytes.length) throw new Error("Parte del libro truncada.");
        const input = bytes.subarray(at, at + entry.compressed);
        let stream = new Blob([input]).stream();
        if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream("deflate-raw"));
        else if (entry.method !== 0 || input.length !== entry.size) throw new Error("Compresión del libro incompatible.");
        return {stream, size:entry.size};
    }
    async function xml(name) {
        const entry=part(name,24*1024*1024), reader=entry.stream.getReader();
        const output = new Uint8Array(entry.size);
        let position = 0;
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                if (position + value.length > output.length) throw new Error("Parte del libro fuera de tamaño.");
                output.set(value, position); position += value.length;
            }
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        if (position !== output.length) throw new Error("Parte del libro incompleta.");
        return tableDocument(utf8.decode(output));
    }
    return {has:name=>entries.has(name), part, xml};
}

async function workbookSheets(zip) {
    const workbook = await zip.xml("xl/workbook.xml");
    const linked = new Map(workbookNodes(await zip.xml("xl/_rels/workbook.xml.rels"),"Relationship").map(node=>[node.getAttribute("Id"),node.getAttribute("Target")]));
    const paths=new Map();
    for(const sheet of workbookNodes(workbook,"sheet")) {
        const id=sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id");
        const target=linked.get(id);
        if(!target)continue;
        const path=new URL(target,"https://workbook.invalid/xl/").pathname.slice(1);
        if(!path.startsWith("xl/worksheets/"))throw new Error("La hoja no pertenece al libro.");
        paths.set(sheet.getAttribute("name"),path);
    }
    return paths;
}

function workbookSheetRows(xml,strings) {
    const descendants=workbookNodes;
    const rows = descendants(xml, "row");
    if (rows.length > 20_000) throw new Error("El libro excede 20.000 filas.");
    return rows.map(row => {
        const values = [];
        for (const cell of descendants(row,"c")) {
            const letters = /^[A-Z]+/.exec(cell.getAttribute("r"))?.[0] ?? "";
            let col = 0;
            for (const letter of letters) col = col * 26 + letter.charCodeAt(0) - 64;
            if (!col || col > 256) continue;
            const type = cell.getAttribute("t"), value = descendants(cell,"v")[0]?.textContent ?? "";
            values[col - 1] = type === "s" ? strings[Number(value)] ?? "" : type === "inlineStr" ? descendants(cell,"t").map(t => t.textContent).join("") : value;
        }
        return values;
    });
}

function downloadTable(rows, name) { downloadWorkbook([["Planta Mínima",rows]],name); }

function xmlWorkbook(sheets) {
    const escape = value => String(value??"").replace(/[<>&"]/g,character=>({"<":"&lt;",">":"&gt;","&":"&amp;",'"':"&quot;"})[character]);
    const contents = sheets.map(([title,rows])=>{
        const table=rows.map(row=>`<Row>${row.map(value=>{
            const type=typeof value==="number"&&Number.isFinite(value)?"Number":"String";
            return `<Cell><Data ss:Type="${type}">${escape(value)}</Data></Cell>`;
        }).join("")}</Row>`).join("");
        return `<Worksheet ss:Name="${escape(title)}"><Table>${table}</Table></Worksheet>`;
    });
    const start='\uFEFF<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">';
    return new Blob([start,...contents,"</Workbook>"],{type:"application/xml"});
}
function downloadWorkbook(sheets,name) { downloadReview(xmlWorkbook(sheets),name); }

function downloadReview(blob, filename) {
    const link = document.createElement("a"), url = URL.createObjectURL(blob);
    link.href = url; link.download = filename; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function makeQuantityWorkbook(rows) {
    const xml=value=>String(value??"").replace(/[^\x09\x0a\x0d\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10ffff}]/gu,"")
        .replace(/[<&>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"})[c]);
    const declaration='<?xml version="1.0" encoding="UTF-8"?>';
    const ss="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const sheetStart=declaration+`<worksheet xmlns="${ss}"><sheetData>`, sheets=[];
    for(let at=1;at<rows.length||!sheets.length;at+=1_048_575){
        const batch=[rows[0],...rows.slice(at,at+1_048_575)], sheet=[sheetStart];
        const cols=rows[0].map((_,i)=>{let s="";for(i++;i;i=Math.floor((i-1)/26))s=String.fromCharCode(65+(i-1)%26)+s;return s;});
        for(let r=0;r<batch.length;r++){
            const id=r+1;
            sheet.push(`<row r="${id}">`+batch[r].map((value,c)=>{
                const ref=cols[c]+id;
                return typeof value==="number"?`<c r="${ref}"><v>${value}</v></c>`:
                    `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
            }).join("")+"</row>");
        }
        sheet.push("</sheetData></worksheet>");sheets.push(sheet);
    }
    const files=[
        ["[Content_Types].xml",[declaration+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`+
            sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")+"</Types>"]],
        ["_rels/.rels",[declaration+`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`]],
        ["xl/workbook.xml",[declaration+`<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets>`+sheets.map((_,i)=>`<sheet name="Cantidades${i?" "+(i+1):""}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join("")+"</sheets></workbook>"]],
        ["xl/_rels/workbook.xml.rels",[declaration+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
            sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="${rel}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join("")+"</Relationships>"]],
        ...sheets.map((sheet,i)=>[`xl/worksheets/sheet${i+1}.xml`,sheet])
    ];
    const crc=Uint32Array.from({length:256},(_,i)=>{for(let n=0;n<8;n++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i;});
    const encoder=new TextEncoder(), chunks=[], directory=[];
    let offset=0, centralSize=0;
    for(const [name,strings] of files){
        const key=encoder.encode(name), data=encoder.encode(strings.join(""));
        if(offset+data.length>0xffffffff)throw new Error("El libro supera el máximo de 4 GiB de este exportador.");
        let sum=-1;
        for(const byte of data)sum=crc[(sum^byte)&255]^(sum>>>8);
        const local=new Uint8Array(30+key.length), central=new Uint8Array(46+key.length), l=new DataView(local.buffer), c=new DataView(central.buffer);
        l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint32(14,~sum,true);
        l.setUint32(18,data.length,true);l.setUint32(22,data.length,true);l.setUint16(26,key.length,true);local.set(key,30);
        c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);
        central.set(local.subarray(10,28),12);c.setUint32(42,offset,true);central.set(key,46);
        chunks.push(local,data);directory.push(central);offset+=local.length+data.length;centralSize+=central.length;
    }
    const end=new Uint8Array(22), view=new DataView(end.buffer);
    view.setUint32(0,0x06054b50,true);view.setUint16(8,files.length,true);view.setUint16(10,files.length,true);
    view.setUint32(12,centralSize,true);view.setUint32(16,offset,true);
    return new Blob([...chunks,...directory,end],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
}
