function createMeshReader(model, planner, rays) {
    const MiB = 1024 * 1024;
    const nodeLimit = 96 * MiB;
    const maximumParts = 4800;
    const maximumNodes = 96;
    const triangleBudget = 900_000;
    const closeTriangleBudget = 5_000_000;
    const proceduralNodes = 32;
    const proceduralParts = 2200;
    const proceduralTriangles = 360_000;
    const key = (a, b, c, d, part) => `${a}:${b}:${c}:${d}:${part}`;
    const fail = message => { throw new Error(message); };

    function plan(projection, camera, pixels, detail = 0, closeId, allow, coverage = 0, clip, backgroundLimit = 0, visibleAspects, minimumPixels=0, initial = false) {
        const { catalog, axis } = projection;
        const share = initial ? .5 : 1;
        const trianglesAllowed = triangleBudget * share;
        const video=!!camera.videoFrusta;
        const curveDistance=video?Math.max(...camera.videoFrusta.map(frustum=>frustum.distance??0)):camera.frustum?.distance;
        const candidates = planner.visible(projection, camera, video ? minimumPixels : Math.max(minimumPixels,backgroundLimit ? 1.25 : coverage ? Math.max(1.5, pixels - detail - 2) : pixels - detail),
            video ? Infinity : backgroundLimit || (12_000 + detail * 4000 + coverage * 2400) * share, allow, clip, !!backgroundLimit,rays.curveDetail(curveDistance));
        const groups = new Map();
        const curves = new Map();
        const surfaces = [];
        const closeNeighbors = [];
        const heights = [];
        const curveHeights = [];
        let procedural = 0, videoParts=0, videoCurves=0;
        const eye = !video && camera.frustum?.origin;
        for (const item of candidates.items) {
            if (item.flags & 2) procedural++;
            const partSlot = item.id & 65535;
            const chunk = catalog.chunks[item.id >>> 16];
            const uid = partSlot * 4;
            const box = partSlot * 6;
            const vertical = 3 - axis;
            const pixelsAcross = item.pixels;
            let near=item.near||item.id===closeId;
            if (eye && pixelsAcross>=8) {
                const bounds=chunk.bounds;
                const dx=Math.max(0,bounds[box]-eye[0],eye[0]-bounds[box+3]);
                const dy=Math.max(0,bounds[box+axis]-eye[1],eye[1]-bounds[box+axis+3]);
                const dz=Math.max(0,bounds[box+vertical]-eye[2],eye[2]-bounds[box+vertical+3]);
                const distance2=dx*dx+dy*dy+dz*dz;
                near ||= distance2<=planner.nearDetailRadius**2;
                if (!backgroundLimit&&near&&item.id!==closeId&&pixelsAcross>=12)closeNeighbors.push({id:item.id,score:item.weight/(1+distance2*.006)});
            }
            let queued = false;
            let queuedCurve = false;
            catalog.geometryParts(item.id, (row, at, aspect) => {
                if(visibleAspects?.has(aspect))return;
                const color = row[at + 1];
                if (!(color >>> 24)) return;
                const id = key(chunk.uid[uid], chunk.uid[uid + 1], chunk.uid[uid + 2], chunk.uid[uid + 3], row[at]);
                if (row[at + 6] >>> 31) {
                    const bounds=catalog.proceduralBox(row[at + 4]);
                    if(clip&&!planner.overlapsClip(bounds,axis,clip,0,.0011))return;
                    const path = `proceduralnodes/${row[at + 2]}.bytes`;
                    let group = curves.get(path);
                    if (!group) { group = { path, procedural: true, score: 0, near:0, parts: new Map() }; curves.set(path, group); }
                    const part={color,bounds,scale:item.scale,sourceTriangles:row[at+3],objectId:item.id,partId:row[at],near,aspect};
                    if(video)videoCurves++;
                    group.parts.set(id,part);
                    group.score += item.weight;
                    if(near)group.near+=item.weight*(item.id===closeId?5:2);
                    queuedCurve = true;
                    return;
                }
                const finer = !backgroundLimit && item.id !== closeId && pixelsAcross >= 80 - detail * 21 && row[at + 5] > 0 &&
                    row[at + 5] <= Math.max(8192 + detail * 4096, row[at + 3] * (8 + detail * 6)) * share;
                const count = row[at + (finer ? 5 : 3)];
                if (!video && count > trianglesAllowed) return;
                const level = row[at + 6] >>> (finer ? 8 : 0) & 255;
                const node = row[at + (finer ? 4 : 2)];
                const path = `lod${level}nodes/${node}.bytes`;
                let group = groups.get(path);
                if (!group) { group = { path, score: 0, parts: [], selected: new Map() }; groups.set(path, group); }
                const part = { id, count, color, objectId: item.id, partId: row[at], aspect, bounds: chunk.bounds.subarray(box, box + 6) };
                if(video){group.selected.set(id,part);videoParts++;}
                else if (count > 8192 && pixelsAcross >= 80 && item.weight >= 7) surfaces.push({ group, part });
                else {
                    group.parts.push(part);
                    group.score += item.weight / Math.sqrt(1 + count / 256);
                }
                queued = true;
            });
            if(!video){
                if (queued) heights.push((chunk.bounds[box + vertical] + chunk.bounds[box + vertical + 3]) / 2);
                else if (queuedCurve) curveHeights.push((chunk.bounds[box + vertical] + chunk.bounds[box + vertical + 3]) / 2);
            }
        }
        if(video)return {groups:[...Array.from(groups.values(),({path,selected:parts})=>({path,parts})),...curves.values()],
            meshDeferred:[],meshExtra:[],curveExtra:[],parts:videoParts+videoCurves,proceduralPlanned:videoCurves,procedural,eligible:candidates.eligible,
            pixelsPerUnit:camera.width/camera.span,origin:[camera.x,camera.y,camera.z],axis,clip};
        // Preserve large pieces for orientation without letting them consume the
        // budget, then favor groups that deliver several visible pieces per read.
        const selected = [];
        let triangles = 0, parts = 0;
        function admit(group, part, ceiling = trianglesAllowed) {
            if (group.selected.has(part.id) || parts >= maximumParts * share || triangles + part.count > ceiling) return;
            if (!group.selected.size) {
                if (selected.length >= maximumNodes * share) return;
                selected.push(group);
            }
            group.selected.set(part.id, part);
            triangles += part.count;
            parts++;
        }
        for (const { group, part } of surfaces) admit(group, part, trianglesAllowed * .50);
        const ranked = [...groups.values()].filter(group => group.parts.length).sort((a, b) => b.score - a.score);
        for (const group of ranked) for (const part of group.parts) admit(group, part);
        for (const { group, part } of surfaces) admit(group, part);
        const meshGroups = selected.map(group => ({ path: group.path, parts: group.selected }));
        const meshDeferred = [], meshExtra = [];
        function defer(group, part) {
            if (group.selected.has(part.id)) return;
            (group.selected.size ? meshDeferred : meshExtra).push({ path: group.path, part });
        }
        for (const { group, part } of surfaces) defer(group, part);
        for (const group of ranked) for (const part of group.parts) defer(group, part);

        const curveGroups = [], curveExtra = [];
        let count = 0;
        for (const group of [...curves.values()].sort((a,b)=>b.score+b.near-a.score-a.near)) {
            const take = curveGroups.length < proceduralNodes * share ? Math.min(300 * share, proceduralParts * share - count) : 0;
            const base = new Map(), more = new Map();
            if(take && group.near)for(const [id,part] of group.parts) if(part.near && base.size<take)base.set(id,part);
            for(const [id,part] of group.parts) if(!base.has(id))(base.size<take?base:more).set(id,part);
            if (base.size) {
                count += base.size;
                curveGroups.push({ ...group, parts: base });
            }
            if (more.size) curveExtra.push({ ...group, parts: more });
        }
        for (const group of curveGroups) group.triangleLimit = Math.floor(proceduralTriangles * share * group.parts.size / Math.max(1, count));
        const order = [];
        for (let mesh = 0, curve = 0; mesh < meshGroups.length || curve < curveGroups.length;) {
            if (mesh < meshGroups.length) order.push(meshGroups[mesh++]);
            if (mesh < meshGroups.length) order.push(meshGroups[mesh++]);
            if (curve < curveGroups.length && curveGroups[curve].parts.size) order.push(curveGroups[curve]);
            curve++;
        }
        const centerHeights = heights.length ? heights : curveHeights;
        centerHeights.sort((a, b) => a - b);
        return { groups: order, meshDeferred, meshExtra, curveExtra, parts: parts + count, triangles, procedural, proceduralPlanned: count,
            eligible: candidates.eligible, pixelsPerUnit: camera.width / camera.span,
            closeNeighbors: closeNeighbors.sort((a,b)=>b.score-a.score||a.id-b.id).slice(0,64).map(item=>item.id),
            origin: [camera.x, camera.y, centerHeights[centerHeights.length >>> 1] ?? 0], axis, clip };
    }

    function detailCandidates(projection, objectId, visibleAspects, clip, allowPart = () => true) {
        const { catalog } = projection;
        const chunk = catalog.chunks[objectId >>> 16];
        const slot = objectId & 65535;
        const uid = chunk.uid.subarray(slot * 4, slot * 4 + 4);
        const bounds = chunk.bounds.subarray(slot * 6, slot * 6 + 6);
        if(clip&&!planner.overlapsClip(bounds,projection.axis,clip))return [];
        const candidates = [];
        catalog.geometryParts(objectId, (row, at, aspect) => {
            if(visibleAspects?.has(aspect))return;
            const color = row[at + 1], count = row[at + 5];
            if (!(color >>> 24) || row[at + 6] >>> 31 || count <= row[at + 3] || !allowPart(count, row[at + 3])) return;
            const partId = row[at];
            const path = `lod${row[at + 6] >>> 8 & 255}nodes/${row[at + 4]}.bytes`;
            candidates.push({ path, part: { id: key(...uid, partId), objectId, partId, count, color, bounds, aspect } });
        });
        return candidates;
    }

    function closeGroups(projection, objectId, availableMemory, visibleAspects, clip) {
        const triangles = Math.min(closeTriangleBudget, Math.max(900_000, availableMemory * 1_300_000));
        return [...refinementGroups(detailCandidates(projection,objectId,visibleAspects,clip), () => true, triangles, 512, 96).values()];
    }

    function openingGroups(groups,camera,axis){
        const frustum=camera.frustum;
        if(!frustum||frustum.parallel||groups.length<6)return groups;
        const scores=groups.map(group=>{
            const cells=new Float32Array(24), seen=new Set();
            for(const part of group.parts.values()){
                if(seen.has(part.objectId))continue;
                seen.add(part.objectId);
                const b=part.bounds, z=3-axis;
                const x=(b[0]+b[3])*.5-frustum.origin[0], y=(b[axis]+b[axis+3])*.5-frustum.origin[1],
                    height=(b[z]+b[z+3])*.5-frustum.origin[2];
                const dot=([a,b,c])=>a*x+b*y+c*height;
                const depth=dot(frustum.forward);
                if(depth<=0)continue;
                const across=dot(frustum.right)/(depth*frustum.horizontal), above=dot(frustum.up)/(depth*frustum.vertical);
                const column=Math.max(0,Math.min(5,Math.floor((across+1)*3)));
                const row=Math.max(0,Math.min(3,Math.floor((above+1)*2)));
                const area=Math.log1p((b[3]-b[0]+b[axis+3]-b[axis]+b[z+3]-b[z])*frustum.focal/depth);
                cells[row*6+column]=Math.max(cells[row*6+column],area);
            }
            return {group,cells};
        });
        const covered=new Float32Array(24), chosen=[];
        for(let i=0;i<Math.min(14,groups.length);i++){
            let best=-1, choice=0;
            for(const [index,{cells}] of scores.entries()){
                let score=0;
                for(let cell=0;cell<cells.length;cell++)score+=Math.max(0,cells[cell]-covered[cell]);
                if(score>best){best=score;choice=index;}
            }
            const [entry]=scores.splice(i===0?0:choice,1);
            chosen.push(entry.group);
            for(let cell=0;cell<covered.length;cell++)covered[cell]=Math.max(covered[cell],entry.cells[cell]);
        }
        return chosen.concat(scores.map(entry=>entry.group));
    }

    function neighborhoodGroups(projection, neighbors, availableMemory, visibleAspects, clip) {
        const candidates = neighbors.flatMap(id=>detailCandidates(projection,id,visibleAspects,clip,(fine,base)=>fine<=Math.max(16_384,base*12)&&fine<=150_000));
        const triangles = Math.min(1_200_000, Math.max(180_000, availableMemory * 156_000));
        return [...refinementGroups(candidates, () => true, triangles, 480, 48).values()];
    }

    function refinementGroups(items, available, triangleLimit, partLimit, nodeLimit = Infinity) {
        const groups = new Map();
        for (const { path, part } of items) {
            if (partLimit === 0) break;
            if (part.count > triangleLimit || !available(path)) continue;
            let group = groups.get(path);
            if (!group) {
                if (groups.size >= nodeLimit) continue;
                group = { path, parts: new Map() };
                groups.set(path, group);
            }
            group.parts.set(part.id, part);
            triangleLimit -= part.count;
            partLimit--;
        }
        return groups;
    }

    function* backgroundGroups(plan, alreadyLoaded, complete=false) {
        const seen=new Set(), mesh=new Map(), curves=new Map();
        function add(queue,path,id,part) {
            if (seen.has(id) || alreadyLoaded(part)) return;
            seen.add(id);
            let list=queue.get(path);
            if(!list){list=new Map();queue.set(path,list);}
            list.set(id,part);
        }
        for(const group of plan.groups)for(const [id,part] of group.parts)add(group.procedural?curves:mesh,group.path,id,part);
        for(const {path,part} of plan.meshDeferred)add(mesh,path,part.id,part);
        for(const {path,part} of plan.meshExtra)add(mesh,path,part.id,part);
        for(const group of plan.curveExtra)for(const [id,part] of group.parts)add(curves,group.path,id,part);
        function* split(queue,procedural) {
            const triangleLimit=complete||procedural?Infinity:150_000;
            const partLimit=procedural&&!complete?48:96;
            for(const [path,entries] of queue) {
                let triangles=0, parts=new Map();
                for(const [id,part] of entries) {
                    const count=part.count??part.sourceTriangles??0;
                    if(parts.size && (parts.size>=partLimit || triangles+count>180_000)) {
                        yield {path,parts,procedural,triangleLimit};
                        triangles=0;parts=new Map();
                    }
                    parts.set(id,part);
                    triangles+=count;
                }
                if(parts.size)yield {path,parts,procedural,triangleLimit};
            }
        }
        const surfaces=split(mesh,false), rounded=split(curves,true);
        for(;;){
            const wave=[];
            for(let i=0;i<4;i++){
                const m=surfaces.next(), c=rounded.next();
                if(!m.done)wave.push(m.value);
                if(!c.done)wave.push(c.value);
                if(m.done&&c.done)break;
            }
            if(!wave.length)return;
            yield wave;
        }
    }

    async function decodeNode(file) {
        if (file.size > nodeLimit) fail("Nodo comprimido superior a 96 MiB.");
        let buffer = new Uint8Array(0);
        const result = await model.decodeFrame(file.stream(), (block, consumed, total) => {
            if (buffer.length < total) {
                const next = new Uint8Array(Math.min(nodeLimit, Math.max(total, 65536, buffer.length * 2)));
                next.set(buffer);
                buffer = next;
            }
            buffer.set(block, total - block.length);
        }, nodeLimit);
        if (result.bytes !== file.size) fail("El nodo cambió durante la lectura.");
        return { data: new DataView(buffer.buffer, 0, result.decoded), bytes: buffer.byteLength, compressed: result.bytes,stamp:file.stamp };
    }

    async function readNode(file) {
        const decoded = await decodeNode(file);
        const { data } = decoded;
        const records = new Map();
        const read = position => data.getUint32(position, true);
        if (data.byteLength < 4 || read(0) > (data.byteLength - 4) / 12) fail("Número de bloques de malla inválido.");
        const n = read(0);
        let at = 4, mesh = null, last = null, uv = false;
        for (let i = 0; i < n; i++) {
            if (at > data.byteLength - 8) fail("Cabecera de malla incompleta.");
            const tag = read(at), length = read(at + 4);
            at += 8;
            if (length < 4 || length > data.byteLength - at) fail("Longitud de bloque de malla inválida.");
            const count = read(at);
            if (tag === 1) {
                if (mesh || length !== 20) fail("Descriptor de malla inválido.");
                const id = key(read(at + 4), read(at + 8), read(at + 12), read(at + 16), count);
                if (records.has(id)) fail("Parte de malla duplicada en el nodo.");
                mesh = { id };
                uv = false;
            } else if (tag === 3) {
                if (!mesh || mesh.indexAt || count % 3 || count * 4 + 4 !== length) fail("Índices de malla inválidos.");
                mesh.indexAt = at + 4;
                mesh.indices = count;
            } else if (tag === 2) {
                if (!mesh?.indexAt || count * 24 + 4 !== length) fail("Vértices de malla inválidos.");
                mesh.vertexAt = at + 4;
                mesh.vertices = count;
                records.set(mesh.id, mesh);
                last = mesh;
                mesh = null;
            } else if (tag === 5) {
                if (mesh || !last || uv || count !== last.vertices || count * 8 + 4 !== length) fail("Coordenadas UV inválidas.");
                uv = true;
            } else {
                fail(`Canal de malla sin soporte (${tag}).`);
            }
            at += length;
        }
        if (mesh || at !== data.byteLength) fail("El nodo termina con una malla incompleta.");
        return { ...decoded, records };
    }

    function pack(node, group, scene) {
        const entries = [];
        const { data, records } = node;
        let vertexCount = 0, indexCount = 0, omitted = 0;
        for (const [id, part] of group.parts) {
            const mesh = records.get(id);
            if (!mesh || mesh.indices !== part.count * 3 || !mesh.vertices) { omitted++; continue; }
            if (vertexCount + mesh.vertices > 1_350_000) { omitted++; continue; }
            if(!mesh.bounds){
                const boxes=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
                for(let v=0,at=mesh.vertexAt;v<mesh.vertices;v++){
                    for(let a=0;a<3;a++,at+=8){
                        const value=data.getFloat64(at,true);
                        if(!Number.isFinite(value))fail("Vértice no finito en el nodo.");
                        if(value<boxes[a])boxes[a]=value;
                        if(value>boxes[a+3])boxes[a+3]=value;
                    }
                }
                mesh.bounds=boxes;
            }
            const boxes=mesh.bounds;
            const fits = swap => {
                for (let a = 0; a < 3; a++) {
                    const i = swap && a ? 3 - a : a;
                    const margin = .005 + (part.bounds[i + 3] - part.bounds[i]) * 1e-6;
                    if (boxes[a] < part.bounds[i] - margin || boxes[a + 3] > part.bounds[i + 3] + margin) return false;
                }
                return true;
            };
            const identity = fits(false), swapped = fits(true);
            if (!identity && !swapped) { omitted++; continue; }
            const swap=swapped&&(!identity||scene.axis===1);
            if(scene.clip&&!planner.overlapsClip(boxes,swap?3-scene.axis:scene.axis,scene.clip))continue;
            entries.push({ mesh, color: part.color, objectId: part.objectId, partId: part.partId, aspect:part.aspect, swap });
            vertexCount += mesh.vertices;
            indexCount += mesh.indices;
        }
        entries.sort((a, b) => (b.color >>> 24) - (a.color >>> 24));
        const vertices = new Float32Array(vertexCount * 3);
        const colors = new Uint8Array(vertexCount * 4);
        // WebGL reserves 0xffff for primitive restart in 16-bit index buffers.
        const indices = vertexCount <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
        const partBounds = new Float32Array(entries.length * 6), partEnds = new Uint32Array(entries.length);
        const objectIds = new Uint32Array(entries.length), partIds = new Uint32Array(entries.length), aspects=new Uint32Array(entries.length);
        const colorWords = new Uint32Array(colors.buffer);
        let pos = 0, ix = 0, opaque = 0;
        let partIndex = 0;
        for (const { mesh, color, swap, objectId, partId, aspect } of entries) {
            const base = pos / 3;
            const modelY = swap ? 2 : 1;
            const planar = scene.axis === 1 ? modelY : 3 - modelY;
            for (let i = 0, at = mesh.vertexAt; i < mesh.vertices; i++, at += 24) {
                vertices[pos++] = data.getFloat64(at, true) - scene.origin[0];
                vertices[pos++] = data.getFloat64(at + planar * 8, true) - scene.origin[1];
                vertices[pos++] = data.getFloat64(at + (3 - planar) * 8, true) - scene.origin[2];
            }
            colorWords.fill(color, base, base + mesh.vertices);
            for (let i = 0, at = mesh.indexAt; i < mesh.indices; i++, at += 4) {
                const index = data.getUint32(at, true);
                if (index >= mesh.vertices) fail("Índice de vértice fuera de la malla.");
                indices[ix++] = index + base;
            }
            if (color >>> 24 === 255) opaque = ix;
            const [loX,,,hiX]=mesh.bounds, at=partIndex*6;
            partBounds[at]=loX-scene.origin[0];
            partBounds[at+1]=mesh.bounds[planar]-scene.origin[1];
            partBounds[at+2]=mesh.bounds[3-planar]-scene.origin[2];
            partBounds[at+3]=hiX-scene.origin[0];
            partBounds[at+4]=mesh.bounds[planar+3]-scene.origin[1];
            partBounds[at+5]=mesh.bounds[6-planar]-scene.origin[2];
            objectIds[partIndex] = objectId ?? 0xffffffff;
            partIds[partIndex] = partId ?? 0xffffffff;
            aspects[partIndex] = aspect ?? 0;
            partEnds[partIndex++] = ix;
        }
        return { vertices, colors, indices, opaque, partBounds, partEnds, objectIds, partIds, aspects, parts: entries.length, omitted };
    }

    return { plan, openingGroups, closeGroups, neighborhoodGroups, refinementGroups, backgroundGroups, decodeNode, readNode, pack, key };
}

if (typeof module === "object" && module.exports) module.exports = createMeshReader;
