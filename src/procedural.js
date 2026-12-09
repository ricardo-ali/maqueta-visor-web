function createProceduralReader(model, meshes, rays, expansion = 4) {
    const tau = Math.PI * 2;
    const tolerance = 1e-5;
    const partFaces = 36_000;
    const circleCache = new Map();
    const qualityLimits = [12, 16, 24, 32, 48].map(q => [q, .18 / (1 - Math.cos(Math.PI / q))]);
    const MiB = 1024 * 1024;
    const baseCache = { entries: new Map(), bytes: 0, limit: 32 * MiB };
    const detailCache = { entries: new Map(), bytes: 0, limit: Math.max(8, expansion * 6) * MiB };
    const { Message, readPoint, readUid } = model;
    const invalid = message => { throw new Error(message); };
    let surfaceDb;
    const diskBudget=768*1024, diskCount=192;

    function database(){
        if(!globalThis.indexedDB)return Promise.resolve(null);
        return surfaceDb??=new Promise(resolve=>{
            const request=indexedDB.open("PlantaMinimaSurfaces1",1);
            request.onupgradeneeded=()=>request.result.createObjectStore("nodes",{keyPath:"key"}).createIndex("used","used");
            request.onsuccess=()=>resolve(request.result);
            request.onerror=request.onblocked=()=>resolve(null);
        });
    }

    async function attachPersistent(node,prefix,path){
        if(!node.stamp||!prefix)return;
        node.diskKey=prefix+path+"|"+node.stamp;
        const db=await database();
        if(!db)return;
        const loaded=await new Promise(resolve=>{
            const request=db.transaction("nodes").objectStore("nodes").get(node.diskKey);
            request.onsuccess=()=>resolve(request.result?.surfaces);
            request.onerror=()=>resolve(null);
        });
        if(!Array.isArray(loaded))return;
        let bytes=0;
        for(const [id,entry] of loaded){
            const record=node.records.get(id), {vertices,normals,indices,scale}=entry;
            if(!record||!(vertices instanceof Float64Array)||!(normals instanceof Float32Array)||!(indices instanceof Uint32Array)||
                normals.length!==vertices.length||!Number.isFinite(scale)||scale<=0||
                indices.some(index=>index*3>=vertices.length))continue;
            const size=vertices.byteLength+normals.byteLength+indices.byteLength;
            if((bytes+=size)>diskBudget)break;
            remember(detailCache,record,{...entry,bytes:size,persistent:true});
        }
    }

    async function saveSurfaces(key,surfaces){
        const db=await database();
        if(!db)return;
        const store=db.transaction("nodes","readwrite").objectStore("nodes");
        const read=store.get(key);
        read.onsuccess=()=>{
            const merged=new Map(read.result?.surfaces??[]);
            for(const [id,surface] of surfaces){merged.delete(id);merged.set(id,surface);}
            let size=0;
            const kept=[];
            for(const [id,surface] of [...merged].reverse()){
                size+=surface.bytes;
                if(size>diskBudget)break;
                kept.push([id,surface]);
            }
            store.put({key,surfaces:kept.reverse(),used:Date.now()});
            const count=store.count();
            count.onsuccess=()=>{
                let remove=count.result-diskCount;
                if(remove<=0)return;
                const cursor=store.index("used").openCursor();
                cursor.onsuccess=()=>{if(cursor.result&&remove-->0){cursor.result.delete();cursor.result.continue();}};
            };
        };
    }

    async function clearPersistent(prefix){
        const db=await database();
        if(!db||!prefix)return;
        db.transaction("nodes","readwrite").objectStore("nodes").delete(IDBKeyRange.bound(prefix,prefix+"\uffff"));
    }

    async function readNode(file) {
        const decoded = await meshes.decodeNode(file);
        const { data } = decoded;
        const root = new Message(data, 0, data.byteLength);
        const records = new Map();
        const uid = new Uint32Array(4);
        while (root.p < root.end) {
            const tag = root.key();
            if (tag !== 10) { root.skip(tag & 7); continue; }
            const part = root.child();
            const start = part.p;
            let partId = 0, identified = false;
            uid.fill(0);
            while (part.p < part.end) {
                const field = part.key();
                if (field === 10) { readUid(part.child(), uid); identified = true; }
                else if (field === 16) partId = part.varint();
                else part.skip(field & 7);
            }
            if (!identified) invalid("Parte procedural sin UID.");
            const key = meshes.key(uid[0], uid[1], uid[2], uid[3], partId);
            if (records.has(key)) invalid("Parte procedural duplicada.");
            records.set(key, { start, end: part.end });
        }
        return { ...decoded, records };
    }

    function readCommand(message) {
        const rotation = [0, 0, 0], position = [0, 0, 0], points = [];
        const values = new Float64Array(5);
        let kind = 0;
        while (message.p < message.end) {
            const key = message.key(), field = key >>> 3;
            if (key === 18) readPoint(message.child(), rotation);
            else if (key === 26) readPoint(message.child(), position);
            else if (field >= 20 && (key & 7) === 2) {
                if (kind) invalid("Comando procedural con más de una forma.");
                kind = field;
                const shape = message.child();
                while (shape.p < shape.end) {
                    const tag = shape.key(), param = (tag >>> 3) - 111, wire = tag & 7;
                    if (param >= 0 && param < values.length && (wire === 1 || wire === 0)) {
                        const value = wire ? shape.data.getFloat64(shape.take(8), true) : shape.varint();
                        if (!Number.isFinite(value)) invalid("Parámetro procedural no finito.");
                        values[param] = value;
                    } else if (wire === 2) {
                        if (points.length === 1024) invalid("El perfil supera 1.024 puntos.");
                        const point = [0, 0, 0];
                        readPoint(shape.child(), point);
                        points.push(point);
                    } else shape.skip(wire);
                }
            } else message.skip(key & 7);
        }
        return { kind, rotation, position, values, points };
    }

    function circle(segments, sweep) {
        const full = sweep === tau;
        if (full && circleCache.has(segments)) return circleCache.get(segments);
        const n = segments + Number(!full);
        const cos = new Float64Array(n), sin = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const angle = sweep * i / segments;
            cos[i] = Math.cos(angle);
            sin[i] = Math.sin(angle);
        }
        const ring = { n, cos, sin, full };
        if (full) circleCache.set(segments, ring);
        return ring;
    }

    const sweepTables=new Map();
    function sweepTable(from,to,steps) {
        const key=from+":"+to+":"+steps, known=sweepTables.get(key);
        if(known)return known;
        const sin=new Float64Array(steps+1),cos=new Float64Array(steps+1);
        for(let i=0;i<=steps;i++){
            const angle=from+(to-from)*i/steps;
            sin[i]=Math.sin(angle);cos[i]=Math.cos(angle);
        }
        if(sweepTables.size>=64)sweepTables.delete(sweepTables.keys().next().value);
        const table={sin,cos};sweepTables.set(key,table);return table;
    }

    function rotationXYZ([x, y, z]) {
        const a = Math.cos(x), b = Math.sin(x), c = Math.cos(y), d = Math.sin(y);
        const e = Math.cos(z), f = Math.sin(z);
        return [c * e, b * d * e - a * f, a * d * e + b * f,
            c * f, b * d * f + a * e, a * d * f - b * e,
            -d, b * c, a * c];
    }

    function triangulate(points) {
        const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        const ids = points.map((_, i) => i);
        const n = ids.length;
        let area = 0;
        for (let i = 1; i + 1 < n; i++) area += cross(points[0], points[i], points[i + 1]);
        if (Math.abs(area) < 1e-16) invalid("Contorno de extrusión sin área.");
        const sign = Math.sign(area), faces = [];
        while (ids.length > 2) {
            let found = false;
            for (let j = 0; j < ids.length; j++) {
                const a = ids[(j + ids.length - 1) % ids.length], b = ids[j], c = ids[(j + 1) % ids.length];
                const u = points[a], v = points[b], w = points[c];
                const turn = sign * cross(u, v, w);
                if (turn < -1e-16) continue;
                if (turn > 1e-16) {
                    if (ids.some(i => i !== a && i !== b && i !== c && sign * cross(u, v, points[i]) >= -1e-16 &&
                        sign * cross(v, w, points[i]) >= -1e-16 && sign * cross(w, u, points[i]) >= -1e-16)) continue;
                    faces.push(a, b, c);
                }
                ids.splice(j, 1);
                found = true;
                break;
            }
            if (!found) invalid("Contorno de extrusión no triangulable.");
        }
        return faces;
    }

    function quality(radiusPixels, near) {
        const floor = near && radiusPixels >= 8 ? 32 : near && radiusPixels >= 3 ? 24 : 12;
        for (const [segments, limit] of qualityLimits) if (radiusPixels <= limit) return Math.max(segments,floor);
        return 64;
    }

    function commandsOf(data,record) {
        const message=new Message(data,record.start,record.end), commands=[];
        while(message.p<message.end) {
            const key=message.key();
            if(key===26) commands.push(readCommand(message.child()));
            else message.skip(key&7);
        }
        return commands;
    }

    function sourceTriangleCount(command,q) {
        const {kind,values:[a,,c],points}=command;
        if (kind===31||kind===32) return q*4;
        if (kind===41&&c===1&&Math.abs(a-tau)<tolerance) return 2*q*(points.length-1);
        if (kind===44) return 2*q*(Math.max(1,Math.round(q*a/tau*1.5))+1);
        if (kind===49) return 6*Math.max(0,points.length-1);
        return -1;
    }

    function sourceQualities(commands,expected) {
        const predict=qualities=>{
            let count=0;
            for(let i=0;i<commands.length;i++){
                const part=sourceTriangleCount(commands[i],qualities[i]);
                if(part<0)return -1;
                count+=part;
            }
            return count;
        };
        const variants=[];
        if(expected>0){
            const uniform=new Array(commands.length);
            for(let q=3;q<=128;q++){
                const count=predict(uniform.fill(q));
                if(count<0 || count>expected)break;
                if(count===expected && q!==32){variants.push(q);break;}
                if(count===expected)break;
            }
            const mixed=commands.map(({kind,values:[a,b,c],points})=>{
                const size=kind===31?Math.max(a,b):kind===32?a:kind===44?c:
                    kind===41 ? points.reduce((max,[,r])=>Math.max(max,2*Math.abs(r)),0):0;
                if (kind===49) return 3;
                const levels=[6,12,24,32,48,64,72,96];
                const index=[.001,.02,.06,.15,.4,1.5,3,10].findLastIndex(limit=>size>=limit);
                return levels[index]??0;
            });
            if (mixed.every(q=>q>=3)&&predict(mixed)===expected)variants.push(mixed);
        }
        return variants;
    }

    function buildPart(commands, pixelsPerUnit, fixedQuality, near) {
        const vertices = [], indices = [], normals = [];
        function appendShape(command, sourceQuality) {
            const { kind, position, rotation, values: [a, b, c, d, e], points } = command;
            const m = rotationXYZ(rotation);
            const vertex = (x, y, z, nx=0, ny=0, nz=0) => {
                const i = vertices.length / 3;
                vertices.push(position[0] + m[0] * x + m[1] * y + m[2] * z,
                    position[1] + m[3] * x + m[4] * y + m[5] * z,
                    position[2] + m[6] * x + m[7] * y + m[8] * z);
                normals.push(m[0]*nx+m[1]*ny+m[2]*nz,m[3]*nx+m[4]*ny+m[5]*nz,m[6]*nx+m[7]*ny+m[8]*nz);
                return i;
            };
            function room(faces) {
                if (indices.length / 3 + faces > partFaces) invalid("Parte procedural superior al presupuesto de triángulos.");
            }
            function grid(rows, cols, close, point) {
                room(2 * (rows - 1) * (cols - Number(!close)));
                const base = vertices.length / 3;
                for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) point(i, j);
                for (let i = 0; i + 1 < rows; i++) for (let j = 0; j < cols - Number(!close); j++) {
                    const u = base + i * cols, k = (j + 1) % cols;
                    indices.push(u + j, u + cols + j, u + cols + k, u + j, u + cols + k, u + k);
                }
                return base;
            }
            function cap(start, n, reverse, faces) {
                room(faces ? faces.length / 3 : n - 2);
                const base = vertices.length / 3;
                for (let i = start * 3, end = (start + n) * 3; i < end; i += 3) {
                    vertices.push(vertices[i], vertices[i + 1], vertices[i + 2]);
                    normals.push(0,0,0);
                }
                if (faces) for (let i = 0; i < faces.length; i += 3) {
                    indices.push(base + faces[i], base + faces[i + (reverse ? 2 : 1)], base + faces[i + (reverse ? 1 : 2)]);
                } else for (let i = 1; i + 1 < n; i++) {
                    indices.push(base, base + i + Number(reverse), base + i + Number(!reverse));
                }
            }
            const sweep = value => {
                if (value <= 0 || value > tau + tolerance) invalid("Barrido procedural fuera de rango.");
                return Math.abs(value - tau) <= tolerance ? tau : value;
            };
            if (kind === 31 || kind === 32 || kind === 41) {
                if (kind === 41 && (c > 1 || points.length < 2)) invalid("Perfil de revolución sin soporte.");
                const revolved = kind === 41;
                const axial = revolved ? points : [[0, a / 2], [kind === 32 ? b : c, (kind === 32 ? a : b) / 2]];
                let radius = 0;
                for (const [, r] of axial) radius = Math.max(radius, Math.abs(r));
                const q = sourceQuality || quality(radius * pixelsPerUnit,near);
                const ring = circle(q, revolved ? sweep(a) : tau);
                const slope=axis=> {
                    const dx=(axial[axis+1][0]-axial[axis][0])*(revolved?-1:1);
                    const dr=axial[axis+1][1]-axial[axis][1], length=Math.hypot(dx,dr)||1;
                    return [-dr*Math.sign(dx||1)/length,Math.abs(dx)/length];
                };
                const slopes=Array.from({length:axial.length-1},(_,i)=>slope(i));
                function emitProfile(first,last) {
                    return grid(last-first+1,ring.n,ring.full,(row,j)=>{
                        const i=first+row, [x,r]=axial[i];
                        const before=slopes[i>first?i-1:i], after=slopes[i<last?i:i-1];
                        const nx=(before[0]+after[0])*.5, radial=(before[1]+after[1])*.5;
                        if (revolved) vertex(-x,-r*ring.sin[j],r*ring.cos[j],nx,-radial*ring.sin[j],radial*ring.cos[j]);
                        else vertex(x,r*ring.cos[j],r*ring.sin[j],nx,radial*ring.cos[j],radial*ring.sin[j]);
                    });
                }
                let start=0;
                for(let i=1;i<slopes.length;i++){
                    const [x,r]=slopes[i-1], [nextX,nextR]=slopes[i];
                    if(x*nextX+r*nextR<Math.SQRT1_2){emitProfile(start,i);start=i;}
                }
                const base=emitProfile(start,axial.length-1);
                if (!revolved) { cap(base,q,false);cap(base+q,q,true); }
            } else if (kind === 44) {
                const angle = sweep(a);
                if (!(d > 0 && b > 0 && c > 0)) invalid("Dimensiones de codo inválidas.");
                const q = sourceQuality || quality(b * .5 * Math.max(1, d) * pixelsPerUnit,near);
                const ring = circle(q, tau);
                const sweepQuality = sourceQuality || quality((c + b * .5) * pixelsPerUnit,near);
                const steps = Math.max(1, Math.round(angle / tau * sweepQuality * 1.5));
                const {sin,cos}=sweepTable(0,angle,steps);
                const base = grid(steps + 1, q, true, (i, j) => {
                    const r = c + b * .5 * ring.cos[j];
                    const radial=d*ring.cos[j];
                    vertex(r * sin[i], c - r * cos[i], b * .5 * d * ring.sin[j],radial*sin[i],-radial*cos[i],ring.sin[j]);
                });
                if (angle !== tau) { cap(base, q, false); cap(base + steps * q, q, true); }
            } else if (kind === 42 || kind === 43) {
                const sphere = kind === 42;
                const lo = sphere ? -Math.PI / 2 : Math.max(a, -Math.PI / 2);
                const hi = sphere ? Math.PI / 2 : Math.min(b, Math.PI / 2);
                const r = sphere ? a / 2 : e, radius = sphere ? a / 2 : d / 2;
                if (!(hi > lo && r > 0 && radius > 0) || (!sphere && (a < lo - tolerance || b > hi + tolerance))) {
                    invalid("Segmento esférico fuera de rango.");
                }
                const q = sourceQuality || quality(Math.max(r, radius) * pixelsPerUnit,near);
                const ring = circle(q, sphere ? tau : sweep(c));
                const steps = sphere ? Math.max(16,Math.ceil(q/2)) : Math.max(2, Math.ceil((hi - lo) / tau * q));
                const {sin:sine,cos:cosine}=sweepTable(lo,hi,steps);
                grid(steps + 1, ring.n, ring.full,
                    (i, j) => vertex(r*sine[i],-radius*cosine[i]*ring.sin[j],radius*cosine[i]*ring.cos[j],
                        sine[i]*radius,-cosine[i]*ring.sin[j]*r,cosine[i]*ring.cos[j]*r));
            } else if (kind === 36) {
                if (c > 1 || points.length < 3) invalid("Perfil de extrusión sin soporte.");
                const contour = points.filter(([y, z], i) => !i || y !== points[i - 1][0] || z !== points[i - 1][1]);
                if (contour.length > 1 && contour[0][0] === contour.at(-1)[0] && contour[0][1] === contour.at(-1)[1]) contour.pop();
                if (contour.length < 3 || contour.length > 256) invalid("Contorno de extrusión fuera de rango.");
                const faces = triangulate(contour), n = contour.length;
                room(n * 2);
                // Independent side vertices retain the sharp edges of a profile.
                for (let i = 0; i < n; i++) {
                    const [y, z] = contour[i], [nextY, nextZ] = contour[(i + 1) % n];
                    const v = vertex(0, y, z);
                    vertex(a, y, z); vertex(a, nextY, nextZ); vertex(0, nextY, nextZ);
                    indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
                }
                room(faces.length * 2 / 3);
                for (const x of [0, a]) {
                    const base = vertices.length / 3;
                    for (const [y, z] of contour) vertex(x, y, z);
                    for (let i = 0; i < faces.length; i += 3) {
                        indices.push(base + faces[i], base + faces[i + (x ? 2 : 1)], base + faces[i + (x ? 1 : 2)]);
                    }
                }
            } else if (kind === 49) {
                const ring = circle(3, tau);
                for (let i = 1; i < points.length; i++) {
                    const [x, y, z] = points[i - 1], next = points[i];
                    const dx = next[0] - x, dy = next[1] - y, dz = next[2] - z;
                    const length = Math.hypot(dx, dy, dz);
                    if (length <= 1e-12) continue;
                    const m = rotationXYZ([0, -Math.asin(Math.max(-1, Math.min(1, dz / length))), Math.atan2(dy, dx)]);
                    const base = grid(2, 3, true, (end, j) => {
                        const u = length * end, v = -.005 * ring.cos[j], w = .005 * ring.sin[j];
                        vertex(x + m[0] * u + m[1] * v + m[2] * w,
                            y + m[3] * u + m[4] * v + m[5] * w, z + m[6] * u + m[7] * v + m[8] * w);
                    });
                    cap(base, 3, false); cap(base + 3, 3, true);
                }
            } else invalid(`Forma procedural sin soporte (${kind}).`);
        }
        for(let i=0;i<commands.length;i++) appendShape(commands[i],Array.isArray(fixedQuality)?fixedQuality[i]:fixedQuality);
        if (!indices.length) invalid("Parte procedural sin superficie.");
        return { vertices, indices, normals };
    }

    function fits(vertices, bounds) {
        for (let i = 0; i < vertices.length; i += 3) for (let axis = 0; axis < 3; axis++) {
            const value = vertices[i + axis];
            if (!Number.isFinite(value) || value < bounds[axis] - .0011 || value > bounds[axis + 3] + .0011) return false;
        }
        return true;
    }

    function remove(cache, record) {
        const value = cache.entries.get(record);
        if (!value) return;
        cache.bytes -= value.bytes;
        cache.entries.delete(record);
    }

    function remember(cache, record, entry) {
        // Keep one copy. Only another base surface can displace a base entry.
        if (cache === detailCache && baseCache.entries.get(record) === entry) return;
        remove(baseCache, record);
        remove(detailCache, record);
        if (entry.bytes > cache.limit) return;
        while (cache.bytes + entry.bytes > cache.limit) remove(cache, cache.entries.keys().next().value);
        cache.entries.set(record, entry);
        cache.bytes += entry.bytes;
    }

    function finishNormals(vertices,indices,normals) {
        const analytic=new Uint8Array(vertices.length/3);
        for(let i=0;i<analytic.length;i++)analytic[i]=Number(!!(normals[i*3]||normals[i*3+1]||normals[i*3+2]));
        for (let i = 0; i < indices.length; i += 3) {
            const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
            const af=analytic[a/3],bf=analytic[b/3],cf=analytic[c/3];
            if(af&&bf&&cf)continue;
            const x = vertices[b] - vertices[a], y = vertices[b + 1] - vertices[a + 1], z = vertices[b + 2] - vertices[a + 2];
            const u = vertices[c] - vertices[a], v = vertices[c + 1] - vertices[a + 1], w = vertices[c + 2] - vertices[a + 2];
            const nx = y * w - z * v, ny = z * u - x * w, nz = x * v - y * u;
            if(!af){normals[a]+=nx;normals[a+1]+=ny;normals[a+2]+=nz;}
            if(!bf){normals[b]+=nx;normals[b+1]+=ny;normals[b+2]+=nz;}
            if(!cf){normals[c]+=nx;normals[c+1]+=ny;normals[c+2]+=nz;}
        }
        for (let i = 0; i < normals.length; i += 3) {
            const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
            if (!length) continue;
            normals[i] /= length; normals[i + 1] /= length; normals[i + 2] /= length;
        }
        return Float32Array.from(normals);
    }

    function rebuild(node,record,part,scale) {
        const commands=commandsOf(node.data,record);
        let geometry;
        for(const quality of [undefined,32]){
            try{
                const trial=buildPart(commands,scale,quality,part.near);
                if(fits(trial.vertices,part.bounds)){geometry=trial;break;}
            }catch(error){if(quality===32&&!part.sourceTriangles)throw error;}
        }
        if(!geometry)for(const quality of sourceQualities(commands,part.sourceTriangles)){
            try{
                const trial=buildPart(commands,scale,quality,part.near);
                if(fits(trial.vertices,part.bounds)){geometry=trial;break;}
            }catch { /* The independently checked source alternative is optional. */ }
        }
        if(!geometry)invalid("La forma no coincide con su referencia o sale de los límites de su parte.");
        const {vertices,indices,normals}=geometry;
        return {scale, near:!!part.near, vertices:Float64Array.from(vertices), indices:Uint32Array.from(indices),
            normals:finishNormals(vertices,indices,normals),bytes:vertices.length*12+indices.length*4};
    }

    function pack(node, group, scene) {
        const entries = [];
        let vertexCount = 0, indexCount = 0, omitted = 0, reused = 0, lastError = "", rejectedPart;
        const saved=[];
        let savedBytes=0;
        const deferred = new Map();
        const faceLimit = group.triangleLimit;
        // Round upward so a nearby camera can reuse the surface at equal or finer quality.
        const ordered = [...group.parts].sort(([, a], [, b]) => (b.color >>> 24) - (a.color >>> 24));
        for (const [id, part] of ordered) {
            const { color } = part;
            const scale = 2 ** (Math.ceil(Math.log2(part.scale ?? scene.pixelsPerUnit) * 2) / 2);
            if (indexCount >= faceLimit * 3) { deferred.set(id, part); continue; }
            const record = node.records.get(id);
            if (!record) { omitted++; continue; }
            const remaining = faceLimit * 3 - indexCount;
            if (record.sizedAt === scale && record.sizedNear === !!part.near && record.indexCount > remaining) { deferred.set(id, part); continue; }
            try {
                const base=baseCache.entries.get(record), detail=detailCache.entries.get(record);
                const adequate=entry=>entry&&(!entry.persistent||fits(entry.vertices,part.bounds))&&
                    (entry.scale===scale&&entry.near===!!part.near||entry.scale>=scale&&(!part.near||entry.near)&&entry.indices.length<=remaining);
                const cached=adequate(base)?base:adequate(detail)?detail:null;
                const geometry=cached??rebuild(node,record,part,scale);
                record.sizedAt = geometry.scale;
                record.sizedNear = geometry.near;
                record.indexCount = geometry.indices.length;
                if (record.indexCount > remaining) {
                    if (geometry !== cached) remember(detailCache, record, geometry);
                    deferred.set(id, part);
                    continue;
                }
                if (geometry === cached) reused++;
                if (geometry!==cached) remember(group.refining ? detailCache : baseCache, record, geometry);
                if(node.diskKey&&part.near&&geometry!==cached&&savedBytes+geometry.bytes<=diskBudget){
                    saved.push([id,geometry]);savedBytes+=geometry.bytes;
                }
                entries.push({ ...geometry, color, objectId: part.objectId, partId: part.partId, aspect:part.aspect });
                vertexCount += geometry.vertices.length / 3;
                indexCount += geometry.indices.length;
            } catch (error) {
                omitted++;
                lastError = error.message;
                rejectedPart=part.objectId;
            }
        }
        if(saved.length)saveSurfaces(node.diskKey,saved).catch(()=>{});
        const vertices = new Float32Array(vertexCount * 3), normals=new Float32Array(vertexCount*3);
        const colors = new Uint8Array(vertexCount * 4);
        const indices = vertexCount <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
        const partBounds = new Float32Array(entries.length * 6), partEnds = new Uint32Array(entries.length);
        const objectIds = new Uint32Array(entries.length), partIds = new Uint32Array(entries.length), aspects=new Uint32Array(entries.length);
        const colorWords = new Uint32Array(colors.buffer);
        const [x, y, z] = scene.origin;
        let nextVertex = 0, nextIndex = 0, opaque = 0;
        let partIndex = 0;
        for (const entry of entries) {
            const base = nextVertex / 3, coords = entry.vertices;
            for (let p = 0; p < coords.length; p += 3) {
                normals[nextVertex]=entry.normals[p];
                normals[nextVertex+1]=entry.normals[p+scene.axis];
                normals[nextVertex+2]=entry.normals[p+3-scene.axis];
                vertices[nextVertex++] = coords[p] - x;
                vertices[nextVertex++] = coords[p + scene.axis] - y;
                vertices[nextVertex++] = coords[p + 3 - scene.axis] - z;
            }
            colorWords.fill(entry.color, base, nextVertex / 3);
            for (const index of entry.indices) indices[nextIndex++] = base + index;
            if (entry.color >>> 24 === 255) opaque = nextIndex;
            rays.collectBounds(vertices, partBounds, partIndex * 6, base * 3, nextVertex);
            objectIds[partIndex] = entry.objectId ?? 0xffffffff;
            partIds[partIndex] = entry.partId ?? 0xffffffff;
            aspects[partIndex] = entry.aspect ?? 0;
            partEnds[partIndex++] = nextIndex;
        }
        return { vertices, colors, indices, normals, opaque, partBounds, partEnds, objectIds, partIds, aspects, parts: entries.length,
            omitted, deferred, reused, lastError,rejectedPart };
    }

    function centerline(node,record,axis){
        const commands=commandsOf(node.data,record);
        if(commands.length!==1)return null;
        const {kind,position,rotation,values:[a,b,c]}=commands[0];
        if(![31,32,44].includes(kind))return null;
        const m=rotationXYZ(rotation), order=[0,axis,3-axis];
        const u=order.map(i=>m[i*3]), v=order.map(i=>m[i*3+1]);
        const first=order.map(i=>position[i]);
        if(kind===44){
            if(!(a>0&&a<tau&&c>0))return null;
            const center=first.map((value,i)=>value+v[i]*c);
            const end=center.map((value,i)=>value+c*(u[i]*Math.sin(a)-v[i]*Math.cos(a)));
            return {center,u,v,angle:a,first,end};
        }
        const length=kind===32?b:c;
        if(!(length>0))return null;
        return {first,end:first.map((value,i)=>value+u[i]*length),u,length};
    }

    return { readNode, pack, attachPersistent, clearPersistent,centerline };
}

if (typeof module === "object" && module.exports) module.exports = createProceduralReader;
