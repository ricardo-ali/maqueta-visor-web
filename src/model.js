/* Browser implementation of the LZ4 frame and octree projection used by
 * Planta Minima. The reader retains boxes and references; meshes stay on disk. */
function createModelCore() {
    const MiB = 1024 * 1024;
    const maxDecoded = 2 * 1024 * MiB;
    const maxRecord = 16 * MiB;
    const blockObjects = 65536;
    const primes = [2654435761, 2246822519, 3266489917, 668265263, 374761393];
    const fail = message => { throw new Error(message); };
    const uint = (b, p = 0) => (b[p] | b[p + 1] << 8 | b[p + 2] << 16 | b[p + 3] << 24) >>> 0;
    const rot = (x, n) => (x << n) | (x >>> (32 - n));
    const round = (acc, value) => Math.imul(rot(acc + Math.imul(value, primes[1]), 13), primes[0]);

    class XxHash32 {
        constructor() {
            this.a = primes[0] + primes[1];
            this.b = primes[1];
            this.c = 0;
            this.d = -primes[0];
            this.total = 0;
            this.tail = new Uint8Array(16);
            this.size = 0;
        }
        block(bytes, p) {
            this.a = round(this.a, uint(bytes, p));
            this.b = round(this.b, uint(bytes, p + 4));
            this.c = round(this.c, uint(bytes, p + 8));
            this.d = round(this.d, uint(bytes, p + 12));
        }
        update(bytes) {
            this.total += bytes.length;
            let p = 0;
            if (this.size) {
                p = Math.min(16 - this.size, bytes.length);
                this.tail.set(bytes.subarray(0, p), this.size);
                this.size += p;
                if (this.size < 16) return;
                this.block(this.tail, 0);
            }
            for (; p <= bytes.length - 16; p += 16) this.block(bytes, p);
            this.tail.set(bytes.subarray(p));
            this.size = bytes.length - p;
        }
        value() {
            let hash = this.total >= 16 ? rot(this.a, 1) + rot(this.b, 7) + rot(this.c, 12) + rot(this.d, 18) : primes[4];
            hash += this.total;
            let p = 0;
            for (; p <= this.size - 4; p += 4) hash = Math.imul(rot(hash + Math.imul(uint(this.tail, p), primes[2]), 17), primes[3]);
            for (; p < this.size; p++) hash = Math.imul(rot(hash + Math.imul(this.tail[p], primes[4]), 11), primes[0]);
            hash = Math.imul(hash ^ (hash >>> 15), primes[1]);
            hash = Math.imul(hash ^ (hash >>> 13), primes[2]);
            return (hash ^ (hash >>> 16)) >>> 0;
        }
    }
    function checksum(bytes) {
        const hash = new XxHash32();
        hash.update(bytes);
        return hash.value();
    }

    class StreamReader {
        constructor(reader, lookahead) {
            this.reader = reader;
            this.lookahead = lookahead;
            this.reading = null;
            this.waitMs = 0;
            this.chunk = new Uint8Array(0);
            this.offset = 0;
            this.consumed = 0;
        }
        async available() {
            while (this.offset === this.chunk.length) {
                const start=performance.now();
                const { value, done } = await (this.reading??this.reader.read());
                this.waitMs+=performance.now()-start;
                if (done) return false;
                if(this.lookahead){
                    this.reading=this.reader.read();
                    // Cancellation also covers a prefetch the consumer never needs.
                    this.reading.catch(()=>{});
                }
                this.chunk = value;
                this.offset = 0;
            }
            return true;
        }
        async take(length) {
            if (length <= this.chunk.length - this.offset) {
                const start = this.offset;
                this.offset += length;
                this.consumed += length;
                return this.chunk.subarray(start, this.offset);
            }
            const result = new Uint8Array(length);
            for (let p = 0; p < length;) {
                if (!await this.available()) fail("El archivo LZ4 terminó antes de completar un bloque.");
                const count = Math.min(length - p, this.chunk.length - this.offset);
                result.set(this.chunk.subarray(this.offset, this.offset + count), p);
                this.offset += count;
                p += count;
            }
            this.consumed += length;
            return result;
        }
    }

    function decodeBlock(input, output, history, maximum, raw) {
        if (raw) {
            output.set(input, history);
            return input.length;
        }
        let p = 0;
        let n = history;
        function extend(length) {
            if (length !== 15) return length;
            let part;
            do {
                if (p === input.length) fail("Longitud LZ4 incompleta.");
                part = input[p++];
                length += part;
            } while (part === 255);
            return length;
        }
        while (p < input.length) {
            const token = input[p++];
            const count = extend(token >>> 4);
            if (count > input.length - p || count > history + maximum - n) fail("Literales LZ4 fuera del bloque.");
            if (count < 8) {
                for (let i = 0; i < count; i++) output[n + i] = input[p + i];
            } else output.set(input.subarray(p, p + count), n);
            n += count;
            p += count;
            if (p === input.length) break;
            if (p + 2 > input.length) fail("Referencia LZ4 incompleta.");
            const distance = input[p] | input[p + 1] << 8;
            p += 2;
            const length = extend(token & 15) + 4;
            if (!distance || distance > n || length > history + maximum - n) fail("Referencia LZ4 fuera de rango.");
            if (distance >= length && length >= 12) {
                output.copyWithin(n, n - distance, n - distance + length);
                n += length;
            } else {
                const end = n + length;
                for (; n < end; n++) output[n] = output[n - distance];
            }
        }
        return n - history;
    }

    async function decodeFrame(stream, onBlock, limit = maxDecoded, lookahead=false) {
        const reader = stream.getReader();
        const input = new StreamReader(reader,lookahead);
        try {
            if (uint(await input.take(4)) !== 0x184d2204) fail("El archivo no contiene una trama LZ4 compatible.");
            const descriptor = await input.take(2);
            const flags = descriptor[0];
            const code = descriptor[1] >>> 4 & 7;
            if (flags >>> 6 !== 1 || (flags & 3) || (descriptor[1] & 143) || code < 4 || code > 7) {
                fail("La variante LZ4 usa banderas o un diccionario sin soporte.");
            }
            const maximum = 1 << (8 + 2 * code);
            const header = new Uint8Array(flags & 8 ? 10 : 2);
            header.set(descriptor);
            let expected = null;
            if (flags & 8) {
                header.set(await input.take(8), 2);
                if (uint(header, 6) || uint(header, 2) > limit) fail("El tamaño declarado excede el límite de lectura.");
                expected = uint(header, 2);
            }
            if ((await input.take(1))[0] !== (checksum(header) >>> 8 & 255)) fail("La cabecera LZ4 no pasa la comprobación de integridad.");
            const output = new Uint8Array(65536 + maximum);
            const hash = flags & 4 ? new XxHash32() : null;
            let total = 0;
            let history = 0;
            let blocks = 0;
            for (;;) {
                const word = uint(await input.take(4));
                if (!word) break;
                const length = word & 0x7fffffff;
                if (!length || length > maximum) fail("Tamaño de bloque LZ4 inválido.");
                const compressed = await input.take(length);
                if ((flags & 16) && checksum(compressed) !== uint(await input.take(4))) fail("Un bloque LZ4 no pasa la comprobación de integridad.");
                if (flags & 32) history = 0;
                const count = decodeBlock(compressed, output, history, maximum, !!(word >>> 31));
                total += count;
                if (total > limit || (expected !== null && total > expected)) fail("El archivo excede la longitud admitida.");
                const decoded = output.subarray(history, history + count);
                if (hash) hash.update(decoded);
                onBlock(decoded, input.consumed, total, ++blocks);
                const end = history + count;
                history = Math.min(end, 65536);
                if (!(flags & 32)) output.copyWithin(0, end - history, end);
            }
            if (hash && uint(await input.take(4)) !== hash.value()) fail("El contenido LZ4 no pasa la comprobación de integridad.");
            if (expected !== null && total !== expected) fail("La longitud del índice difiere de la declarada.");
            if (await input.available()) fail("La trama LZ4 contiene bytes adicionales.");
            return { bytes: input.consumed, decoded: total, blocks, waitMs:input.waitMs };
        } finally {
            try { await reader.cancel(); } finally { reader.releaseLock(); }
        }
    }

    class Message {
        constructor(data, start, end) {
            this.data = data;
            this.p = start;
            this.end = end;
        }
        varint() {
            if (this.p >= this.end) fail("Varint truncado o fuera de rango en octree.");
            const first = this.data.getUint8(this.p++);
            if (first < 128) return first;
            let value = first & 127;
            for (let shift = 7; shift <= 28 && this.p < this.end; shift += 7) {
                const byte = this.data.getUint8(this.p++);
                if (shift === 28 && byte > 15) fail("Varint truncado o fuera de rango en octree.");
                value |= (byte & 127) << shift;
                if (byte < 128) return value >>> 0;
            }
            fail("Varint truncado o fuera de rango en octree.");
        }
        key() {
            const value = this.varint();
            if (value < 8) fail("Número de campo inválido en octree.");
            return value;
        }
        take(n) {
            const position = this.p;
            this.p += n;
            if (this.p > this.end) fail("Campo truncado en octree.");
            return position;
        }
        child() {
            const length = this.varint();
            const start = this.take(length);
            return new Message(this.data, start, start + length);
        }
        skip(wire) {
            if (wire === 0) {
                for (let i = 0; i < 10; i++) {
                    const b = this.data.getUint8(this.take(1));
                    if (i === 9 && b > 1) fail("Entero de 64 bits inválido en octree.");
                    if (!(b & 128)) return;
                }
                fail("Entero inválido en octree.");
            } else if (wire === 2) {
                this.take(this.varint());
            } else if (wire === 1 || wire === 5) {
                this.take(wire === 1 ? 8 : 4);
            } else {
                fail("Tipo de campo sin soporte en octree.");
            }
        }
    }

    function readPoint(message, point) {
        point.fill(0);
        let seen = 0;
        while (message.p < message.end) {
            const key = message.key();
            const axis = (key >>> 3) - 1;
            if ((key & 7) !== 1 || axis > 2 || seen & (1 << axis)) fail("Vector inválido en octree.");
            seen |= 1 << axis;
            point[axis] = message.data.getFloat64(message.take(8), true);
            if (!Number.isFinite(point[axis])) fail("Coordenada no finita.");
        }
    }

    class Catalog {
        constructor(retainGeometry = false) {
            this.chunks = [];
            this.geometryRows = retainGeometry ? [] : null;
            this.geometryCount = 0;
            this.aspects = new Map();
            this.geometryAspects = new Map();
            this.proceduralBoxes = [];
            this.proceduralParts = 0;
            this.count = 0;
            this.parts = 0;
            this.mesh = 0;
            this.procedural = 0;
            this.extent = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        }
        add(bounds, id, parts, triangles, flags, geometryStart = this.geometryCount) {
            if (this.count === 10_000_000) fail("El índice supera el límite de objetos.");
            let chunk = this.chunks[this.count >>> 16];
            if (!chunk) {
                chunk = { bounds: new Float64Array(blockObjects * 6), uid: new Uint32Array(blockObjects * 4),
                    parts: new Uint32Array(blockObjects), triangles: new Uint32Array(blockObjects), flags: new Uint8Array(blockObjects) };
                if (this.geometryRows) chunk.geometryStart = new Uint32Array(blockObjects);
                this.chunks.push(chunk);
            }
            const slot = this.count & 65535;
            chunk.bounds.set(bounds, slot * 6);
            chunk.uid.set(id, slot * 4);
            chunk.parts[slot] = parts;
            chunk.triangles[slot] = Math.min(0xffffffff, triangles);
            chunk.flags[slot] = flags;
            if (this.geometryRows) chunk.geometryStart[slot] = geometryStart;
            this.count++;
            this.parts += parts;
            if (flags & 1) this.mesh++;
            if (flags & 2) this.procedural++;
            for (let i = 0; i < 3; i++) {
                this.extent[i] = Math.min(this.extent[i], bounds[i]);
                this.extent[i + 3] = Math.max(this.extent[i + 3], bounds[i + 3]);
            }
        }
        addReference(part, color, baseNode, baseCount, fineNode, fineCount, levels, aspect=0) {
            if (this.geometryCount === 12_000_000) fail("El índice supera el límite de referencias de geometría.");
            const offset = (this.geometryCount & 65535) * 7;
            if (!offset) this.geometryRows.push(new Uint32Array(blockObjects * 7));
            const row = this.geometryRows[this.geometryCount >>> 16];
            row[offset] = part;
            row[offset + 1] = color;
            row[offset + 2] = baseNode;
            row[offset + 3] = baseCount;
            row[offset + 4] = fineNode;
            row[offset + 5] = fineCount;
            row[offset + 6] = levels;
            if(aspect){
                const block=this.geometryCount>>>16;
                if(!this.geometryAspects.has(block))this.geometryAspects.set(block,new Uint32Array(blockObjects));
                this.geometryAspects.get(block)[this.geometryCount&65535]=aspect;
            }
            this.geometryCount++;
        }
        addProcedural(part, color, node, triangles, minimum, size, aspect) {
            const index = this.proceduralParts++;
            const offset = (index & 65535) * 6;
            if (!offset) this.proceduralBoxes.push(new Float64Array(blockObjects * 6));
            const box = this.proceduralBoxes[index >>> 16];
            for (let axis = 0; axis < 3; axis++) {
                box[offset + axis] = minimum[axis];
                box[offset + axis + 3] = minimum[axis] + size[axis];
            }
            this.addReference(part, color, node, triangles, index, 0, 0x80000000, aspect);
        }
        proceduralBox(index) {
            const offset = (index & 65535) * 6;
            return this.proceduralBoxes[index >>> 16].subarray(offset, offset + 6);
        }
        geometryParts(index, visit) {
            if (!this.geometryRows || index >= this.count) return;
            const start = this.chunks[index >>> 16].geometryStart[index & 65535];
            const end = index + 1 === this.count ? this.geometryCount : this.chunks[(index + 1) >>> 16].geometryStart[(index + 1) & 65535];
            for (let i=start;i<end;i++){
                const block=i>>>16, slot=i&65535;
                visit(this.geometryRows[block],slot*7,this.geometryAspects.get(block)?.[slot]??0);
            }
        }
        info(index) {
            const chunk = this.chunks[index >>> 16];
            const slot = index & 65535;
            if (!Number.isInteger(index) || index < 0 || index >= this.count) fail("Objeto fuera del catálogo.");
            const id = slot * 4;
            const view = new DataView(new ArrayBuffer(16));
            for (let i = 0; i < 4; i++) view.setUint32(i * 4, chunk.uid[id + i], true);
            const hex = (n, width) => n.toString(16).padStart(width, "0");
            const uid = [hex(view.getUint32(0, true), 8), hex(view.getUint16(4, true), 4),
                hex(view.getUint16(6, true), 4), hex(view.getUint16(8), 4),
                hex(view.getUint32(10), 8) + hex(view.getUint16(14), 4)].join("-");
            return { uid, parts: chunk.parts[slot], triangles: chunk.triangles[slot], flags: chunk.flags[slot],
                bounds: Array.from(chunk.bounds.subarray(slot * 6, slot * 6 + 6)) };
        }
        sample(limit, includeGeometry = false) {
            const result = new Catalog(includeGeometry && !!this.geometryRows);
            if (result.geometryRows) result.aspects = new Map(this.aspects);
            const stride = Math.max(1, Math.ceil(this.count / limit));
            for (let i = 0; i < this.count; i += stride) {
                const chunk = this.chunks[i >>> 16];
                const slot = i & 65535;
                result.add(chunk.bounds.subarray(slot * 6, slot * 6 + 6), chunk.uid.subarray(slot * 4, slot * 4 + 4),
                    chunk.parts[slot], chunk.triangles[slot], chunk.flags[slot]);
                if (result.geometryRows) this.geometryParts(i, (row, at, aspect) => {
                    if (row[at+6] >>> 31) {
                        const bounds = this.proceduralBox(row[at+4]);
                        const size = [bounds[3]-bounds[0],bounds[4]-bounds[1],bounds[5]-bounds[2]];
                        result.addProcedural(row[at],row[at+1],row[at+2],row[at+3],bounds,size,aspect);
                    } else result.addReference(row[at],row[at+1],row[at+2],row[at+3],row[at+4],row[at+5],row[at+6],aspect);
                });
            }
            return result;
        }
    }

    class OctreeParser {
        constructor(catalog) {
            this.catalog = catalog;
            this.carry = new Uint8Array(0);
            this.waiting = 0;
            this.bounds = new Float64Array(6);
            this.minimum = new Float64Array(3);
            this.size = new Float64Array(3);
            this.uid = new Uint32Array(4);
            this.partIds = new Set();
            this.firstPartId = -1;
            this.partCount = 0;
            this.objectFlags = 0;
            this.nodes = catalog.geometryRows ? new Uint32Array(32) : null;
            this.counts = catalog.geometryRows ? new Uint32Array(32) : null;
            this.proceduralNode = new Uint32Array(1);
        }
        box(message) {
            let used = 0;
            this.minimum.fill(0);
            this.size.fill(0);
            while (message.p < message.end) {
                const key = message.key();
                const field = key >>> 3;
                if (field === 1 || field === 2) {
                    if ((key & 7) !== 2 || used & (1 << field)) fail("Límites inválidos en octree.");
                    used |= 1 << field;
                    readPoint(message.child(), field === 1 ? this.minimum : this.size);
                } else message.skip(key & 7);
            }
            for (let axis = 0; axis < 3; axis++) {
                const lo = this.minimum[axis];
                const hi = lo + this.size[axis];
                if (this.size[axis] < 0 || !Number.isFinite(hi)) fail("Dimensión inválida en octree.");
                this.bounds[axis] = Math.min(this.bounds[axis], lo);
                this.bounds[axis + 3] = Math.max(this.bounds[axis + 3], hi);
            }
        }
        part(message) {
            let box = false;
            let partId = 0;
            let hasPartId = false;
            let flags = 0;
            let triangles = 0;
            let color = 0, aspect=0;
            let coarsest = -1, finest = -1;
            while (message.p < message.end) {
                const key = message.key();
                const field = key >>> 3;
                if (field === 1) {
                    if ((key & 7) !== 0 || hasPartId) fail("Identificador de parte inválido.");
                    hasPartId = true;
                    partId = message.varint();
                } else if (field === 2) {
                    if ((key & 7) !== 2 || box) fail("Parte con límites inválidos.");
                    box = true;
                    this.box(message.child());
                } else if (key === 24 && this.nodes) {
                    aspect=message.varint();
                } else if (field === 4 && this.nodes) {
                    if ((key & 7) !== 2) fail("Color inválido en octree.");
                    color = readColor(message.child());
                } else if (field === 20 || field === 21) {
                    if ((key & 7) !== 2 || flags) fail("Referencia de geometría inválida.");
                    flags = field === 20 ? 1 : 2;
                    if (flags === 1 && this.nodes) {
                        const levels = coarsestTriangles(message.child(), this.nodes, this.counts);
                        if (levels >= 0) {
                            coarsest = levels & 31;
                            finest = levels >>> 5;
                            triangles = this.counts[coarsest];
                        }
                    } else {
                        this.proceduralNode[0] = 0;
                        triangles = coarsestTriangles(message.child(), null, null,
                            flags === 2 && this.nodes ? this.proceduralNode : null);
                    }
                } else message.skip(key & 7);
            }
            if (!box || partId > 0x7fffffff || partId===this.firstPartId || this.partCount>1&&this.partIds.has(partId))
                fail("Parte incompleta o duplicada.");
            if(this.partCount++===0)this.firstPartId=partId;
            else this.partIds.add(partId);
            if (coarsest >= 0) {
                const ceiling = Math.max(triangles, Math.min(8192, Math.max(256, triangles * 8)));
                let base = coarsest;
                for (let level = coarsest - 1; level >= finest; level--) {
                    if (this.counts[level] > ceiling) break;
                    if (this.counts[level] > this.counts[base]) base = level;
                }
                this.catalog.addReference(partId, color, this.nodes[base], this.counts[base],
                    this.nodes[finest], this.counts[finest], base | finest << 8, aspect);
            } else if (flags === 2 && this.nodes) {
                this.catalog.addProcedural(partId, color, this.proceduralNode[0], triangles, this.minimum, this.size, aspect);
            }
            this.objectFlags|=flags;
            return triangles;
        }
        object(data, start, end) {
            const geometryStart = this.catalog.geometryCount;
            this.bounds.fill(Infinity, 0, 3);
            this.bounds.fill(-Infinity, 3);
            this.uid.fill(0);
            if(this.partCount>1)this.partIds.clear();
            this.partCount=this.objectFlags=0;
            this.firstPartId=-1;
            const message = new Message(data, start, end);
            let triangles = 0;
            let identified = false;
            while (message.p < end) {
                const key = message.key();
                const field = key >>> 3;
                if (field === 1) {
                    if ((key & 7) !== 2 || identified) fail("El objeto tiene un UID inválido.");
                    identified = true;
                    readUid(message.child(), this.uid);
                } else if (field === 2) {
                    if ((key & 7) !== 2 || this.partCount === 2_000_000) fail("Partes del objeto fuera de límite.");
                    triangles += this.part(message.child());
                } else message.skip(key & 7);
            }
            if (!identified || !this.partCount) fail("Objeto sin UID o sin partes en octree.");
            this.catalog.add(this.bounds, this.uid, this.partCount, triangles, this.objectFlags, geometryStart);
        }
        feed(chunk) {
            let bytes = chunk;
            if (this.waiting) {
                const needed = this.waiting + chunk.length;
                if (this.carry.length < needed) {
                    const next = new Uint8Array(Math.max(needed, this.carry.length * 2));
                    next.set(this.carry.subarray(0, this.waiting));
                    this.carry = next;
                }
                this.carry.set(chunk, this.waiting);
                bytes = this.carry.subarray(0, needed);
            }
            const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
            let p = 0;
            while (p < bytes.length) {
                const start = p;
                const key = readHeaderVarint(bytes, p);
                if (key === null) break;
                p = key.end;
                const field = key.value >>> 3;
                const wire = key.value & 7;
                let length;
                if (!field) fail("Campo principal inválido en octree.");
                if (wire === 2) {
                    const size = readHeaderVarint(bytes, p);
                    if (size === null) { p = start; break; }
                    p = size.end;
                    length = size.value;
                    if (length > maxRecord) fail("Un registro supera 16 MiB.");
                } else if (wire === 1 || wire === 5) {
                    length = wire === 1 ? 8 : 4;
                } else if (wire === 0) {
                    let end = p;
                    while (end < bytes.length && end - p < 10 && (bytes[end] & 128)) end++;
                    if (end - p === 10 || (end - p === 9 && end < bytes.length && bytes[end] > 1)) fail("Entero principal inválido.");
                    if (end === bytes.length) { p = start; break; }
                    length = end - p + 1;
                } else fail("Tipo de campo principal sin soporte en octree.");
                if (length > bytes.length - p) { p = start; break; }
                if (field === 3) {
                    if (wire !== 2) fail("Objeto principal sin longitud.");
                    this.object(data, p, p + length);
                } else if(field===4 && wire===2){
                    const row=new Message(data,p,p+length);
                    let id=0,name;
                    while(row.p<row.end){
                        const tag=row.key();
                        if(tag===8)id=row.varint();
                        else if(tag===18){
                            const value=row.child();
                            if(value.end-value.p<=4096)name=new TextDecoder().decode(new Uint8Array(data.buffer,data.byteOffset+value.p,value.end-value.p));
                        }else row.skip(tag&7);
                    }
                    if(name && this.catalog.aspects.size<4096)this.catalog.aspects.set(id,name);
                }
                p += length;
            }
            this.waiting = bytes.length - p;
            if (!this.waiting) return;
            if (this.carry.length < this.waiting) this.carry = new Uint8Array(this.waiting);
            this.carry.set(bytes.subarray(p));
        }
        finish() {
            if (this.waiting || !this.catalog.count) fail("El índice está vacío o termina con un registro incompleto.");
        }
    }

    function readHeaderVarint(bytes, start) {
        let value = 0;
        for (let p = start; p < start + 5; p++) {
            if (p === bytes.length) return null;
            const byte = bytes[p];
            value += (byte & 127) * 2 ** ((p - start) * 7);
            if (!(byte & 128)) {
                if (value > 0xffffffff) fail("Cabecera protobuf fuera de rango.");
                return { value, end: p + 1 };
            }
        }
        return fail("Cabecera protobuf inválida.");
    }

    function readUid(message, uid) {
        let used = 0;
        while (message.p < message.end) {
            const key = message.key(), field = key >>> 3;
            if (field > 2) { message.skip(key & 7); continue; }
            if ((key & 7) !== 1 || used & (1 << field)) fail("UID inválido.");
            used |= 1 << field;
            const at = message.take(8);
            uid[(field - 1) * 2] = message.data.getUint32(at, true);
            uid[field * 2 - 1] = message.data.getUint32(at + 4, true);
        }
    }

    function readColor(message) {
        let color = 0;
        while (message.p < message.end) {
            const key = message.key();
            const field = key >>> 3;
            if (field > 4) { message.skip(key & 7); continue; }
            if (key & 7) fail("Canal de color inválido.");
            const value = message.varint();
            if (value > 255) fail("Canal de color fuera de rango.");
            color |= value << ((field - 1) * 8);
        }
        return color >>> 0;
    }

    function coarsestTriangles(message, nodes, counts, proceduralNode) {
        let triangles = 0;
        let levels = 0;
        let coarsest = -1;
        let finest = -1;
        while (message.p < message.end) {
            const key = message.key();
            if (key >>> 3 === 10) {
                if ((key & 7) !== 2 || ++levels > 32) fail("Referencia LOD fuera de límite.");
                const reference = message.child();
                let count = null;
                let node = 0;
                while (reference.p < reference.end) {
                    const tag = reference.key();
                    if (tag >>> 3 === 1) {
                        if ((tag & 7) !== 0 || count !== null) fail("Conteo de triángulos inválido.");
                        count = reference.varint();
                        if (count > 0x7fffffff) fail("Conteo de triángulos fuera de rango.");
                    } else if (nodes && tag === 16) {
                        node = reference.varint();
                        if (node > 0x7fffffff) fail("Identificador de nodo fuera de rango.");
                    } else reference.skip(tag & 7);
                }
                if(nodes)counts[levels-1]=count??0;
                if (count) {
                    triangles = count;
                    coarsest = levels - 1;
                    if (nodes) {
                        nodes[coarsest] = node;
                        if(finest<0)finest=coarsest;
                    }
                }
            } else if (proceduralNode && key === 88) {
                const node = message.varint();
                if (node > 0x7fffffff) fail("Identificador procedural fuera de rango.");
                proceduralNode[0] = node;
            } else message.skip(key & 7);
        }
        return nodes ? (coarsest<0?-1:coarsest|(finest<<5)) : triangles;
    }

    async function readModel(stream, { progress = () => {}, preview = () => {}, retainGeometry = false, extendedPreview = false } = {}) {
        const catalog = new Catalog(retainGeometry);
        const parser = new OctreeParser(catalog);
        let nextPreview = 24000;
        let parseMs = 0, previewMs=0;
        const startRead=performance.now();
        const stats = await decodeFrame(stream, (chunk, consumed, decoded, blocks) => {
            const start = performance.now();
            parser.feed(chunk);
            parseMs += performance.now() - start;
            if (catalog.count >= nextPreview) {
                const continued=nextPreview!==24000;
                nextPreview=extendedPreview&&!continued?128000:Infinity;
                const start=performance.now();
                preview(catalog.sample(2600),catalog.count,retainGeometry?catalog:null,continued);
                previewMs+=performance.now()-start;
            }
            if (blocks % 16 === 0) progress({ consumed, decoded, objects: catalog.count });
        },maxDecoded,extendedPreview);
        parser.finish();
        return { catalog, stats: { ...stats, parseMs, previewMs, decodeMs:Math.max(0,performance.now()-startRead-stats.waitMs-parseMs-previewMs) } };
    }

    return { Catalog, OctreeParser, Message, readUid, readPoint, XxHash32, checksum, decodeFrame, readModel };
}

if (typeof module === "object" && module.exports) module.exports = createModelCore;
