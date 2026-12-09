function createPreparedMeshCache(){
    const storeName="batches", limit=4*1024*1024, maximum=192;
    let connection;
    function open(){
        if(!globalThis.indexedDB)return Promise.resolve(null);
        return connection??=new Promise(resolve=>{
            const request=indexedDB.open("PlantaMinimaPreparedMesh1",1);
            request.onupgradeneeded=()=>request.result.createObjectStore(storeName,{keyPath:"key"}).createIndex("used","used");
            request.onsuccess=()=>resolve(request.result);
            request.onerror=request.onblocked=()=>resolve(null);
        });
    }
    function key(model,path,stamp,group,scene){
        if(!model||!stamp||group.procedural||group.parts.size>1024)return null;
        let triangles=0;
        for(const {count} of group.parts.values())triangles+=count;
        if(triangles<4096||triangles>170_000)return null;
        return `${model}/${path}|${stamp}|${scene.axis}|${scene.origin.join(",")}|`+
            [...group.parts.values()].map(part=>[part.id,part.partId,part.color,part.count,part.aspect].join(",")).join(";");
    }
    async function get(key,group){
        const db=await open();
        if(!db)return null;
        const batch=await new Promise(resolve=>{
            const request=db.transaction(storeName).objectStore(storeName).get(key);
            request.onsuccess=()=>resolve(request.result?.batch??null);
            request.onerror=()=>resolve(null);
        });
        if(!batch||!group)return batch;
        const parts=[...group.parts.values()].sort((a,b)=>(b.color>>>24)-(a.color>>>24));
        if(parts.length!==batch.partIds.length)return null;
        for(let i=0;i<parts.length;i++){
            if(parts[i].partId!==batch.partIds[i])return null;
            batch.objectIds[i]=parts[i].objectId;
        }
        return batch;
    }
    function store(db,key,batch){
        const bytes=[batch.vertices,batch.indices,batch.colors,batch.partBounds,batch.partEnds,batch.objectIds,batch.partIds,batch.aspects]
            .reduce((total,array)=>total+array.byteLength,0);
        if(bytes>limit||!batch.parts||batch.omitted)return;
        const table=db.transaction(storeName,"readwrite").objectStore(storeName);
        table.put({key,batch,used:Date.now()});
        const count=table.count();
        count.onsuccess=()=>{
            let stale=count.result-maximum;
            if(stale<=0)return;
            const request=table.index("used").openCursor();
            request.onsuccess=()=>{
                if(request.result&&stale-->0){request.result.delete();request.result.continue();}
            };
        };
        return true;
    }
    async function clear(model){
        const db=await open();
        if(db)db.transaction(storeName,"readwrite").objectStore(storeName)
            .delete(IDBKeyRange.bound(model+"/",model+"/\uffff"));
    }
    return {open,key,get,store,clear};
}
