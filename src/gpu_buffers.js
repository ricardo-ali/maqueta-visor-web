function createGpuBufferPool(gl) {
    const pageSize=1024*1024, maxPages=24, maxPart=256*1024;
    const pagesByTarget=new Map();
    let pageCount=0, pooledUploads=0, dedicatedUploads=0;

    function upload(target,data,allowPooling=true) {
        const size=Math.ceil(data.byteLength/4)*4;
        if(allowPooling&&size>0&&size<=maxPart){
            let pages=pagesByTarget.get(target);
            if(!pages){pages=[];pagesByTarget.set(target,pages);}
            let page, rangeIndex;
            for(const candidate of pages){
                const slot=candidate.free.findIndex(range=>range.size>=size);
                if(slot>=0){page=candidate;rangeIndex=slot;break;}
            }
            if(!page&&pageCount<maxPages){
                page={buffer:gl.createBuffer(),target,live:0,free:[{offset:0,size:pageSize}]};
                rangeIndex=0;
                gl.bindBuffer(target,page.buffer);
                gl.bufferData(target,pageSize,gl.DYNAMIC_DRAW);
                pages.push(page);pageCount++;
            }
            if(page){
                const region=page.free[rangeIndex], offset=region.offset;
                region.offset+=size;region.size-=size;
                if(!region.size)page.free.splice(rangeIndex,1);
                page.live++;pooledUploads++;
                gl.bindBuffer(target,page.buffer);
                gl.bufferSubData(target,offset,data);
                return {buffer:page.buffer,page,offset,size};
            }
        }
        const buffer=gl.createBuffer();
        gl.bindBuffer(target,buffer);
        gl.bufferData(target,data,gl.STATIC_DRAW);
        dedicatedUploads++;
        return {buffer,offset:0};
    }

    function release(allocation) {
        const {buffer,page,offset,size}=allocation;
        if(!page){gl.deleteBuffer(buffer);return;}
        const pages=pagesByTarget.get(page.target);
        if(--page.live===0&&pages.some(other=>other!==page&&!other.live)){
            pages.splice(pages.indexOf(page),1);
            gl.deleteBuffer(buffer);pageCount--;
            return;
        }
        const {free}=page;
        let at=free.findIndex(region=>region.offset>offset);
        if(at<0)at=free.length;
        const previous=free[at-1],next=free[at];
        const mergeLeft=previous&&previous.offset+previous.size===offset;
        const mergeRight=next&&offset+size===next.offset;
        if(mergeLeft){
            previous.size+=size;
            if(mergeRight){previous.size+=next.size;free.splice(at,1);}
        }else if(mergeRight){
            next.offset=offset;next.size+=size;
        }else free.splice(at,0,{offset,size});
    }

    function clear() {
        for(const pages of pagesByTarget.values())for(const {buffer} of pages)gl.deleteBuffer(buffer);
        pagesByTarget.clear();pageCount=0;
    }

    return {upload,release,clear,
        resetTimings(){pooledUploads=dedicatedUploads=0;},
        status:()=>({pooledUploads,dedicatedUploads,reservedBytes:pageCount*pageSize})};
}
