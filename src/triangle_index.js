function buildTriangleTree(vertices, indices, bounds) {
    const count = indices.length / 3;
    const orderKeys = new Float64Array(count);
    const scale = [0, 1, 2].map(axis => 1023 / Math.max(1e-9, bounds[axis+3] - bounds[axis]));
    function spread(value) {
        value = (value | value << 16) & 0x030000ff;
        value = (value | value << 8) & 0x0300f00f;
        value = (value | value << 4) & 0x030c30c3;
        return (value | value << 2) & 0x09249249;
    }
    function mortonAxis(a, b, c, axis) {
        const center = (vertices[a+axis] + vertices[b+axis] + vertices[c+axis]) / 3;
        return spread(Math.min(1023, Math.max(0, (center - bounds[axis]) * scale[axis])) | 0);
    }
    for (let i=0; i<count; i++) {
        const a=indices[i*3]*3, b=indices[i*3+1]*3, c=indices[i*3+2]*3;
        const key=mortonAxis(a,b,c,0)+2*mortonAxis(a,b,c,1)+4*mortonAxis(a,b,c,2);
        orderKeys[i]=key*count+i;
    }
    orderKeys.sort();
    const order = Uint32Array.from(orderKeys, value => value % count);
    const leaves = 2 ** Math.ceil(Math.log2(Math.max(1, Math.ceil(count/16))));
    const boxes = new Float32Array(leaves * 12);
    for (let node=leaves; node<leaves*2; node++) {
        const at=node*6, start=Math.floor((node-leaves)*count/leaves), end=Math.floor((node-leaves+1)*count/leaves);
        for (let axis=0; axis<3; axis++) {
            boxes[at+axis]=Infinity;
            boxes[at+axis+3]=-Infinity;
        }
        for (let i=start; i<end; i++) {
            const first=order[i]*3;
            for (let corner=0; corner<3; corner++) {
                const vertex=indices[first+corner]*3;
                for (let axis=0; axis<3; axis++) {
                    const value=vertices[vertex+axis];
                    boxes[at+axis]=Math.min(boxes[at+axis],value);
                    boxes[at+axis+3]=Math.max(boxes[at+axis+3],value);
                }
            }
        }
    }
    for (let node=leaves-1; node>0; node--) {
        const at=node*6, child=at*2;
        for (let axis=0; axis<3; axis++) {
            boxes[at+axis]=Math.min(boxes[child+axis],boxes[child+axis+6]);
            boxes[at+axis+3]=Math.max(boxes[child+axis+3],boxes[child+axis+9]);
        }
    }
    return { boxes, order, leaves };
}

function createTriangleIndex() {
    const limit=8*1024*1024;
    let byResource=new WeakMap(), ready=new Map(), worker, pending, bytes=0, hits=0, disabled=false;
    function startWorker() {
        const script = [
            buildTriangleTree.toString(),
            "onmessage=({data})=>{try{const index=buildTriangleTree(data.vertices,data.indices,data.bounds);postMessage(index,[index.boxes.buffer,index.order.buffer]);}catch{postMessage(null);}};"
        ].join("\n");
        const url=URL.createObjectURL(new Blob([script],{type:"text/javascript"}));
        try {
            worker=new Worker(url);
            worker.onmessage=({data})=>{
                const record=pending;pending=null;
                if(!data||!record)return;
                record.index=data;
                record.bytes=data.order.byteLength+data.boxes.byteLength;
                while(bytes+record.bytes>limit&&ready.size){
                    const old=ready.keys().next().value;
                    ready.delete(old);bytes-=old.bytes;old.index=null;old.queries=0;
                }
                ready.set(record,true);bytes+=record.bytes;
            };
            worker.onerror=()=>{disabled=true;worker.terminate();worker=null;pending=null;};
        } finally { URL.revokeObjectURL(url); }
    }

    function lookup(batch, part, first, end) {
        if(disabled||!batch.resource||end-first<24_576||end-first>750_000||batch.vertices.byteLength>6*1024*1024)return null;
        let records=byResource.get(batch.resource);
        if(!records){records=new Map();byResource.set(batch.resource,records);}
        let record=records.get(part);
        if(!record){record={queries:0,index:null,bytes:0};records.set(part,record);}
        if(record.index){
            if(ready.keys().next().value===record&&ready.size>1){ready.delete(record);ready.set(record,true);}
            hits++;
            return record.index;
        }
        if(record.queries<3)record.queries++;
        if(record.queries===3&&!pending) {
            try {
                if(!worker)startWorker();
                const indices=batch.indices.slice(first,end);
                pending=record;
                record.queries++;
                worker.postMessage({vertices:batch.vertices,indices,bounds:batch.partBounds.slice(part*6,part*6+6)},[indices.buffer]);
            } catch {
                worker?.terminate();worker=null;pending=null;disabled=true;
            }
        }
        return null;
    }

    function clear() {
        worker?.terminate();worker=pending=null;
        byResource=new WeakMap();ready.clear();bytes=hits=0;
    }
    return { lookup, clear, status:()=>({indexes:ready.size,bytes,hits,pending:!!pending}) };
}

if(typeof module==="object"&&module.exports)module.exports=buildTriangleTree;
