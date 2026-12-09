function createSearchPreview(catalog,axis){
    const limit=250,heap=[];
    const compare=(a,b)=>a.volume-b.volume||a.area-b.area||a.length-b.length||b.id-a.id;
    let changed=false;
    return {
        offer(id,matching){
            const at=(id&65535)*6,b=catalog.chunks[id>>>16].bounds;
            const x=b[at+3]-b[at],y=b[at+4]-b[at+1],z=b[at+5]-b[at+2];
            const item={id,matching,volume:x*y*z,area:Math.max(x*y,y*z,z*x),length:Math.max(x,y,z)};
            if(heap.length<limit){
                let i=heap.length;
                while(i>0){
                    const parent=(i-1)>>>1;
                    if(compare(item,heap[parent])>=0)break;
                    heap[i]=heap[parent];i=parent;
                }
                heap[i]=item;
            }else{
                if(compare(item,heap[0])<=0)return;
                let i=0;
                while(i*2+1<heap.length){
                    let child=i*2+1;
                    if(child+1<heap.length&&compare(heap[child+1],heap[child])<0)child++;
                    if(compare(item,heap[child])<=0)break;
                    heap[i]=heap[child];i=child;
                }
                heap[i]=item;
            }
            changed=true;
        },
        snapshot(force=false){
            if(!changed&&!force)return undefined;
            changed=false;
            return [...heap].sort((a,b)=>compare(b,a)).map(({id,matching})=>({id,axis,...catalog.info(id),matching}));
        }
    };
}

const timelineGeometryLimit = 131_072;

function viewerWorkerSource(){
    return [createModelCore,createLoadingSimulation,createCatalogCache,createGeometryRays,createMeshReader,createProceduralReader,
        createPreparedMeshCache,createAttributeReader,createFilterEngine,compileSpreadsheetStyles,createSearchPreview,createLoadOcclusion,createSelectionAssemblies]
        .map(factory=>factory.toString()).concat(`const timelineGeometryLimit = ${timelineGeometryLimit};`, `(${runViewerWorker.toString()})();`).join("\n");
}

function runViewerWorker() {
    const model = createModelCore();
    const planner = createLoadingSimulation();
    const rays = createGeometryRays();
    const meshes = createMeshReader(model, planner, rays);
    const loadOcclusion=createLoadOcclusion();
    let projection = null, partial = false, remote = null, uidBuckets, search, searchResult, common;
    let omit = new Set(), isolated = null, prefetch;
    let excludedUids=new Set(), excludedWords=new Set();
    const recentQueries = new Map(), pendingMembership = new Map();
    let attributeSchema;
    let reviewJob, customDefinitions=[];
    const send = (message, transfer = []) => self.postMessage(message, transfer);
    const pendingFiles = new Map(), cache = new Map(), nodeReads = new Map(), invalidated=new Map();
    const memoryGiB = self.navigator?.deviceMemory || 4;
    const cacheLimit = Math.min(448, Math.max(80, memoryGiB * 56)) * 1024 * 1024;
    const expansion = Math.min(8, Math.max(1, memoryGiB));
    const procedurals = createProceduralReader(model, meshes, rays, expansion);
    const preparedMeshes=createPreparedMeshCache();
    const preparedKeys=new Set();
    let preparedDisk, reusePrepared=false, modelKey="";
    let readyModel, videoPort;
    let fileRequest = 0, cacheBytes = 0, latestScene = null, processing = false, publishCatalog;
    const pause = delay => new Promise(resolve => setTimeout(resolve, delay));
    const batchCatalog = new Map();
    let nextBatchId = 0;
    const geometryKey = (id,part)=>id+"/"+part;
    const residencyLimit = Math.min(1024,Math.max(160,memoryGiB*110))*1024*1024;
    const foregroundReserve = Math.min(128,expansion*16)*1024*1024;

    function resolveResidency(command,plan) {
        const {origin,batches,archived=[]}=command.residency??{};
        const evicted=[], parts=new Map(), refreshed=new Map();
        let bytes=0;
        if(command.video)return {incremental:false,bytes,parts,evicted,refreshed};
        // The window reports buffers actually present in the displayed scene.
        // Batches posted just before a camera change can still be in transit.
        const valid=command.progressive && origin?.length===3 && batches?.length &&
            Math.hypot(...plan.origin.map((v,i)=>v-origin[i]))<4096 &&
            batches.every(id=>batchCatalog.get(id)?.axis===plan.axis);
        const keep=new Set([...(batches??[]),...archived]);
        for(const id of batchCatalog.keys())if(!keep.has(id))batchCatalog.delete(id);
        if(!valid)return {incremental:false,bytes,parts,evicted,refreshed};
        for(const id of batches)bytes+=batchCatalog.get(id).bytes;
        for(const id of batches){
            const batch=batchCatalog.get(id), stamp=invalidated.get(batch.path);
            if(!stamp||batch.stamp===stamp)continue;
            evicted.push(id);bytes-=batch.bytes;
            const current=refreshed.get(batch.path);
            if(current)for(const pair of batch.requested.parts)current.parts.set(...pair);
            else refreshed.set(batch.path,{...batch.requested,refresh:true,parts:new Map(batch.requested.parts)});
        }
        if(bytes>residencyLimit*.94 && command.camera.frustum) {
            const inView=planner.projectPerspective(command.camera);
            for(const id of batches) {
                if(bytes<=residencyLimit*.84)break;
                const batch=batchCatalog.get(id);
                if(evicted.includes(id)||inView(...batch.bounds))continue;
                bytes-=batch.bytes;evicted.push(id);
            }
        }
        const dropping=new Set(evicted);
        for(let i=batches.length-1;i>=0;i--){
            const id=batches[i],batch=batchCatalog.get(id);
            if(dropping.has(id))continue;
            let covered=true;
            for(const [key,quality] of batch.parts){
                if(parts.has(key))continue;
                parts.set(key,quality);
                covered=false;
            }
            if(covered){bytes-=batch.bytes;evicted.push(id);}
        }
        plan.origin=origin;
        return {incremental:true,bytes,parts,evicted,refreshed};
    }

    function recordBatch(batch,group,plan,bytes) {
        const {partEnds,objectIds,partIds,partBounds}=batch;
        const bounds=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity], parts=[];
        const requested=group.procedural ? new Map([...group.parts.values()].map(part=>[geometryKey(part.objectId,part.partId),part])) : null;
        let start=0;
        for(let i=0;i<objectIds.length;i++){
            const key=geometryKey(objectIds[i],partIds[i]), part=requested?.get(key), end=partEnds[i];
            parts.push([key,{triangles:(end-start)/3,scale:part?.scale??plan.pixelsPerUnit,near:!!part?.near,procedural:!!group.procedural}]);
            start=end;
            for(let a=0;a<3;a++){
                bounds[a]=Math.min(bounds[a],partBounds[i*6+a]+plan.origin[a]);
                bounds[a+3]=Math.max(bounds[a+3],partBounds[i*6+a+3]+plan.origin[a]);
            }
        }
        let replay=group;
        if(parts.length!==group.parts.size){
            const loaded=new Set(parts.map(([key])=>key));
            replay={...group,parts:new Map([...group.parts].filter(([,part])=>loaded.has(geometryKey(part.objectId,part.partId))))};
        }
        return {axis:plan.axis,bytes,bounds,parts,path:group.path,stamp:group.stamp,requested:replay};
    }

    let stampCursor=0, checkingStamps=false;
    async function checkGeometry(batches){
        if(!remote||partial||checkingStamps||!batches?.length)return;
        const shown=batches.map(id=>batchCatalog.get(id)).filter(batch=>batch?.stamp);
        const paths=[...new Set(shown.map(batch=>batch.path))];
        if(!paths.length)return;
        const start=stampCursor%paths.length, selected=paths.concat(paths.slice(0,start)).slice(start,start+128);
        stampCursor=start+selected.length;
        checkingStamps=true;
        try {
            const headers={"X-PlantaMinima-Session":remote.session};
            const response=await fetch(remote.base+"geometry-stamps",{method:"POST",headers,body:selected.join("\n"),
                signal:AbortSignal.timeout(10000),mode:"same-origin",redirect:"error"});
            if(!response.ok)return;
            const {stamps}=await response.json();
            const changed=new Set();
            for(const batch of shown){
                const stamp=stamps?.[batch.path];
                if(!stamp||stamp===batch.stamp)continue;
                changed.add(batch.path);invalidated.set(batch.path,stamp);
                const node=cache.get(batch.path);
                if(node&&node.stamp!==stamp){
                    cacheBytes-=node.bytes+node.records.size*150;
                    cache.delete(batch.path);
                }
                const pending=nodeReads.get(batch.path);
                if(pending){
                    nodeReads.delete(batch.path);
                    pending.controller.abort();
                }
            }
            if(changed.size)send({type:"geometry-changed", count:changed.size});
        } finally { checkingStamps=false; }
    }

    async function readRemote(url, refresh = false, signal) {
        const headers = { "X-PlantaMinima-Session": remote.session };
        if (refresh) headers["X-PlantaMinima-Cache"] = "refresh";
        const response = await fetch(url, { mode: "same-origin", redirect: "error",
            headers, signal });
        if (!response.ok) {
            const error = new Error(`Lectura local rechazada (${response.status}).`);
            error.retryable = response.status >= 500;
            throw error;
        }
        const size = Number(response.headers.get("Content-Length"));
        if (!response.body || !Number.isSafeInteger(size) || size <= 0) throw new Error("Tamaño de archivo no válido.");
        return { size, cached: response.headers.get("X-PlantaMinima-Cache") === "HIT",
            stamp:response.headers.get("X-PlantaMinima-Index"),stream: () => response.body };
    }

    async function decodeRemote(url, decode, signal) {
        let cached = false;
        try {
            const input = await readRemote(url, false, signal);
            cached = input.cached;
            return await decode(input);
        } catch (error) {
            if (signal?.aborted || !(cached || error.retryable || error instanceof TypeError)) throw error;
            if (!cached) await pause(40);
            return decode(await readRemote(url, cached, signal));
        }
    }

    function batchGeometry(signal, status) {
        let waiting = [];
        async function flush() {
            const jobs = waiting;
            waiting = [];
            try {
                if (jobs.length < 2 || signal?.aborted) return;
                const response = await fetch(remote.base + "geometry-bundle", {
                    method: "POST", headers: {"X-PlantaMinima-Session": remote.session, "Content-Type": "text/plain"},
                    body: jobs.map(job => job.path).join("\n"), mode: "same-origin", redirect: "error", signal
                });
                if (!response.ok || !response.body) return;
                status.geometryBundles += 1;
                const stream = response.body.getReader(), seen = new Set();
                let chunk = new Uint8Array(0), offset = 0;
                async function take(length, eof = false) {
                    const bytes = new Uint8Array(length);
                    let filled = 0;
                    while (filled < length) {
                        if (offset === chunk.length) {
                            const next = await stream.read();
                            if (next.done) {
                                if (eof && !filled) return null;
                                throw new Error("Lote de geometría incompleto.");
                            }
                            chunk = next.value;
                            offset = 0;
                        }
                        const end = Math.min(chunk.length, offset + length - filled);
                        bytes.set(chunk.subarray(offset, end), filled);
                        filled += end - offset;
                        offset = end;
                    }
                    return bytes;
                }
                try {
                    let total = 0, row;
                    while ((row = await take(16, true))) {
                        const header = new DataView(row.buffer), id = header.getUint32(0, true), size = header.getUint32(4, true);
                        if (id >= jobs.length || seen.has(id) || !size || size > 2*1024*1024 || (total += size) > 6*1024*1024)
                            throw new Error("Lote de geometría inválido.");
                        seen.add(id);
                        const stamp = size + "-" + header.getBigInt64(8, true);
                        const blob = new Blob([await take(size)]);
                        status.geometryBundledNodes += 1;
                        jobs[id].resolve({size, stamp, stream: () => blob.stream()});
                    }
                } finally {
                    await stream.cancel().catch(() => {});
                }
            } catch { /* The individual reader retries nodes that were not delivered. */ }
            finally { for (const job of jobs) job.resolve(null); }
        }
        return path => new Promise(resolve => {
            waiting.push({path, resolve});
            if (waiting.length === 1) queueMicrotask(flush);
        });
    }

    async function loadNode(path, reader, signal, bundle) {
        const existing = cache.get(path);
        if (existing) {
            cache.delete(path);
            cache.set(path, existing);
            return { node: existing, hit: true };
        }
        signal?.throwIfAborted();
        let entry=nodeReads.get(path);
        if(!entry){
            const controller=new AbortController();
            entry={controller,users:0,timer:0};
            const read=entry;
            const load = () => readData(path,reader.readNode,controller.signal);
            const input = bundle ? bundle(path).then(async file => {
                controller.signal.throwIfAborted();
                if (!file) return load();
                try { return await reader.readNode(file); }
                catch { return reader.readNode(await readRemote(remote.base+path,true,controller.signal)); }
            }) : load();
            read.promise=input.then(async node=>{
                controller.signal.throwIfAborted();
                const known=cache.get(path);
                if(known)return {node:known,hit:true};
                if(reader===procedurals&&remote&&memoryGiB>=4)await procedurals.attachPersistent(node,remote.base.split("/").at(-2)+"/",path).catch(()=>{});
                controller.signal.throwIfAborted();
                const size=node.bytes+node.records.size*150;
                if(size<=cacheLimit){
                    while(cacheBytes+size>cacheLimit){
                        const [key,old]=cache.entries().next().value;
                        cacheBytes-=old.bytes+old.records.size*150;
                        cache.delete(key);
                    }
                    cache.set(path,node);
                    cacheBytes+=size;
                }
                return {node,hit:false};
            }).finally(()=>{
                clearTimeout(read.timer);
                if(nodeReads.get(path)===read)nodeReads.delete(path);
            });
            nodeReads.set(path,read);
        }
        clearTimeout(entry.timer);
        entry.users++;
        let abort;
        try{
            if(!signal)return await entry.promise;
            return await new Promise((resolve,reject)=>{
                abort=()=>reject(signal.reason);
                signal.addEventListener("abort",abort,{once:true});
                entry.promise.then(resolve,reject);
            });
        }finally{
            if(abort)signal.removeEventListener("abort",abort);
            if(--entry.users===0&&nodeReads.get(path)===entry){
                // Give an adjacent view a chance to use the same disk read.
                entry.timer=setTimeout(()=>{
                    nodeReads.delete(path);
                    entry.controller.abort();
                },120);
            }
        }
    }

    async function readData(path, decode, signal) {
        if (remote) return decodeRemote(remote.base + path, decode, signal);
        const file = await new Promise((resolve, reject) => {
            const request = ++fileRequest;
            pendingFiles.set(request, { resolve, reject });
            send({ type: "node-file", request, path });
        });
        return decode(file);
    }

    const attributes = createAttributeReader(model, async (path, signal) => (await readData(path, meshes.decodeNode, signal)).data);
    let selectionView, assemblies;
    let assemblyRequests = new Set();
    async function selectionAssembly(id, values) {
        const view = projection;
        const cancelled = () => view !== projection || !assemblyRequests.has(id);
        try {
            if (!view || partial || cancelled()) return;
            if (selectionView !== view) {
                selectionView = view;
                assemblies = createSelectionAssemblies(view, attributes);
            }
            const result = await assemblies.resolve(id, values ?? await attributes.lookup(view.catalog.info(id).uid), cancelled);
            if (!cancelled()) send({type:"selection-assembly",id,result});
        } catch {
            if (!cancelled()) send({type:"selection-assembly",id,result:null});
        }
    }

    function uidBucket(a, i) {
        const hash = Math.imul(a[i],0x85ebca6b)^Math.imul(a[i+1],0xc2b2ae35)^Math.imul(a[i+2],0x27d4eb2d)^a[i+3];
        return (hash ^ (hash >>> 16)) & 0xffff;
    }

    function buildUidBuckets({ chunks, count }) {
        // Build a compact inverted address table in catalog order, including duplicates.
        const offsets=new Uint32Array(65537), ids=new Uint32Array(count);
        for(let id=0;id<count;id++){
            const words=chunks[id>>>16].uid, at=(id&65535)*4;
            offsets[uidBucket(words,at)+1]++;
        }
        for(let i=1;i<offsets.length;i++)offsets[i]+=offsets[i-1];
        const next=offsets.slice(0,-1);
        for(let id=0;id<count;id++){
            const words=chunks[id>>>16].uid, at=(id&65535)*4;
            ids[next[uidBucket(words,at)]++]=id;
        }
        return {offsets,ids};
    }

    function reverseBytes(value) {
        return ((value >>> 24) | ((value >>> 8) & 0xff00) | ((value << 8) & 0xff0000) | (value << 24)) >>> 0;
    }

    function findUidId(uid, indexed = false) {
        if (typeof uid !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(uid)) return -1;
        const { catalog: { chunks, count } } = projection;
        // Catalog words use the mixed-endian layout of the model's UID records.
        const words = [Number.parseInt(uid.slice(0, 8), 16),
            Number.parseInt(uid.slice(14, 18) + uid.slice(9, 13), 16),
            reverseBytes(Number.parseInt(uid.slice(19, 23) + uid.slice(24, 28), 16)),
            reverseBytes(Number.parseInt(uid.slice(28), 16))];
        if (indexed && !uidBuckets) uidBuckets=buildUidBuckets(projection.catalog);
        const matches=id=>{
            const a=chunks[id>>>16].uid,i=(id&65535)*4;
            return a[i]===words[0]&&a[i+1]===words[1]&&a[i+2]===words[2]&&a[i+3]===words[3];
        };
        if(uidBuckets){
            const key=uidBucket(words,0),{offsets,ids}=uidBuckets;
            for(let at=offsets[key];at<offsets[key+1];at++)if(matches(ids[at]))return ids[at];
            return -1;
        }
        for (let id = 0; id < count; id++) if (matches(id)) return id;
        return -1;
    }

    function findUid(uid, indexed) {
        const id = findUidId(uid, indexed);
        return id < 0 ? null : { id, ...projection.catalog.info(id), axis: projection.axis };
    }

    async function indexedQuery(key,signal,hint){
        if(!remote||!self.crypto?.subtle)return;
        const digest=async value=>{
            const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
            return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join("");
        };
        const hash=await digest(key),field=hint?await digest(hint.name):null;
        const alternate=hint?.alternate?await digest(hint.alternate):null;
        const headers={"X-PlantaMinima-Session":remote.session};
        const get=async (path,readSignal=signal)=>{
            const response=await fetch(remote.base+path,{headers,signal:readSignal,mode:"same-origin",redirect:"error"});
            return response.ok?response.json():null;
        };
        const path="attribute-index-"+(parseInt(hash[0],16)%8);
        const textPath=(hash,shard)=>"attribute-text-"+(parseInt(hash[0],16)%4)+"-"+shard;
        const exactPath=(hash,shard)=>"attribute-exact-"+(parseInt(hash[0],16)%4)+"-"+shard;
        const reads=(hash,text)=>!hash?[]:text?[0,1,2,3].map(shard=>get(textPath(hash,shard))):
            [get("attribute-membership-"+parseInt(hash[0],16)%4),...[0,1,2,3].map(shard=>get(exactPath(hash,shard)))];
        for(const identity of [field,alternate]){
            const pending=pendingMembership.get(identity);
            if(pending)await pending.catch(()=>{});
        }
        const [stamps,previous,members,textMembers]=await Promise.all([
            get("attribute-stamps"),get(path),Promise.all(reads(field,hint?.text)),Promise.all(reads(alternate,true))
        ]).catch(()=>[]);
        if(!stamps?.schema)return;
        if(attributeSchema&&attributeSchema!==stamps.schema){attributes.reset();recentQueries.clear();}
        attributeSchema=stamps.schema;
        const cached=previous?.format===1&&previous.key===hash&&previous.schema===stamps.schema?previous.groups:{};
        const groups=Object.create(null);
        const combine=(shards,identity)=>{
            const data=Object.create(null);
            for(const item of shards)if(item?.format===1&&item.field===identity&&item.schema===stamps.schema)Object.assign(data,item.groups);
            return data;
        };
        const known=combine(members,field),textKnown=combine(textMembers,alternate);
        const memberships=Object.create(null), membershipBytes=[0,0,0,0];
        const journalBudget=8*1024*1024-1024;
        let size=0,capped=false,wrote=false,reused=0,membershipChanges=0;
        const saveMembership=(id,value,changed)=>{
            const stamp=stamps.groups[id];
            const shard=id%4;
            if(!stamp||membershipBytes[shard]+value.length+80>journalBudget)return;
            membershipBytes[shard]+=value.length+80;
            memberships[id]=[stamp,value];
            membershipChanges+=Number(changed);
        };
        const record=(id,matches)=>{
            const stamp=stamps.groups[id];
            if(!stamp||capped)return;
            const json=JSON.stringify([stamp,matches]);
            size+=json.length*3+22;
            if(size>journalBudget){capped=true;return;}
            groups[id]=[stamp,matches];
        };
        return {
            get reused(){return reused;},
            lookup(id){
                const entry=cached?.[id],mask=known?.[id];
                const currentMask=mask?.[0]===stamps.groups[id]&&typeof mask?.[1]==="string";
                if(currentMask)saveMembership(id,mask[1],false);
                if(entry?.[0]===stamps.groups[id]&&Array.isArray(entry?.[1])){
                    reused++;record(id,entry[1]);
                    return entry[1];
                }
                if(hint&&currentMask&&!(hint.matches?hint.matches(mask[1]):hint.text?attributes.mayContainText(mask[1],hint.value):attributes.mayContain(mask[1],hint.value))){
                    reused++;return [];
                }
                const textMask=textKnown?.[id];
                if(hint&&textMask?.[0]===stamps.groups[id]&&typeof textMask?.[1]==="string"&&!attributes.mayContainText(textMask[1],hint.value)){
                    reused++;return [];
                }
            },
            record(id,matches){wrote=true;record(id,matches);},
            recordMembership:field?(id,mask)=>{if(!memberships[id])saveMembership(id,mask,true);}:null,
            publish(){
                if(signal.aborted||((capped||!wrote)&&!membershipChanges))return Promise.resolve();
                const work=(async()=>{
                    const current=await get("attribute-stamps",null);
                    if(current?.schema!==stamps.schema)return;
                    const publish=(file,identifier,contents)=>{
                        for(const [id,entry] of Object.entries(contents))if(current.groups[id]!==entry[0])delete contents[id];
                        return fetch(remote.base+file,{method:"PUT",headers:{...headers,"Content-Type":"application/json"},
                            body:JSON.stringify({format:1,...identifier,schema:stamps.schema,groups:contents}),mode:"same-origin",redirect:"error"});
                    };
                    const writes=[];
                    if(!capped&&wrote)writes.push(publish(path,{key:hash},groups));
                    if(membershipChanges){
                        const shards=[{},{},{},{}], shardPath=hint?.text?textPath:exactPath;
                        for(const [id,entry] of Object.entries(memberships))shards[id%4][id]=entry;
                        shards.forEach((contents,i)=>writes.push(publish(shardPath(field,i),{field},contents)));
                    }
                    await Promise.all(writes);
                })().finally(()=>{if(pendingMembership.get(field)===work)pendingMembership.delete(field);});
                if(membershipChanges)pendingMembership.set(field,work);
                return work;
            }
        };
    }

    async function bundleAttributes(ids,signal){
        const response=await fetch(remote.base+"attribute-bundle",{
            method:"POST",headers:{"X-PlantaMinima-Session":remote.session,"Content-Type":"application/json"},
            body:JSON.stringify(ids),signal,mode:"same-origin",redirect:"error"
        });
        if(!response.ok)return null;
        const bytes=new DataView(await response.arrayBuffer()), rows=new Map(), expected=new Set(ids);
        for(let at=0;at<bytes.byteLength;){
            if(at+8>bytes.byteLength)throw new Error("Paquete de atributos incompleto.");
            const id=bytes.getUint32(at,true),size=bytes.getUint32(at+4,true);
            at+=8;
            if(!expected.delete(id)||!size||at+size>bytes.byteLength)throw new Error("Paquete de atributos inválido.");
            const blob=new Blob([new Uint8Array(bytes.buffer,at,size)]);
            try{rows.set(id,(await meshes.decodeNode(blob)).data);}catch{}
            at+=size;
        }
        return rows;
    }

    async function searchAttributes(command) {
        search?.abort();
        const controller = new AbortController();
        search = controller;
        const { signal } = controller, { ticket, attribute } = command;
        searchResult = { ticket, ids: [] };
        const started=performance.now();
        const engine=createFilterEngine();
        const compiled=attribute?engine.exactAttribute(attribute.name,attribute.value):engine.compile(command.filter);
        const key=JSON.stringify(attribute?["attribute",attribute.name.toLowerCase(),engine.normalize(attribute.value)]:["matched-values",command.filter]);
        const previous=recentQueries.get(key);
        let journal;
        function applyAttribute(ids,values,errors=0) {
            const selected=Uint32Array.from(new Set(ids));
            send({type:"attribute-selection",ticket,ids:selected,values,errors,indexedGroups:journal?.reused??0,elapsed:performance.now()-started},[selected.buffer]);
        }
        if (previous) {
            searchResult.ids = previous.ids;
            if(attribute){
                const ids=previous.ids.slice();
                send({type:"attribute-selection",ticket,ids,values:previous.values,errors:0,indexedGroups:previous.groups??0,elapsed:performance.now()-started},[ids.buffer]);
            }
            else send({ type: "search-results", ticket, batch: previous.batch, matches: previous.ids.length, done: true });
            return;
        }
        if(attribute && compiled.fields.has("uid")){
            const id=findUidId(engine.normalize(attribute.value));
            applyAttribute(id<0?[]:[id],[]);
            return;
        }
        const definitions=customDefinitions;
        let commonValues, commonPartCount, commonCustom=definitions.length>0;
        if(attribute){
            compiled.exact={name:attribute.name.toLowerCase(),value:engine.normalize(attribute.value)};
        }else if(compiled.fields.size===1){
            let root=command.filter;
            while(root.children?.length===1)root=root.children[0];
            const rows=root.join==="OR"?root.children:[root], name=compiled.fields.values().next().value, values=new Set();
            const literal=rows.every(row=>{
                const value=engine.normalize(row.value);
                if(row.op!=="Igual"||!value||(!row.literal&&/[*%]/.test(value)))return false;
                values.add(value);return true;
            });
            if(literal){
                compiled.exact=values.size===1?{name,value:values.values().next().value}:{name,values};
            }
        }
        const textIndexKey=fields=>"configured-text:"+JSON.stringify([...new Set(fields)].sort());
        let hint=compiled.exact;
        if(hint?.values)hint={...hint,matches:attributes.exactMembership(hint.values)};
        if(hint&&command.configuredFields){
            const fields=command.configuredFields.map(engine.fieldName);
            if(fields.includes(hint.name))hint={...hint,alternate:textIndexKey(fields)};
        }
        if(command.textQuery){
            const value=engine.normalize(command.textQuery);
            compiled.simple={matches:engine.textMatch(value,true)};
            hint={name:textIndexKey(compiled.fields),value,text:true};
        }else if(!attribute)compiled.explain=engine.explain(command.filter);
        journal=await indexedQuery(key,signal,hint).catch(()=>null);
        const attributeMatch=(id,uid,pairs)=>{
            if(id<0||excludedObject(id))return;
            const {catalog}=projection, count=catalog.chunks[id>>>16].parts[id&65535];
            commonPartCount=searchResult.ids.length?(commonPartCount===count?count:null):count;
            searchResult.ids.push(id);
            if(commonValues?.size===0)return;
            const rows=commonCustom?pairs.concat(customProperties(uid,pairs,definitions)):pairs;
            const values=new Map();
            for(const row of rows){
                const key=row[2]?"custom:"+row[3]:"physical:"+row[0];
                if(!commonValues||commonValues.has(key))values.set(key,row);
            }
            if(!commonValues)commonValues=values;
            else for(const [key,row] of commonValues)if(values.get(key)?.[1]!==row[1])commonValues.delete(key);
            if(commonCustom)commonCustom=[...commonValues.values()].some(row=>row[2]);
        };
        const preview=attribute?null:createSearchPreview(projection.catalog,projection.axis);
        let visibleResults,last=-Infinity,complete=0,total=0,errors=0;
        const report = done => {
            if (signal.aborted) return;
            if(attribute){
                if(done){
                    if(commonPartCount!=null)commonValues?.set("physical:Partes",["Partes",String(commonPartCount)]);
                    applyAttribute(searchResult.ids,[...(commonValues?.values()??[])],errors);
                }else send({type:"attribute-progress",ticket,complete,total});
            }else{
                const batch=preview.snapshot();
                if(batch)visibleResults=batch;
                send({type:"search-results",ticket,batch,complete,total,errors,matches:searchResult.ids.length,done});
            }
            last=performance.now();
        };
        await attributes.scan(compiled, signal, (matches, scanned, size, failures) => {
            for (const match of matches) {
                const id = findUidId(match.uid, true);
                if (id < 0 || excludedObject(id)) continue;
                if(attribute){attributeMatch(id,match.uid,match.values);continue;}
                searchResult.ids.push(id);
                preview.offer(id,match.matching);
            }
            complete = scanned; total = size; errors = failures;
            if(performance.now()-last>=180)report(false);
        },remote?.network&&memoryGiB>=4?4:3,journal,remote?.network?bundleAttributes:null);
        report(true);
        journal?.publish().catch(()=>{});
        if (!signal.aborted && !errors && (!attribute||definitions===customDefinitions) && searchResult.ids.length <= (attribute?250000:5000)) {
            if (recentQueries.size >= 12) recentQueries.delete(recentQueries.keys().next().value);
            recentQueries.set(key, { ids:Uint32Array.from(new Set(searchResult.ids)), batch:visibleResults??[], values:attribute?[...(commonValues?.values()??[])]:undefined,groups:complete });
        }
    }

    async function searchUids(command) {
        search?.abort();
        const controller = new AbortController();
        search = controller;
        const {catalog}=projection,{ticket}=command;
        const ids=[],preview=createSearchPreview(projection.catalog,projection.axis);
        searchResult = { ticket, ids };
        let filter=command.filter;
        while(filter.children?.length===1)filter=filter.children[0];
        const rows=filter.join==="OR"?filter.children:[filter];
        if (rows.every(row => row.op === "Igual" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(row.value))) {
            for (const uid of new Set(rows.map(row => row.value.toLowerCase()))) {
                const id=findUidId(uid,rows.length>3);
                if(id>=0&&!excludedObject(id)){ids.push(id);preview.offer(id,[["UID",uid]]);}
            }
            send({type:"search-results",ticket,batch:preview.snapshot(true),matches:ids.length,done:true});
            return;
        }
        const {test}=createFilterEngine().compile(command.filter);
        for (let id = 0; id < catalog.count; id++) {
            if (id && id % 32768 === 0) {
                const batch=preview.snapshot();
                send({ type: "search-results", ticket, batch, complete: id, total: catalog.count, matches: ids.length, done: false });
                await pause(0);
                if (controller.signal.aborted) return;
            }
            if(excludedObject(id))continue;
            const object = catalog.info(id);
            if (!test({ uid: object.uid })) continue;
            ids.push(id);
            preview.offer(id,[["UID",object.uid]]);
        }
        send({ type: "search-results", ticket, batch:preview.snapshot(),complete:catalog.count, total: catalog.count, matches: ids.length, done: true });
    }

    async function reviewAttributes(command) {
        reviewJob?.abort();
        const controller = new AbortController();
        reviewJob = controller;
        const { signal } = controller, { ticket, rules, fields, selected, filter, classify, profile } = command;
        if(command.styleRules){
            const matcher=compileSpreadsheetStyles(command.styleRules,command.first), matches=[];
            if(matcher.fields.size===1&&matcher.fields.has("uid")&&command.styleRules.every(rule=>rule.clauses.every(([,value])=>!rule.glob||!value.includes("*")))){
                for(const uid of new Set(command.styleRules.flatMap(rule=>rule.clauses.map(([,value])=>value)))){
                    const id=findUidId(uid,command.styleRules.length>4), matched=matcher.match({uid});
                    if(id>=0&&matched)matches.push([id,matched]);
                }
                send({type:"review-result",ticket,matches,errors:0});
                return;
            }
            let reviewMatched,errors=0,last=performance.now();
            await attributes.scan({fields:matcher.fields,test:row=>{
                reviewMatched=matcher.match(row);
                return !!reviewMatched;
            },onMatch:uid=>{
                const id=findUidId(uid,true);
                if(id>=0)matches.push([id,reviewMatched]);
            }},signal,(_,read,total,failed)=>{
                errors=failed;
                const now=performance.now();
                if(now-last>250){last=now;send({type:"review-progress",ticket,read,total});}
            },remote?.network?3:2,null,remote?.network?(ids,signal)=>bundleAttributes(ids,signal):undefined);
            if(!signal.aborted)send({type:"review-result",ticket,matches,errors});
            return;
        }
        const normalize = value => String(value ?? "").trim().toLowerCase();
        const links = new Map(), counts = new Map(), matches = [];
        rules?.forEach(({field,value}, id) => {
            const key = normalize(field);
            let table = links.get(key);
            if (!table) { table = new Map(); links.set(key,table); }
            const k = normalize(value);
            if (!table.has(k)) table.set(k,[]);
            table.get(k).push(id);
        });
        const keys = new Set([...(fields ?? []).map(normalize), ...links.keys()]);
        if (filter?.field) keys.add(normalize(filter.field));
        const lookups = [...links], filterKey = normalize(filter?.field), filterValue = normalize(filter?.value), classKey = normalize(classify);
        if (classKey) keys.add(classKey);
        const gate=profile?.filter ? createFilterEngine().compile(profile.filter) : null;
        if(gate)for(const field of gate.fields)keys.add(field);
        const valueOf=value=>profile ? (profile.values.get(value) ?? profile.fallback) : value;
        const passes = row => rules ? lookups.some(([field, table]) => table.has(row[field])) :
            classKey ? !!row[classKey] && (!gate || gate.test(row)) && (!profile || !!valueOf(row[classKey]) && (!profile.palette || profile.palette.has(valueOf(row[classKey])))) :
            !filterKey || !!row[filterKey] && row[filterKey].includes(filterValue);
        function use(id, values) {
            if (classKey) { matches.push([id, valueOf(normalize(values[classKey]))]); return; }
            if (rules) {
                for (const [field,table] of links) for (const rule of table.get(normalize(values[field])) ?? []) matches.push([id,rule]);
                return;
            }
            const row = fields.map(field=>values[normalize(field)] ?? "");
            if (row.every(value=>!String(value).trim())) return;
            const key = JSON.stringify(row);
            const previous = counts.get(key);
            if (previous) previous[row.length]++;
            else counts.set(key,[...row,1]);
        }
        let errors = 0, last = 0;
        if (rules && keys.size===1 && keys.has("uid") && rules.every(row=>/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(row.value))) {
            for (const uid of links.get("uid").keys()) {
                const id=findUidId(uid,rules.length>4);
                if(id>=0)use(id,{uid});
            }
        } else if (selected) {
            for (let i=0;i<selected.length && !signal.aborted;i++) {
                const id=selected[i],object=projection.catalog.info(id);
                try {
                    const values=Object.fromEntries((await attributes.lookup(object.uid)).map(([key,value])=>[normalize(key),value]));
                    values.uid=object.uid;
                    const normalized=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,normalize(v)]));
                    if (passes(normalized)) use(id,values);
                } catch { errors++; }
                if (performance.now()-last>300) {
                    last=performance.now();
                    send({type:"review-progress", ticket, read:i+1,total:selected.length});
                }
            }
        } else {
            const readBatch=rules&&remote?.network?bundleAttributes:undefined;
            await attributes.scan({ fields:keys,test:passes,collect:true }, signal, (rows,read,total,failed)=>{
                errors=failed;
                for (const row of rows) {
                    const id=findUidId(row.uid,true);
                    if(id>=0) use(id,row.values);
                }
                if (performance.now()-last>300) {
                    last=performance.now(); send({type:"review-progress",ticket,read,total});
                }
            },3,null,readBatch);
        }
        if (!signal.aborted) send({type:"review-result",ticket,matches,errors,rows:[...counts.values()]});
    }

    function customProperties(uid,values,definitions=customDefinitions){
        if(!definitions.length)return [];
        const fields=Object.create(null);
        fields.uid=uid;
        for(const [name,value] of values)fields[name.toLowerCase()]=value.trim().toLowerCase();
        const result=[];
        for(const definition of definitions){
            const source=fields[definition.field];
            if(!source||!definition.accept(fields))continue;
            const text=definition.values?.has(source)?definition.values.get(source):definition.fallback||undefined;
            if(text!==undefined)result.push([definition.name,text,true,definition.id]);
        }
        return result;
    }

    async function commonAttributes(command) {
        const wanted = common = command;
        const { catalog, axis } = projection;
        const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (const id of command.ids) {
            const offset=(id&65535)*6, stored=catalog.chunks[id>>>16].bounds;
            for (let i=0; i<3; i++) {
                bounds[i] = Math.min(bounds[i], stored[offset+i]);
                bounds[i+3] = Math.max(bounds[i+3], stored[offset+i+3]);
            }
        }
        const object = {axis,bounds,count:command.ids.length};
        send({type:"object-bounds",ticket:command.ticket,object});
        if(command.values){
            send({type:"object-common",ticket:command.ticket,object,values:command.values});
            return;
        }
        let commonRows;
        const selected=new Map();
        for(const id of command.ids){
            const item=catalog.info(id);
            selected.set(item.uid,item.parts);
        }
        const visit=(uid,values)=>{
            if(wanted!==common)return false;
            const entries=[...values,["Partes",String(selected.get(uid))],...customProperties(uid,values)];
            const rows=new Map(entries.map(row=>[row[2]?"custom:"+row[3]:"physical:"+row[0],row]));
            if(!commonRows)commonRows=rows;
            else for(const [key,row] of commonRows)if(rows.get(key)?.[1]!==row[1])commonRows.delete(key);
            return commonRows.size>0;
        };
        if(command.attributes){
            try { await attributes.lookupMany(selected.keys(),()=>wanted!==common,visit); }
            catch { for(const uid of selected.keys())if(!visit(uid,[]))break; }
        }else for(const uid of selected.keys())if(!visit(uid,[]))break;
        if (wanted === common) send({ type: "object-common", ticket: command.ticket, object, values: [...(commonRows?.values()??[])] });
    }

    function setExclusions(uids) {
        excludedUids=new Set(uids);
        excludedWords=new Set([...excludedUids].map(uid=>Number.parseInt(uid,16)));
        recentQueries.clear();
    }
    function excludedObject(id, view=projection) {
        if(!excludedWords.size)return false;
        const {catalog}=view;
        return excludedWords.has(catalog.chunks[id>>>16].uid[(id&65535)*4])&&excludedUids.has(catalog.info(id).uid);
    }
    const allowObject = id => !omit.has(id) && (!isolated || isolated.has(id)) && !excludedObject(id);

    async function warmNodes(command) {
        if (!projection || partial || processing || prefetch) return;
        const controller = new AbortController();
        prefetch = controller;
        let reading=false;
        try {
            const plan = meshes.plan(projection, command.camera, 6, 0, undefined, allowObject,0,command.clip,0,command.aspects,command.minimumPixels);
            let curves = 0, surfaces = 0;
            const upcoming=[];
            for (const group of plan.groups) {
                if (controller.signal.aborted || (curves >= 2 && surfaces >= 2)) break;
                if (cache.has(group.path)) continue;
                if (group.procedural ? curves >= 2 : surfaces >= 2) continue;
                if (group.procedural) curves++; else surfaces++;
                upcoming.push(group);
            }
            if(!upcoming.length)return;
            reading=true;send({type:"prefetch-state",active:true});
            let cursor=0;
            async function lane(){
                while(cursor<upcoming.length&&!controller.signal.aborted){
                    const group=upcoming[cursor++];
                    await loadNode(group.path,group.procedural?procedurals:meshes,controller.signal).catch(()=>{});
                }
            }
            await Promise.all([lane(),lane()]);
        } finally {
            if(prefetch===controller)prefetch=null;
            if(reading)send({type:"prefetch-state",active:false});
        }
    }

    async function updateScenes() {
        if (processing) return;
        processing = true;
        let running;
        try {
            while (latestScene) {
                const command = running = latestScene;
                const report=command.port?(message,transfer)=>command.port.postMessage(message,transfer??[]):send;
                const start = performance.now();
                const detail = command.detail ?? 0;
                const coverage = expansion >= 4 ? Math.min(8, expansion) : 0;
                const extraScale = expansion + coverage + detail * Math.min(4, expansion);
                const close = command.close;
                const opening = partial;
                const completeVideo=command.video&&!!command.camera.videoFrusta;
                const allow=completeVideo?(excludedWords.size?id=>!excludedObject(id):undefined):allowObject;
                // Publish the first navigable scene before spending the expanded background budget.
                const initial = command.progressive && !completeVideo;
                const plan = meshes.plan(projection, command.camera, command.pixels, detail, close?.id, allow, opening ? 0 : coverage, command.clip,0,command.aspects,command.minimumPixels,initial);
                if(opening&&projection.catalog.count>=128000)plan.groups=meshes.openingGroups(plan.groups,command.camera,plan.axis);
                if (opening) plan.groups = plan.groups.slice(0, projection.catalog.count>=128000?18:12);
                const retained=resolveResidency(command,plan);
                const upgrades = close && allowObject(close.id) ? meshes.closeGroups(projection, close.id, memoryGiB,command.aspects,command.clip) : [];
                const neighbors = !opening && command.progressive ?
                    meshes.neighborhoodGroups(projection,plan.closeNeighbors,memoryGiB,command.aspects,command.clip) : [];
                for (const group of upgrades) group.upgrade = "focus";
                for (const group of neighbors) group.upgrade = "neighbor";
                // Consume overlapping resident nodes before misses evict them.
                const resident = [], missing = [], target=[];
                for (const group of completeVideo?[]:plan.groups) {
                    const containsTarget=close&&[...group.parts.values()].some(part=>part.objectId===close.id);
                    (containsTarget?target:cache.has(group.path)?resident:missing).push(group);
                }
                // Give the equipment its own lanes. Sharing an in-flight node
                // still lets a surrounding batch join the same read.
                const focusFiles=new Set(upgrades.map(group=>group.path));
                const splitFocus=focusFiles.size>1&&command.workers>1;
                const targetPass=splitFocus?upgrades.concat(target):[];
                const expectedFocus=new Map();
                for(const group of upgrades.concat(target))for(const part of group.parts.values()){
                    if(part.objectId!==close?.id)continue;
                    const key=geometryKey(part.objectId,part.partId);
                    expectedFocus.set(key,Math.max(expectedFocus.get(key)??0,part.count??0));
                }
                const primary = (splitFocus?[]:target).concat(resident,missing), order = completeVideo?
                    [...meshes.backgroundGroups(plan,()=>false,true)].flat():[...retained.refreshed.values()];
                if(!splitFocus&&upgrades.length)order.push(upgrades[0]);
                let nearCursor=0;
                for (let i=0; !completeVideo&&i<primary.length; i++) {
                    order.push(primary[i]);
                    if (i>=5 && i%4===1 && nearCursor<neighbors.length) order.push(neighbors[nearCursor++]);
                }
                order.push(...neighbors.slice(nearCursor));
                const active = () => command === latestScene;
                const canOcclude=command.progressive&&command.occlusion&&command.camera.frustum&&!opening&&!command.video&&!command.clip;
                const status = { planned: plan.parts, eligible: plan.eligible, procedural: plan.procedural,
                    proceduralPlanned: plan.proceduralPlanned, proceduralParts: 0, proceduralTriangles: 0,
                    proceduralDeferred: 0, proceduralOmitted: 0, proceduralReused: 0, firstProcedural: null,
                    groups: order.length+targetPass.length, completed: 0, parts: 0, triangles: 0, omitted: 0,
                    errors: 0, hits: 0, bytes: 0, first: null, refinedMeshes: 0, refinedProcedurals: 0, additionalNodes: 0, additionalParts: 0, focusedParts: 0, focusedTriangles: 0,
                    close: close ?? null, detail, firstDetail:null, focusExpected:expectedFocus.size, focusElapsed:null, neighborParts:0, backgroundParts:0, backgroundTriangles:0,
                    incremental:retained.incremental,reusedParts:retained.parts.size,newParts:0,uploadedBytes:0,occludedParts:0,occlusionMs:0,meshPackMs:0,geometryBundles:0,geometryBundledNodes:0 };
                const deferred = new Map(), pendingNodes = new Map(), focusedReady=new Set();
                const completedFocus=new Set();
                const occluderBatches=new Set(canOcclude&&retained.incremental?
                    command.residency.batches.filter(id=>batchCatalog.get(id)?.occluders):[]);
                const tested=new Map(), occluded=new Set();
                let cover, addedOccluders=0, capturedFaces=0, earlyCover=false;
                let residentBytes=retained.bytes, backgroundStopped=false;
                for(const quality of retained.parts.values()){
                    status.parts++;status.triangles+=quality.triangles;
                    if(quality.procedural){status.proceduralParts++;status.proceduralTriangles+=quality.triangles;}
                }
                status.refreshNodes=retained.refreshed.size;status.refreshErrors=0;
                report({ type:"scene-start",request:command.request,origin:plan.origin,evicted:retained.evicted,...status });

                function refreshCover(){
                    if(!canOcclude||!occluderBatches.size)return;
                    const start=performance.now(), mask=loadOcclusion.mask(command.camera);
                    const lens=command.camera.frustum;
                    const cutoff=rays.pixelCutoff(lens.origin,lens.forward,lens.focal,command.minimumPixels,
                        lens.parallel?command.camera.width/(2*lens.parallel[0]):0,rays.curveDetail(lens.distance));
                    let polygons=0;
                    for(const id of occluderBatches){
                        if(mask.full||polygons>=512)break;
                        const batch=batchCatalog.get(id);
                        if(!batch?.occluders||invalidated.has(batch.path)&&invalidated.get(batch.path)!==batch.stamp)continue;
                        for(const {objectId,partId,aspect,bounds,faces} of batch.occluders){
                            const key=geometryKey(objectId,partId), current=retained.parts.get(key);
                            if(current?.batchId!==id||!allowObject(objectId)||command.aspects?.has(aspect)||
                                cutoff?.(bounds,0,current.procedural))continue;
                            for(const face of faces){mask.add(face);if(++polygons>=512||mask.full)break;}
                            if(polygons>=512||mask.full)break;
                        }
                    }
                    cover=mask.covered?mask:null;
                    addedOccluders=0;tested.clear();
                    status.occlusionMs+=performance.now()-start;
                }

                function isOccluded(part,group){
                    if(!cover||group.upgrade==="focus"||group.refresh||part.objectId===close?.id)return false;
                    const id=part.objectId;
                    if(tested.has(id))return tested.get(id);
                    if(tested.size>=3500)return false;
                    const {chunks}=projection.catalog, b=chunks[id>>>16].bounds, at=(id&65535)*6, y=plan.axis, z=3-y;
                    const hidden=cover.hides([b[at],b[at+y],b[at+z],b[at+3],b[at+y+3],b[at+z+3]]);
                    tested.set(id,hidden);
                    return hidden;
                }

                function markFocus(group,key,triangles) {
                    if((group.upgrade==="focus"||close&&key.startsWith(close.id+"/"))&&!focusedReady.has(key)){
                        focusedReady.add(key);status.focusedParts++;status.focusedTriangles+=triangles;
                        status.firstDetail??=performance.now()-start;
                    }
                    if(triangles>=(expectedFocus.get(key)??Infinity)){
                        completedFocus.add(key);
                        if(completedFocus.size===expectedFocus.size)status.focusElapsed??=performance.now()-start;
                    }
                }

                function adequate(part,procedure) {
                    if(!command.progressive)return;
                    const current=retained.parts.get(geometryKey(part.objectId,part.partId));
                    if(!current || current.procedural!==!!procedure)return;
                    return (procedure ? (current.near||!part.near) && current.scale*1.45>=(part.scale??plan.pixelsPerUnit) :
                        current.triangles>=part.count) ? current : undefined;
                }
                function missingParts(group,checkOcclusion=false) {
                    if(!command.progressive||!retained.parts.size&&!cover)return group;
                    let parts;
                    for(const [id,part] of group.parts){
                        const current=adequate(part,group.procedural);
                        const hidden=!current&&checkOcclusion&&isOccluded(part,group);
                        if(current||hidden){
                            if(!parts){
                                parts=new Map();
                                for(const [priorId,priorPart] of group.parts){
                                    if(priorId===id)break;
                                    parts.set(priorId,priorPart);
                                }
                            }
                            if(current)markFocus(group,geometryKey(part.objectId,part.partId),current.triangles);
                            if(hidden){
                                occluded.add(id);status.occludedParts=occluded.size;
                            }
                        }else if(parts)parts.set(id,part);
                    }
                    return parts?{...group,parts}:group;
                }

                function emit(batch, group, stage = "base") {
                    if (!batch?.parts) return;
                    const { vertices, colors, indices, normals, opaque, partBounds, partEnds, objectIds, partIds, aspects } = batch;
                    const buffers = [vertices.buffer, colors.buffer, indices.buffer, partBounds.buffer, partEnds.buffer, objectIds.buffer, aspects.buffer];
                    if (partIds) buffers.push(partIds.buffer);
                    if (normals) buffers.push(normals.buffer);
                    let objectBounds;
                    if(command.progressive){
                        const {chunks}=projection.catalog, axis=plan.axis, vertical=3-axis;
                        const [x,y,z]=plan.origin;
                        for(let i=0;i<objectIds.length;i++){
                            const id=objectIds[i], chunk=chunks[id>>>16], slot=id&65535;
                            if(!chunk||chunk.parts[slot]<2)continue;
                            objectBounds??=partBounds.slice();
                            const at=i*6, b=chunk.bounds, src=slot*6;
                            objectBounds[at]=b[src]-x;
                            objectBounds[at+1]=b[src+axis]-y;
                            objectBounds[at+2]=b[src+vertical]-z;
                            objectBounds[at+3]=b[src+3]-x;
                            objectBounds[at+4]=b[src+axis+3]-y;
                            objectBounds[at+5]=b[src+vertical+3]-z;
                        }
                        if(objectBounds)buffers.push(objectBounds.buffer);
                    }
                    const bytes=buffers.reduce((total,buffer)=>total+buffer.byteLength,0);
                    if(completeVideo && residentBytes+bytes>command.videoBudget){
                        status.capacityLimited=true;return;
                    }
                    if (stage==="background" && residentBytes+bytes>residencyLimit) {
                        backgroundStopped=true;return;
                    }
                    if(retained.incremental && residentBytes+bytes>residencyLimit+foregroundReserve){
                        status.capacityLimited=true;return;
                    }
                    residentBytes+=bytes;
                    status.newParts+=batch.parts;status.uploadedBytes+=bytes;
                    const batchId=command.progressive ? ++nextBatchId : undefined;
                    const record=command.progressive ? recordBatch(batch,group,plan,bytes) : null;
                    let replaces=!!group.upgrade;
                    if(record){
                        if(canOcclude&&capturedFaces<768){
                            // An approximate mesh LOD must not hide something that a door or window reveals.
                            const occluders=loadOcclusion.capture(batch,plan.origin,(objectId,partId)=>{
                                if(group.procedural)return true;
                                let final=false;
                                projection.catalog.geometryParts(objectId,(row,at)=>{
                                    if(row[at]!==partId||row[at+6]>>>31)return;
                                    final=group.path===`lod${row[at+6]>>>8&255}nodes/${row[at+4]}.bytes`;
                                });
                                return final;
                            },768-capturedFaces);
                            if(occluders.length){
                                record.occluders=occluders;
                                for(const part of occluders)capturedFaces+=part.faces.length;
                                occluderBatches.add(batchId);addedOccluders++;
                            }
                        }
                        batchCatalog.set(batchId,record);
                        for(const [key,quality] of record.parts){
                            quality.batchId=batchId;
                            const old=retained.parts.get(key);
                            if(old){
                                replaces=true;status.parts--;status.triangles-=old.triangles;
                                if(old.procedural){status.proceduralParts--;status.proceduralTriangles-=old.triangles;}
                            }
                            retained.parts.set(key,quality);
                            markFocus(group,key,quality.triangles);
                        }
                    } else if(group.upgrade==="focus"){
                        status.focusedParts+=batch.parts;status.focusedTriangles+=indices.length/3;
                    }
                    if (status.first === null) {status.first = performance.now() - start;status.firstNode=group.path;}
                    status.parts += batch.parts;
                    status.triangles += indices.length / 3;
                    const refining=stage!=="base"||!!group.upgrade;
                    if (group.upgrade && status.firstDetail===null) status.firstDetail=performance.now()-start;
                    if(group.upgrade==="neighbor") status.neighborParts+=batch.parts;
                    if (stage==="background") {
                        status.backgroundParts+=batch.parts;
                        status.backgroundTriangles+=indices.length/3;
                    }
                    if (group.procedural) {
                        if (status.firstProcedural === null) status.firstProcedural = performance.now() - start;
                        status.proceduralParts += batch.parts;
                        status.proceduralTriangles += indices.length / 3;
                        if (refining) status.refinedProcedurals += batch.parts;
                    } else if (refining) status.refinedMeshes += batch.parts;
                    let bounds=record?.bounds.map((v,i)=>v-plan.origin[i%3]);
                    if(completeVideo){
                        bounds=new Float32Array(6);
                        rays.collectBounds(partBounds,bounds,0,0,partBounds.length);
                    }
                    report({ type: "scene-batch", request: command.request,
                        batch:{vertices,colors,indices,normals,opaque,partBounds,partEnds,objectIds,partIds,aspects,
                            bounds,objectBounds,procedural:!!group.procedural},batchId,
                        upgrade:replaces,early:!!group.upgrade&&command.progressive},buffers);
                }

                function reportOmissions(batch, group) {
                    status.omitted += batch.omitted;
                    if (!group.procedural) return;
                    status.proceduralOmitted += batch.omitted;
                    status.proceduralReused += batch.reused;
                    if (batch.lastError) {
                        const uid=batch.rejectedPart!=null?projection.catalog.info(batch.rejectedPart).uid:"";
                        status.lastError = `${group.path} · ${uid} · ${batch.lastError}`;
                    }
                }

                async function loadGroups(groups, stage = "base", lanes=command.workers) {
                    const bundle = remote?.network && lanes >= 2 && stage === "background"
                        ? batchGeometry(command.controller?.signal, status) : null;
                    let cursor = 0;
                    async function lane() {
                        while (active() && !backgroundStopped && !(completeVideo&&status.capacityLimited) && cursor < groups.length) {
                            let group=missingParts(groups[cursor++],true);
                            if(!group.parts.size){status.completed++;continue;}
                            const reader = group.procedural ? procedurals : meshes;
                            let batch;
                            try {
                                let loading=pendingNodes.get(group.path);
                                if(!loading) {
                                    loading=loadNode(group.path,reader,command.controller?.signal,bundle)
                                        .finally(()=>pendingNodes.delete(group.path));
                                    pendingNodes.set(group.path,loading);
                                }
                                const { node, hit } = await loading;
                                if (!active()) return;
                                status.hits += Number(hit);
                                if (!hit) status.bytes += node.compressed;
                                group={...missingParts(group),stamp:node.stamp};
                                if(!group.parts.size){status.completed++;continue;}
                                const diskKey=preparedDisk&&!plan.clip&&!opening&&stage!=="background"&&(detail>0||command.video)&&
                                    preparedMeshes.key(modelKey,group.path,node.stamp,group,plan);
                                if(diskKey&&(reusePrepared||preparedKeys.has(diskKey)))batch=await preparedMeshes.get(diskKey,group).catch(()=>null);
                                if(!active())return;
                                if(batch)status.preparedMeshHits=(status.preparedMeshHits??0)+1;
                                else{
                                    const packing = performance.now();
                                    batch=reader.pack(node,group,plan);
                                    status.meshPackMs += performance.now() - packing;
                                    if(diskKey)try{
                                        if(preparedMeshes.store(preparedDisk,diskKey,batch)){
                                            if(preparedKeys.size>=96)preparedKeys.delete(preparedKeys.values().next().value);
                                            preparedKeys.add(diskKey);
                                        }
                                    }catch{}
                                }
                                reportOmissions(batch, group);
                                if(group.refresh&&batch.omitted)status.refreshErrors++;
                                if (batch.deferred?.size) {
                                    if (stage==="base") deferred.set(group.path, batch.deferred);
                                    status.proceduralDeferred += batch.deferred.size;
                                }
                                if (stage==="extra") {
                                    status.additionalNodes++;
                                    status.additionalParts += batch.parts;
                                }
                            } catch (error) {
                                if (!active()) return;
                                status.errors++;
                                if(group.refresh)status.refreshErrors++;
                                status.omitted += group.parts.size;
                                if (group.procedural) status.proceduralOmitted += group.parts.size;
                                status.lastError = `${group.path} · ${error.message}`;
                            }
                            status.completed++;
                            emit(batch,group,stage);
                            if(!cover&&!earlyCover&&addedOccluders>=3){earlyCover=true;refreshCover();}
                            if (stage==="background") await pause(0);
                        }
                    }
                    await Promise.all(Array.from({ length: Math.min(lanes, groups.length) }, lane));
                }

                refreshCover();
                const focusLanes=targetPass.length?Math.min(targetPass.length,Math.max(1,command.workers-1),2):0;
                const focusJob=loadGroups(targetPass,"base",focusLanes);
                if(command.workers===1)await focusJob;
                await Promise.all([focusJob,loadGroups(order,"base",Math.max(1,command.workers-focusLanes))]);
                if (!active()) continue;
                const base = { elapsed: performance.now() - start, parts: status.parts,
                    proceduralParts: status.proceduralParts, bytes: status.bytes };
                report({ type: "scene-base", request: command.request, base, ...status });
                if (opening||completeVideo) {
                    report({ type: "scene-end", request: command.request, elapsed: performance.now() - start, base, ...status });
                    latestScene = null;
                    continue;
                }
                // Present a complete base before starting additions or switching to a new camera request.
                await pause(32);
                if (!active()) continue;
                if(addedOccluders)refreshCover();
                const residentRefinements = meshes.refinementGroups(plan.meshDeferred.filter(({part})=>!adequate(part,false)), path => cache.has(path),
                    expansion * 35_000, expansion * 200);
                const jobs = [];
                for (const group of plan.groups) {
                    const node = cache.get(group.path);
                    if (!node) continue;
                    const parts = group.procedural ? deferred.get(group.path) : residentRefinements.get(group.path)?.parts;
                    if (parts) jobs.push({ path: group.path, procedural: group.procedural, parts });
                }
                if (jobs.length) {
                    let remainingCurves = expansion * 47_500;
                    for (const candidate of jobs) {
                        if (!active()) break;
                        const job=missingParts(candidate,true);
                        if(!job.parts.size)continue;
                        if (job.procedural && remainingCurves === 0) continue;
                        const node = cache.get(job.path);
                        if (!node) continue;
                        try {
                            const reader = job.procedural ? procedurals : meshes;
                            const packing = performance.now();
                            const batch = reader.pack(node, { ...job, triangleLimit: remainingCurves, refining: true }, plan);
                            status.meshPackMs += performance.now() - packing;
                            reportOmissions(batch, job);
                            if (job.procedural) {
                                remainingCurves -= batch.indices.length / 3;
                                status.proceduralDeferred -= job.parts.size - batch.deferred.size;
                            }
                            emit(batch, {...job,stamp:node.stamp}, "resident");
                        } catch (error) {
                            status.lastError = `${job.path} · ${error.message}`;
                            status.omitted += job.parts.size;
                        }
                        await pause(0);
                    }
                }
                if (!active()) continue;
                // A separate, bounded pass also loads visible nodes that did not fit in the base.
                const nextMeshes = [...meshes.refinementGroups(plan.meshExtra.filter(({part})=>!adequate(part,false)), () => true,
                    extraScale * 30_000, extraScale * 190, 4 + extraScale * 3).values()];
                const nextCurves = [];
                const curveLimit = extraScale * 240;
                let remaining = curveLimit;
                const faces = extraScale * 30_000;
                for (const group of plan.curveExtra) {
                    if (!remaining || nextCurves.length === 2 + extraScale * 2) break;
                    const parts = new Map();
                    const count = Math.min(remaining, 110, group.parts.size);
                    for (const pair of group.parts) {
                        if(!adequate(pair[1],true))parts.set(...pair);
                        if (parts.size === count) break;
                    }
                    if(parts.size)nextCurves.push({ ...group, parts, triangleLimit: Math.floor(faces * parts.size / curveLimit) });
                    remaining -= parts.size;
                }
                const extra = [];
                for (let i = 0; i < Math.max(nextMeshes.length, nextCurves.length); i++) {
                    if (nextMeshes[i]) extra.push(nextMeshes[i]);
                    if (nextCurves[i]) extra.push(nextCurves[i]);
                }
                status.groups += extra.length;
                await loadGroups(extra, "extra");
                if (!active()) continue;
                const foregroundElapsed=performance.now()-start;
                const backgroundPending=command.progressive&&!status.refreshErrors&&residentBytes<residencyLimit;
                report({ type:"scene-end", request:command.request, elapsed:foregroundElapsed, base,...status,backgroundPending });
                if(publishCatalog){
                    setTimeout(publishCatalog,250);
                    publishCatalog=null;
                }
                if (backgroundPending) {
                    // A moving camera can supersede this pass before it scans the wider view.
                    await pause(180);
                    if (!active()) continue;
                    if(addedOccluders)refreshCover();
                    const expanded=meshes.plan(projection,command.camera,command.pixels,0,undefined,allowObject,0,command.clip,
                        Math.min(120_000,24_000+expansion*12_000),command.aspects,command.minimumPixels);
                    const backlog=meshes.backgroundGroups(expanded,part=>retained.parts.has(geometryKey(part.objectId,part.partId)));
                    function reportBackground(done) {
                        report({type:"scene-background",request:command.request,backgroundDone:done,
                            backgroundPending:!done,backgroundElapsed:performance.now()-start-foregroundElapsed,
                            backgroundParts:status.backgroundParts,backgroundTriangles:status.backgroundTriangles,
                            backgroundOmitted:status.omitted,backgroundErrors:status.errors,backgroundBytes:residentBytes,
                            backgroundLimited:backgroundStopped,parts:status.parts,triangles:status.triangles,proceduralParts:status.proceduralParts,
                            geometryBundles:status.geometryBundles,geometryBundledNodes:status.geometryBundledNodes,meshPackMs:status.meshPackMs,
                            newParts:status.newParts,uploadedBytes:status.uploadedBytes,
                            occludedParts:status.occludedParts,occlusionMs:status.occlusionMs});
                    }
                    for(const wave of backlog) {
                        if (!active() || backgroundStopped) break;
                        await loadGroups(wave,"background");
                        if (!active()) break;
                        reportBackground(false);
                    }
                    if(active())reportBackground(true);
                }
                if (active()) latestScene = null;
            }
        } catch(error){
            if(latestScene===running)latestScene=null;
            if(running?.port)running.port.postMessage({type:"error",message:error.message});
            else throw error;
        } finally { processing = false; }
    }

    function estimateGround(groundProjection, viewport) {
        const { frame, axis, catalog } = groundProjection;
        const representative = planner.fitCamera(frame, viewport.width, viewport.height);
        const visible = planner.visible(groundProjection, representative, 0, 32);
        const heights = [];
        for (const item of visible.items) {
            if (!(item.flags & 1)) continue;
            const chunk = catalog.chunks[item.id >>> 16], at = (item.id & 65535) * 6 + 3 - axis;
            const size = Math.min(item.x1 - item.x0, item.y1 - item.y0);
            if (size >= 10 && chunk.bounds[at + 3] - chunk.bounds[at] <= size * .1) heights.push(chunk.bounds[at + 3]);
        }
        heights.sort((a, b) => a - b);
        return heights[Math.floor(heights.length * .25)] ?? catalog.extent[3 - axis];
    }

    function announce(view, start, viewport,stamp,indexCache=false,indexPhases) {
        projection = view;
        selectionView = assemblies = null;
        const {catalog}=view;
        uidBuckets = null;
        partial = false;
        reusePrepared=indexCache;
        readyModel={ type: "ready", aspects:[...catalog.aspects], objects: catalog.count, parts: catalog.parts, procedural: catalog.procedural,
            frame: projection.frame, ground: estimateGround(projection, viewport), axis: projection.axis, extent: Array.from(catalog.extent),
            geometryParts: catalog.geometryCount, elapsed: performance.now() - start,stamp,indexCache,indexPhases };
        send(readyModel);
    }

    function reviewIdentityValues(command){
        const {catalog}=projection;
        return command.values.map(value=>command.resolve?findUid(value,command.values.length>4)?.id??null:
            Number.isInteger(value)&&value>=0&&value<catalog.count?catalog.info(value).uid:null);
    }

    function connectVideo(port){
        if(videoPort||partial||!readyModel||!projection?.catalog.geometryRows){
            port.postMessage({type:"error",message:"El lector de la maqueta no está disponible para exportar."});
            port.close();return;
        }
        videoPort=port;
        port.onmessage=async ({data:command})=>{
            if(videoPort!==port)return;
            try{
                if(command.type==="open")port.postMessage(readyModel);
                else if(command.type==="review-identity")port.postMessage({type:"review-identity",ticket:command.ticket,values:reviewIdentityValues(command)});
                else if(command.type==="scene"){
                    prefetch?.abort();latestScene?.controller?.abort();
                    latestScene={...command,port,controller:new AbortController()};
                    await updateScenes();
                }
            }catch(error){port.postMessage({type:"error",message:error.message});}
        };
    }

    function sendView(type, request, view, extra = {}) {
        const packed = planner.packView(view);
        send({ type, request, ...packed, ...extra }, [packed.coords.buffer, packed.ids.buffer, packed.types.buffer]);
    }

    self.onmessage = async event => {
        const command = event.data;
        try {
            if(command.type==="video-session")connectVideo(event.ports[0]);
            else if(command.type==="video-close"&&videoPort){
                if(latestScene?.port===videoPort){latestScene.controller.abort();latestScene=null;}
                videoPort.close();videoPort=null;
            }
            else if (command.type === "open") {
                const start = performance.now();
                remote = command.remote ?? null;
                if(command.excludedUids?.length)setExclusions(command.excludedUids);
                modelKey=remote?.base.split("/").at(-2)??"";
                if(modelKey&&memoryGiB>=4)preparedMeshes.open().then(db=>{preparedDisk=db;}).catch(()=>{});
                const indexCache=createCatalogCache(model);
                const stamp=remote?.stamp;
                const compressed=typeof CompressionStream==="function";
                const file=remote&&stamp?remote.base+(compressed?"catalog-gzip-v1":"catalog-v1"):null;
                const headers=file?{"X-PlantaMinima-Session":remote.session,"X-PlantaMinima-Index":stamp}:null;
                const previewFile=file?remote.base+"catalog-preview-v1":null;
                let previewShown=false, previewPayload;
                function publishPreview(view,parsed,continued,initial){
                    const {catalog}=view;
                    const camera=planner.fitCamera(view.frame,command.width,command.height);
                    sendView("preview",0,planner.visible(view,camera,command.pixels,undefined,excludedWords.size?id=>!excludedObject(id,view):undefined),
                        {camera,frame:view.frame,parsed,continued,elapsed:performance.now()-start,axis:view.axis,
                            geometry:!!initial,ground:estimateGround(view,command),extent:Array.from(catalog.extent)});
                }
                if(file&&command.retainGeometry&&memoryGiB>=4) {
                    try {
                        const readCached=async (address,limit)=>{
                            const cached=await fetch(address,{headers,mode:"same-origin",redirect:"error"});
                            const length=+cached.headers.get("Content-Length");
                            if(!cached.ok||length<8||length>limit)return null;
                            if(cached.headers.get("Content-Encoding")!=="gzip")return indexCache.decode(await cached.arrayBuffer());
                            let bytes=0;
                            const bounded=cached.body.pipeThrough(new TransformStream({
                                transform(chunk,controller){
                                    bytes+=chunk.byteLength;
                                    if(bytes>limit)throw new Error("El catálogo descomprimido excede su límite.");
                                    controller.enqueue(chunk);
                                }
                            }));
                            return indexCache.decode(await new Response(bounded).arrayBuffer());
                        };
                        const early=command.quiet?null:await readCached(previewFile,32*1024*1024).catch(()=>null);
                        if(early){
                            projection=early;partial=true;previewShown=true;
                            publishPreview(early,early.catalog.count,false,true);
                        }
                        const saved=(early||command.quiet||remote.sharedCatalog)?await readCached(file,indexCache.limit).catch(()=>null):null;
                        if(saved&&(!command.expectedStamp||command.expectedStamp===stamp)){
                            announce(saved,start,command,stamp,true);
                            return;
                        }
                        if(remote.sharedCatalog){
                            if(!command.quiet&&!previewShown){
                                const sample=await readCached(remote.base+"catalog-shared-preview-v1",32*1024*1024).catch(()=>null);
                                if(sample){
                                    projection=sample;partial=true;previewShown=true;
                                    publishPreview(sample,sample.catalog.count,false,true);
                                }
                            }
                            const shared=await readCached(remote.base+"catalog-shared-v1",indexCache.limit).catch(()=>null);
                            if(shared){
                                announce(shared,start,command,stamp,true,{shared:true});
                                return;
                            }
                        }
                    } catch { /* The source remains authoritative if a cached catalog is unavailable. */ }
                }
                let readStamp=stamp;
                const decode = async file => {
                    if(command.expectedStamp&&file.stamp!==command.expectedStamp)throw new Error("La revisión cambió durante la apertura.");
                    readStamp=file.stamp??stamp;
                    const result = await model.readModel(file.stream(), {
                        retainGeometry: command.retainGeometry,
                        extendedPreview:remote?.network===true,
                        progress: stats => send({ type: "progress", ...stats }),
                        preview: (sample, parsed, initial, continued) => {
                            if(command.quiet||(!continued&&previewShown))return;
                            const provisional = planner.buildProjection(sample);
                            if (initial) {
                                projection = planner.buildProjection(initial,continued?(projection?.axis??provisional.axis):provisional.axis);
                                partial = true;
                                if(!previewShown&&previewFile&&memoryGiB>=4)previewPayload=indexCache.encode(projection);
                            }
                            previewShown=true;
                            publishPreview(provisional,parsed,continued,initial);
                        }
                    });
                    if (result.stats.bytes !== file.size) throw new Error("La longitud leída difiere del archivo elegido.");
                    return result;
                };
                let result;
                if(!remote)result=await decode(command.file);
                else {
                    const delays=remote.network&&!command.quiet?[0,300,900,2000]:[0];
                    for(const delay of delays){
                        if(delay){send({type:"source-retry"});await pause(delay);}
                        try { result=await decodeRemote(command.file.url,decode);break; }
                        catch(error){if(delay===delays.at(-1))throw error;}
                    }
                }
                const projectionStart=performance.now(), projected=planner.buildProjection(result.catalog);
                announce(projected,start,command,readStamp,false,{...result.stats,projectionMs:performance.now()-projectionStart});
                if(file&&command.retainGeometry&&!command.video&&readStamp&&memoryGiB>=4){
                    if(previewPayload?.size<=32*1024*1024)fetch(previewFile,{method:"PUT",headers:{...headers,"X-PlantaMinima-Index":readStamp},
                        mode:"same-origin",redirect:"error",body:previewPayload}).catch(()=>{});
                    publishCatalog=async()=>{
                        try {
                            const payload=indexCache.encode(projected);
                            const put=(address,body)=>fetch(address,{method:"PUT",headers:{...headers,"X-PlantaMinima-Index":readStamp},
                                mode:"same-origin",redirect:"error",body});
                            if(payload){
                                const saved=compressed?await new Response(payload.stream().pipeThrough(new CompressionStream("gzip"))).blob():payload;
                                const response=await put(file,saved);
                                send({type:"index-saved",saved:response.ok,status:response.status});
                            }
                        }catch{send({type:"index-saved",saved:false});}
                    };
                }
            } else if(command.type==="check-geometry"){
                await checkGeometry(command.batches).catch(()=>{});
            } else if(command.type==="clear-derived"&&remote){
                preparedKeys.clear();
                await Promise.allSettled([procedurals.clearPersistent(modelKey+"/"),preparedMeshes.clear(modelKey)]);
            } else if (command.type === "node-response") {
                const pending = pendingFiles.get(command.request);
                if (pending) {
                    pendingFiles.delete(command.request);
                    if (command.file) pending.resolve(command.file);
                    else pending.reject(new Error(command.error));
                }
            } else if (command.type === "prefetch" && !videoPort) {
                await warmNodes(command);
            } else if (command.type === "scene" && !videoPort && projection?.catalog.geometryRows) {
                prefetch?.abort();
                latestScene?.controller?.abort();
                command.controller = new AbortController();
                latestScene = command;
                await updateScenes();
            } else if (command.type === "scene-cancel" && !videoPort) {
                prefetch?.abort();
                latestScene?.controller?.abort();
                latestScene = null;
                if(command.dropReads){
                    for(const read of nodeReads.values())read.controller.abort();
                    nodeReads.clear();
                }
            } else if (command.type === "view" && projection) {
                sendView("view", command.request, planner.visible(projection, command.camera, command.pixels, undefined, allowObject));
            } else if(command.type==="review-publish-index"&&projection&&!partial){
                const stamp=readyModel?.stamp;
                if(!remote||!stamp||typeof CompressionStream!=="function")throw new Error("Abrí la maqueta con el lector local para publicar el índice.");
                const cache=createCatalogCache(model), catalog=cache.encode(projection);
                if(!catalog||catalog.size>cache.limit)throw new Error("El índice excede el presupuesto del formato compartido.");
                const sample=cache.encode(planner.buildProjection(projection.catalog.sample(12_000,true),projection.axis));
                if(!sample||sample.size>32*1024*1024)throw new Error("La vista general supera el presupuesto del índice compartido.");
                const compress=blob=>new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).blob();
                const [preview,full]=await Promise.all([compress(sample),compress(catalog)]);
                const size=new DataView(new ArrayBuffer(4));
                size.setUint32(0,preview.size,true);
                const body=new Blob([size.buffer,preview,full],{type:"application/octet-stream"});
                const response=await fetch(remote.base+"catalog-shared-v1",{
                    method:"PUT", headers:{"X-PlantaMinima-Session":remote.session,"X-PlantaMinima-Index":stamp,"Content-Type":"application/octet-stream"},
                    body, mode:"same-origin", redirect:"error"
                });
                const result=await response.json();
                if(!response.ok)throw new Error(result.error??"No se pudo publicar el índice.");
                send({type:"review-published-index",ticket:command.ticket,bytes:result.bytes});
            } else if(command.type==="review-spatial"&&projection&&!partial){
                const {catalog,axis}=projection, world=[0,axis,3-axis], values=[];
                const curveNodes=new Map();
                let curveParts=0;
                for(const id of command.ids.slice(0,timelineGeometryLimit)){
                    if(!Number.isInteger(id)||id<0||id>=catalog.count)continue;
                    const chunk=catalog.chunks[id>>>16], slot=id&65535, at=slot*6, box=chunk.bounds;
                    const bounds=[...world.map(i=>box[at+i]),...world.map(i=>box[at+i+3]),!!(chunk.flags[slot]&2)];
                    values.push([id,bounds]);
                    if(!bounds[6]||curveParts>=3072)continue;
                    const uid=chunk.uid.subarray(slot*4,slot*4+4);
                    catalog.geometryParts(id,(row,part)=>{
                        if(!(row[part+6]>>>31)||curveParts>=3072)return;
                        const path=`proceduralnodes/${row[part+2]}.bytes`, partId=row[part];
                        let entries=curveNodes.get(path);
                        if(!entries){
                            if(curveNodes.size>=48&&!cache.has(path))return;
                            entries=[];curveNodes.set(path,entries);
                        }
                        entries.push({id:partId,key:meshes.key(...uid,partId),bounds});
                        curveParts++;
                    });
                }
                const nodes=[...curveNodes], signal=AbortSignal.timeout(6500);
                let cursor=0;
                const lane=async()=>{
                    for(;cursor<nodes.length&&!signal.aborted;){
                        const [path,entries]=nodes[cursor++];
                        try {
                            const {node}=await loadNode(path,procedurals,signal);
                            for(const entry of entries)try {
                                const record=node.records.get(entry.key), line=record&&procedurals.centerline(node,record,axis);
                                if(line)(entry.bounds[7]??=[]).push([entry.id,line]);
                            } catch { /* The planar reveal remains available for this shape. */ }
                        } catch { /* Date assignment is independent of precise shape metadata. */ }
                    }
                };
                await Promise.all(Array.from({length:Math.min(3,nodes.length)},lane));
                send({type:"review-spatial-result",ticket:command.ticket,values});
            } else if (command.type === "review-native-parts" && projection && !partial) {
                const rows=[];
                for(const uid of command.uids){const id=findUidId(uid,true);if(id<0)continue;
                    projection.catalog.geometryParts(id,(row,at,aspect)=>rows.push([uid,row[at],row[at+6]>>>31?21:20,aspect]));}
                send({type:"review-identity",ticket:command.ticket,values:rows});
            } else if (command.type === "review-identity" && projection && !partial) {
                const values=reviewIdentityValues(command);
                send({type:"review-identity",ticket:command.ticket,values});
            } else if (command.type === "review-data" && projection && !partial) {
                try { await reviewAttributes(command); }
                catch(error) { send({type:"review-error",ticket:command.ticket,message:error.message}); }
            } else if (command.type === "review-cancel") {
                reviewJob?.abort();
            } else if (command.type === "common-cancel") {
                common = null;
            } else if (command.type === "selection-scope") {
                assemblyRequests = new Set(command.ids);
                if (command.read != null && assemblyRequests.has(command.read)) void selectionAssembly(command.read);
            } else if (command.type==="custom-definitions" && projection){
                const engine=createFilterEngine();
                for(const key of recentQueries.keys())if(key.startsWith('["attribute",'))recentQueries.delete(key);
                customDefinitions=command.definitions.map(item=>({...item,field:item.field.toLowerCase(),accept:item.filter?engine.compile(item.filter).test:()=>true}));
            } else if (command.type === "object" && projection) {
                common = null;
                const { ticket, id } = command;
                const object = projection.catalog.info(id);
                send({ type: "object", ticket, object, axis: projection.axis });
                if (!object || !command.attributes) return;
                try {
                    const values = await attributes.lookup(object.uid);
                    send({ type: "object-attributes", ticket, values:values.concat(customProperties(object.uid,values)) });
                    if (command.assembly && assemblyRequests.has(id)) void selectionAssembly(id, values);
                } catch {
                    send({ type: "object-attributes", ticket, unavailable: true });
                }
            } else if (command.type === "visibility") {
                omit = new Set(command.hidden);
                isolated = command.isolated ? new Set(command.isolated) : null;
            } else if(command.type==="exclusions"){
                setExclusions(command.uids);
            } else if (command.type === "common" && projection) {
                await commonAttributes(command);
            } else if (command.type === "search-cancel") {
                search?.abort();
            } else if ((command.type === "search-attributes" || command.type === "search-uids" || command.type === "search-attribute-value") && projection && !partial) {
                try { await (command.type === "search-uids" ? searchUids(command) : searchAttributes(command)); }
                catch (error) { send({ type: command.attribute ? "attribute-error" : "search-error", ticket: command.ticket, message: error.message }); }
            } else if (command.type === "select-search" && searchResult?.ticket === command.ticket) {
                const ids = Uint32Array.from(searchResult.ids);
                send({ type: "search-selection", ticket: command.ticket, ids }, [ids.buffer]);
            }
        } catch (error) {
            const message=error.message || String(error);
            if(command.type.startsWith("review-")&&command.ticket!=null)send({type:"review-error",ticket:command.ticket,message});
            else send({type:"error",stage:command.type,message});
        }
    };
}

if(typeof module==="object"&&module.exports)module.exports=createSearchPreview;
