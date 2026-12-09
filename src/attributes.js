function createAttributeReader(model, read) {
    const text = new TextDecoder("utf-8", { fatal: true });
    const mappingFile = "attributeLookupGroups/AttributeLookupMapping.bytes";
    const stringsFile = "attributeStringStore/attributeStringStore.bytes";
    let dictionary, mapping;
    const groups = new Map();

    function message(data) { return new model.Message(data, 0, data.byteLength); }

    function valueHash(value){
        let hash=0x811c9dc5;
        for(let i=0;i<value.length;i++)hash=Math.imul(hash^value.charCodeAt(i),0x01000193);
        return hash;
    }

    function valueBits(hash){
        const jump=((hash>>>16)|1)*45;
        return [hash&4095,(hash+jump)&4095,(hash+jump*2)&4095,(hash+jump*3)&4095];
    }

    function trigram(value,i){
        return ((Math.imul(value.charCodeAt(i),0x85ebca6b)^Math.imul(value.charCodeAt(i+1),0xc2b2ae35)^
            Math.imul(value.charCodeAt(i+2),0x27d4eb2d))>>>10)&16383;
    }

    function mayContainText(encoded,query){
        if(!encoded)return false;
        let mask;
        try{mask=atob(encoded);}catch{return true;}
        if(mask.length!==2048)return true;
        for(const term of query.split(/[*%]/))for(let i=0;i+2<term.length;i++){
            const bit=trigram(term,i);
            if(!(mask.charCodeAt(bit>>>3)&(1<<(bit&7))))return false;
        }
        return true;
    }

    function mayContain(encoded,value){
        if(!encoded)return false;
        if(encoded.startsWith("~")){
            let fingerprints;
            try{fingerprints=atob(encoded.slice(1));}catch{return true;}
            if(!fingerprints.length||fingerprints.length%3)return true;
            const hash=valueHash(value)>>>8;
            let lo=0,hi=fingerprints.length/3;
            while(lo<hi){
                const mid=(lo+hi)>>>1, at=mid*3;
                const candidate=(fingerprints.charCodeAt(at)<<16)|(fingerprints.charCodeAt(at+1)<<8)|fingerprints.charCodeAt(at+2);
                if(candidate===hash)return true;
                if(candidate<hash)lo=mid+1;
                else hi=mid;
            }
            return false;
        }
        if(encoded.startsWith("[")){
            try {
                const values=JSON.parse(encoded);
                return Array.isArray(values)?values.includes(value):true;
            }catch{return true;}
        }
        let mask;
        try{mask=atob(encoded);}catch{return true;}
        if(mask.length!==512)return true;
        return valueBits(valueHash(value)).every(bit=>mask.charCodeAt(bit>>>3)&(1<<(bit&7)));
    }

    function exactMembership(values){
        const hashes=[...values].map(valueHash), prefixes=new Set(hashes.map(hash=>hash>>>8));
        const bits=hashes.map(valueBits);
        return encoded=>{
            if(!encoded)return false;
            try{
                if(encoded.startsWith("[")){
                    const names=JSON.parse(encoded);
                    return !Array.isArray(names)||names.some(name=>values.has(name));
                }
                if(encoded.startsWith("~")){
                    const known=atob(encoded.slice(1));
                    if(!known.length||known.length%3)return true;
                    for(let at=0;at<known.length;at+=3){
                        if(prefixes.has((known.charCodeAt(at)<<16)|(known.charCodeAt(at+1)<<8)|known.charCodeAt(at+2)))return true;
                    }
                    return false;
                }
                const mask=atob(encoded);
                return mask.length!==512||bits.some(row=>row.every(bit=>mask.charCodeAt(bit>>>3)&(1<<(bit&7))));
            }catch{return true;}
        };
    }

    function packFingerprints(hashes){
        const ordered=Uint32Array.from(hashes).sort(), bytes=new Uint8Array(ordered.length*3);
        for(let i=0;i<ordered.length;i++){
            const hash=ordered[i], at=i*3;
            bytes[at]=hash>>>16;bytes[at+1]=hash>>>8;bytes[at+2]=hash;
        }
        return "~"+btoa(String.fromCharCode(...bytes));
    }

    function decode(field) {
        return text.decode(new Uint8Array(field.data.buffer, field.data.byteOffset + field.p, field.end - field.p));
    }

    function stringTable(source) {
        const strings = [];
        while (source.p < source.end) {
            if (source.key() !== 10 || strings.length >= 2_000_000) throw new Error("Diccionario de atributos inválido.");
            strings.push(decode(source.child()));
        }
        return strings;
    }

    function diskUid(uid) {
        const [a, b, c, d, e] = uid.toLowerCase().split("-");
        const reversed = s => s.match(/../g).reverse().join("");
        return reversed(a) + reversed(b) + reversed(c) + d + e;
    }

    function boundaries(data) {
        const source = message(data), upper = [];
        const hex = at => data.getUint8(at).toString(16).padStart(2, "0");
        while (source.p < source.end) {
            if (source.key() !== 10 || upper.length >= 100_000) throw new Error("Mapa de atributos inválido.");
            const row = source.child();
            const uid = ["0000000000000000", "0000000000000000"];
            while (row.p < row.end) {
                const key = row.key();
                if (key !== 9 && key !== 17) throw new Error("Mapa de atributos inválido.");
                const at = row.take(8);
                uid[key === 9 ? 0 : 1] = Array.from({ length: 8 }, (_, i) => hex(at + i)).join("");
            }
            const value = uid.join("");
            if (upper.length && value <= upper.at(-1)) throw new Error("Orden del mapa de atributos inválido.");
            upper.push(value);
        }
        return upper;
    }

    function route(upper, uid) {
        if (upper.length === 1) return 0;
        const value = diskUid(uid);
        let first = 0, end = upper.length;
        while (first < end) {
            const middle = (first + end) >>> 1;
            if (upper[middle] < value) first = middle + 1;
            else end = middle;
        }
        return first === upper.length ? -1 : first;
    }

    function pairs(row, global, local, visit, wants) {
        function resolve(value) {
            if (!value || value.p === value.end) return "";
            const field = value.key();
            if (field === 26) return decode(value.child());
            if (field !== 8 && field !== 16) throw new Error("Referencia de atributo inválida.");
            const string = (field === 8 ? global : local)[value.varint() - 1];
            if (string === undefined) throw new Error("Referencia de atributo fuera del diccionario.");
            return string;
        }
        while (row.p < row.end) {
            const key = row.key();
            if (key !== 18) { row.skip(key & 7); continue; }
            const pair = row.child();
            let name = "", value;
            while (pair.p < pair.end) {
                const field = pair.key();
                if (field === 10) name = resolve(pair.child());
                else if (field === 18) value = pair.child();
                else pair.skip(field & 7);
            }
            if (name && (!wants||wants(name)) && visit(name, () => resolve(value))) return;
        }
    }

    function rowUid(row,global,local){
        let uid;
        pairs(row,global,local,(_,value)=>{uid=value().toLowerCase();return true;},name=>name.toLowerCase()==="uid");
        return uid;
    }

    function rowValues(row,global,local,start){
        row.p=start;
        const values=[];
        pairs(row,global,local,(name,value)=>{if(name.toLowerCase()!=="uid")values.push([name,value()]);});
        return values;
    }

    function decodeGroup(data) {
        const source = message(data);
        let local = [], table;
        while (source.p < source.end) {
            const field = source.key();
            if (field === 10) local = stringTable(source.child());
            else if (field === 18) table = source.child();
            else source.skip(field & 7);
        }
        if (!table) throw new Error("Grupo de atributos incompleto.");
        return { local, table };
    }

    async function groupFor(id, signal, bundled) {
        if(bundled)return decodeGroup(bundled);
        if (!signal && groups.has(id)) return groups.get(id);
        const work = read(`attributeLookupGroups/${id}.bytes`,signal).then(decodeGroup);
        if (signal) return work;
        if (groups.size >= 4) groups.delete(groups.keys().next().value);
        groups.set(id, work);
        try { return await work; }
        catch (error) { if (groups.get(id) === work) groups.delete(id); throw error; }
    }

    function tables() {
        dictionary ??= read(stringsFile).then(data => stringTable(message(data))).catch(error => { dictionary = null; throw error; });
        mapping ??= read(mappingFile).then(boundaries).catch(error => { mapping = null; throw error; });
        return Promise.all([dictionary, mapping]);
    }

    async function lookup(uid) {
        const [global, upper] = await tables();
        const id = route(upper, uid);
        if (id < 0) return [];
        const { local, table } = await groupFor(id);
        const rows = new model.Message(table.data, table.p, table.end);
        while (rows.p < rows.end) {
            if (rows.key() !== 10) throw new Error("Fila de atributos inválida.");
            const row = rows.child(), start = row.p;
            if(rowUid(row,global,local)===uid)return rowValues(row,global,local,start);
        }
        return [];
    }

    async function lookupMany(uids,cancelled,visit){
        const [global,upper]=await tables(), pending=new Map();
        for(const uid of uids){
            const id=route(upper,uid);
            if(id<0){if(!visit(uid,[]))return;continue;}
            let wanted=pending.get(id);
            if(!wanted){wanted=new Set();pending.set(id,wanted);}
            wanted.add(uid);
        }
        for(const [id,wanted] of pending){
            if(cancelled())return;
            try{
                const {local,table}=await groupFor(id);
                const rows=new model.Message(table.data,table.p,table.end);
                while(wanted.size&&rows.p<rows.end&&!cancelled()){
                    if(rows.key()!==10)throw new Error("Fila de atributos inválida.");
                    const row=rows.child(),start=row.p;
                    const uid=rowUid(row,global,local);
                    if(wanted.delete(uid)&&!visit(uid,rowValues(row,global,local,start)))return;
                }
            }catch{ /* Other requested groups are still usable. */ }
            for(const uid of wanted){if(cancelled()||!visit(uid,[]))return;}
        }
    }

    async function scan({ fields, test, collect,onMatch,exact,simple,explain }, signal, onGroup, lanes = 3, journal, readBatch) {
        const [global, upper] = await tables();
        let cursor = 0, completed = 0, failures = 0;
        async function processGroup(id,bundled){
            const matches = [];
            const membership=(exact||simple)&&journal?.recordMembership?new Uint8Array(simple?2048:512):null;
            let exactValues=exact&&membership?new Set():null;
            let fingerprints=exactValues?new Set():null;
            let hasValue=false;
            let complete=false;
            try {
                const { local, table } = await groupFor(id,signal,bundled);
                const rows = new model.Message(table.data, table.p, table.end);
                const keys = new Map(), normalized = exact ? new Map() : null;
                const attributeKey = label => {
                    let key = keys.get(label);
                    if (key === undefined) { key = label.toLowerCase(); keys.set(label, key); }
                    return key;
                };
                const normalizedMatch=simple?new Map():null, candidates=simple?new Map():null, labels=new Map();
                const accepts=label=>{
                    const key=attributeKey(label);
                    return key==="uid"||fields.has(key);
                };
                while (rows.p < rows.end && !signal.aborted) {
                    if (rows.key() !== 10) throw new Error("Fila de atributos inválida.");
                    const row=rows.child(), start=row.p;
                    if(simple){
                        let uidField,matching;
                        candidates.clear();
                        pairs(row,global,local,(label,value)=>{
                            const key=attributeKey(label);
                            if(key==="uid")uidField=value;
                            if(fields.has(key)){
                                candidates.set(key,value);
                                if(!labels.has(key))labels.set(key,label);
                            }
                        },accepts);
                        if(!uidField)continue;
                        for(const [key,resolve] of candidates){
                            const raw=resolve();
                            let matched=normalizedMatch.get(raw);
                            if(matched===undefined){
                                const value=raw.trim().toLowerCase();
                                matched=simple.matches(value);
                                if(normalizedMatch.size<8192)normalizedMatch.set(raw,matched);
                                if(membership)for(let i=0;i+2<value.length;i++){
                                    const bit=trigram(value,i);
                                    membership[bit>>>3]|=1<<(bit&7);
                                }
                            }
                            hasValue=true;
                            if(matched)(matching??=[]).push([labels.get(key),raw]);
                        }
                        if(matching){
                            const uid=uidField().toLowerCase();
                            if(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(uid))matches.push({uid,matching});
                        }
                        continue;
                    }
                    if(exact){
                        let candidate, uidValue, title;
                        pairs(row,global,local,(label,value)=>{
                            const key=attributeKey(label);
                            if(key==="uid") uidValue=value;
                            else if(key===exact.name){candidate=value;title=label;}
                        },label=>{const key=attributeKey(label);return key==="uid"||key===exact.name;});
                        if(!candidate||!uidValue)continue;
                        const raw=candidate();
                        let value=normalized.get(raw);
                        if(value===undefined){
                            value=raw.trim().toLowerCase();
                            if(normalized.size<4096)normalized.set(raw,value);
                            if(membership){
                                const hash=valueHash(value);
                                for(const bit of valueBits(hash))membership[bit>>>3]|=1<<(bit&7);
                                if(fingerprints){
                                    fingerprints.add(hash>>>8);
                                    if(fingerprints.size>4096)fingerprints=null;
                                }
                            }
                            if(exactValues){
                                exactValues.add(value);
                                if(exactValues.size>96||value.length>256)exactValues=null;
                            }
                        }
                        if(exact.values?!exact.values.has(value):value!==exact.value)continue;
                        const uid=uidValue().toLowerCase();
                        if(!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(uid))continue;
                        matches.push(explain?{uid,matching:[[title,raw]]}:{uid,values:rowValues(row,global,local,start)});
                        continue;
                    }
                    const attributes=Object.create(null), raw=collect||explain?Object.create(null):null;
                    let uid="";
                    pairs(row, global, local, (label, value) => {
                        const key = attributeKey(label);
                        if (key === "uid") uid = value().toLowerCase();
                        if(fields.has(key)){
                            const original=key==="uid"?uid:value();
                            attributes[key]=original.toLowerCase().trim();
                            if(raw){raw[key]=original;if(explain&&!labels.has(key))labels.set(key,label);}
                        }
                    },accepts);
                    if (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(uid) && test(attributes)) {
                        if(onMatch)onMatch(uid,visit=>{row.p=start;pairs(row,global,local,visit);});
                        else if(explain){
                            const matching=[...explain(attributes)].map(key=>[labels.get(key)??key,raw[key]??""]);
                            matches.push({uid,matching});
                        }else matches.push({uid,values:raw});
                    }
                }
                complete=true;
            } catch {
                if (!signal.aborted) failures++;
            }
            if (!signal.aborted) {
                if(complete){
                    journal?.record?.(id,matches);
                    if(membership){
                        const dictionary=exactValues?JSON.stringify([...exactValues]):"";
                        const mask=(simple?hasValue:membership.some(Boolean))?btoa(String.fromCharCode(...membership)):"";
                        const compact=fingerprints?.size?packFingerprints(fingerprints):mask;
                        journal.recordMembership(id,dictionary.length<=2048&&dictionary?dictionary:compact);
                    }
                }
                onGroup(matches, ++completed, upper.length, failures);
            }
        }
        async function lane(){
            while(!signal.aborted&&cursor<upper.length){
                const ids=[],batchSize=readBatch&&cursor>=lanes?12:1;
                while(cursor<upper.length&&ids.length<batchSize){
                    const id=cursor++,saved=journal?.lookup?.(id);
                    if(saved)onGroup(saved,++completed,upper.length,failures);
                    else ids.push(id);
                }
                const batch=ids.length>1&&readBatch?await readBatch(ids,signal).catch(()=>null):null;
                for(const id of ids){
                    if(signal.aborted)return;
                    await processGroup(id,batch?.get(id));
                }
            }
        }
        await Promise.all(Array.from({length: Math.min(lanes, upper.length)}, lane));
    }
    return { lookup, lookupMany, scan, mayContain, mayContainText, exactMembership, reset(){dictionary=mapping=null;groups.clear();} };
}

if (typeof module === "object" && module.exports) module.exports = createAttributeReader;
