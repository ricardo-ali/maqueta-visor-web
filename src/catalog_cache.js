function createCatalogCache(model) {
    const block = 65536;
    const limit = 512 * 1024 * 1024;
    const columns = [
        ["bounds", Float64Array, block * 6], ["uid", Uint32Array, block * 4],
        ["parts", Uint32Array, block], ["triangles", Uint32Array, block],
        ["flags", Uint8Array, block], ["geometryStart", Uint32Array, block]
    ];

    function encode(projection) {
        const {catalog,axis,frame,full,boxes,heights,offsets,ids}=projection;
        if(!catalog.geometryRows)return null;
        const aspectBlocks=[...catalog.geometryAspects.keys()];
        const header=new TextEncoder().encode(JSON.stringify({
            version:1, axis, frame, full, extent:catalog.extent, aspects:[...catalog.aspects],
            count:catalog.count, parts:catalog.parts, mesh:catalog.mesh, procedural:catalog.procedural,
            geometryCount:catalog.geometryCount, proceduralParts:catalog.proceduralParts, aspectBlocks
        }));
        const prefix=new Uint8Array(Math.ceil((4+header.length)/8)*8);
        if(prefix.byteLength>65536)return null;
        new DataView(prefix.buffer).setUint32(0,header.length,true);
        prefix.set(header,4);
        const arrays=[...catalog.chunks.flatMap(chunk=>columns.map(([name])=>chunk[name])),
            ...catalog.geometryRows,...catalog.proceduralBoxes,...catalog.geometryAspects.values(),boxes,heights,offsets,ids];
        if(prefix.byteLength+arrays.reduce((sum,values)=>sum+values.byteLength,0)>limit)return null;
        return new Blob([prefix,...arrays],{type:"application/octet-stream"});
    }

    function decode(buffer) {
        if(buffer.byteLength<8||buffer.byteLength>limit)throw new Error("Tamaño de catálogo inválido.");
        const size=new DataView(buffer).getUint32(0,true);
        if(size<2||size>65532||size+4>buffer.byteLength)throw new Error("Cabecera de catálogo inválida.");
        const meta=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,4,size)));
        const bounded=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;
        const vector=(values,size)=>Array.isArray(values)&&values.length===size&&values.every(Number.isFinite);
        if(meta?.version!==1||![1,2].includes(meta.axis)||!vector(meta.frame,4)||!vector(meta.full,4)||!vector(meta.extent,6)||
            !bounded(meta.count,1,10_000_000)||!bounded(meta.geometryCount,0,12_000_000)||!bounded(meta.proceduralParts,0,meta.geometryCount)||
            !bounded(meta.parts,meta.count,0xffffffff)||!bounded(meta.mesh,0,meta.count)||!bounded(meta.procedural,0,meta.count)||
            !Array.isArray(meta.aspects)||meta.aspects.length>4096||!meta.aspects.every(pair=>Array.isArray(pair)&&pair.length===2&&
                bounded(pair[0],0,0xffffffff)&&typeof pair[1]==="string"))throw new Error("Metadatos de catálogo inválidos.");
        const geometryBlocks=Math.ceil(meta.geometryCount/block), keys=meta.aspectBlocks;
        if(!Array.isArray(keys)||keys.length>geometryBlocks||new Set(keys).size!==keys.length||
            !keys.every(value=>bounded(value,0,geometryBlocks-1)))throw new Error("Aspectos del catálogo inválidos.");
        let offset=Math.ceil((4+size)/8)*8;
        function read(Type,length){
            const values=new Type(buffer,offset,length);
            offset+=values.byteLength;
            return values;
        }
        const catalog=new model.Catalog(true);
        const {count,parts,mesh,procedural,geometryCount,proceduralParts,extent}=meta;
        Object.assign(catalog,{count,parts,mesh,procedural,geometryCount,proceduralParts,extent,aspects:new Map(meta.aspects)});
        for(let i=0;i<Math.ceil(count/block);i++){
            catalog.chunks.push(Object.fromEntries(columns.map(([name,Type,length])=>[name,read(Type,length)])));
        }
        for(let i=0;i<geometryBlocks;i++)catalog.geometryRows.push(read(Uint32Array,block*7));
        for(let i=0;i<Math.ceil(proceduralParts/block);i++)catalog.proceduralBoxes.push(read(Float64Array,block*6));
        for(const key of keys)catalog.geometryAspects.set(key,read(Uint32Array,block));
        const cells=96**2;
        const boxes=read(Float64Array,cells*4),heights=read(Float64Array,cells*2),offsets=read(Uint32Array,cells+1),ids=read(Uint32Array,count);
        if(offset!==buffer.byteLength||offsets[0]!==0||offsets[cells]!==count||offsets.some((value,i)=>i&&value<offsets[i-1])||
            ids.some(id=>id>=count))throw new Error("Proyección de catálogo inválida.");
        return {catalog,axis:meta.axis,frame:meta.frame,full:meta.full,boxes,heights,offsets,ids};
    }
    return {encode,decode,limit};
}

if(typeof module==="object"&&module.exports)module.exports=createCatalogCache;
