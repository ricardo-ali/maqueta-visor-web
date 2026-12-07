async function recordReviewVideo({views,options,signal,progress,file,source,workerSource,catalogSnapshot}) {
    if(!file||!source)throw new Error("Abrí la carpeta del modelo para exportar el recorrido.");
    const viewport={width:Math.round(options.w),height:Math.round(options.h),ratio:1};
    const {fps,timeline}=options;
    const total=views.reduce((n,v,i)=>n+v.hold+(i+1<views.length?v.transition:0),0);
    const frameCount=Math.max(2,Math.ceil(total*fps));
    const sceneCanvas=document.createElement("canvas"), target=document.createElement("canvas");
    target.width=viewport.width;target.height=viewport.height;
    const g=target.getContext("2d"), renderer=createMeshRenderer(sceneCanvas,()=>{},()=>{});
    const compassCanvas=document.createElement("canvas");compassCanvas.width=compassWidth;compassCanvas.height=compassHeight;
    const compass=createCompass(compassCanvas,()=>{});
    const url=URL.createObjectURL(new Blob([workerSource],{type:"text/javascript"}));
    const worker=new Worker(url);URL.revokeObjectURL(url);
    const cancelled=()=>{if(signal.aborted)throw new DOMException("Exportación cancelada.","AbortError");};
    let waiting, next=0, baseOrigin, origin, encoder;
    let totalBytes=0, overflow=false, preparationMs=0, drawMs=0, encodeMs=0, preparedMeshHits=0;
    const maxBytes=Math.min(400,Math.max(128,(navigator.deviceMemory||4)*55))*1024*1024;
    const collected=new Set(), best=new Map();

    function append(batch) {
        if(overflow)return;
        let start=0;
        const keys=[],bytes=batch.vertices.byteLength+batch.indices.byteLength+batch.colors.byteLength+(batch.normals?.byteLength??0)+
            batch.partEnds.byteLength+batch.objectIds.byteLength+(batch.partIds?.byteLength??0)+batch.partBounds.byteLength+(batch.aspects?.byteLength??0);
        const entry={batch,keys,origin,bytes,kept:0};
        for(let i=0;i<batch.partEnds.length;i++){
            const end=batch.partEnds[i], key=`${batch.objectIds[i]}/${batch.partIds?.[i]??i}`;
            keys.push(key);
            const count=end-start;
            const old=best.get(key);
            if(count>(old?.count??0)){
                if(old&&--old.entry.kept===0&&old.entry!==entry&&collected.delete(old.entry))totalBytes-=old.entry.bytes;
                best.set(key,{entry,count});entry.kept++;
            }
            start=end;
        }
        if(!entry.kept)return;
        totalBytes+=bytes;
        if(totalBytes>maxBytes){
            overflow=true;collected.clear();best.clear();
            return;
        }
        collected.add(entry);baseOrigin??=origin;
    }
    function combine() {
        renderer.begin(baseOrigin);
        for(const entry of collected){
            const {batch,keys,origin}=entry;
            let start=0, length=0, opaque=0, parts=0;
            const ranges=[];
            for(let i=0;i<keys.length;i++) {
                const end=batch.partEnds[i];
                if(best.get(keys[i]).entry===entry){ranges.push([i,start,end]);length+=end-start;parts++;if(end<=batch.opaque)opaque=length;}
                start=end;
            }
            if(!parts)continue;
            const indices=new Uint32Array(length), partEnds=new Uint32Array(parts), objectIds=new Uint32Array(parts), partIds=new Uint32Array(parts), aspects=new Uint32Array(parts), partBounds=new Float32Array(parts*6);
            const delta=origin.map((v,i)=>v-baseOrigin[i]);
            if(delta.some(Boolean))for(let i=0;i<batch.vertices.length;i++)batch.vertices[i]+=delta[i%3];
            let at=0;
            ranges.forEach(([i,a,b],k)=>{
                indices.set(batch.indices.subarray(a,b),at);at+=b-a;partEnds[k]=at;objectIds[k]=batch.objectIds[i];partIds[k]=batch.partIds?.[i]??i;aspects[k]=batch.aspects?.[i]??0;
                for(let j=0;j<6;j++)partBounds[k*6+j]=batch.partBounds[i*6+j]+delta[j%3];
            });
            renderer.add({...batch,indices,opaque,partEnds,objectIds,partIds,partBounds,aspects});
        }
        renderer.publish();collected.clear();best.clear();
    }
    function read(command, finish) {
        cancelled();
        return new Promise((resolve,reject)=>{waiting={finish,resolve,reject};worker.postMessage(command);});
    }
    const onAbort=()=>waiting?.reject(new DOMException("Exportación cancelada.","AbortError"));
    signal.addEventListener("abort",onAbort);
    worker.onerror=()=>waiting?.reject(new Error("No se pudo iniciar el lector de video."));
    worker.onmessage=async ({data})=>{
        if(data.type==="node-file"){
            try {
                if(!/^(?:lod\d+nodes|proceduralnodes)\/\d+\.bytes$/.test(data.path))throw new Error("Nodo inválido.");
                const value=await source.get(data.path);worker.postMessage({type:"node-response",request:data.request,file:value});
            }catch(error){worker.postMessage({type:"node-response",request:data.request,error:error.message});}
            return;
        }
        try {
            if(data.type==="error")throw new Error(data.message);
            if(data.type==="scene-start")origin=data.origin;
            if(data.type==="scene-batch")append(data.batch);
            if(waiting?.finish===data.type){const {resolve}=waiting;waiting=null;resolve(data);}
        } catch(error){waiting?.reject(error);}
    };

    try {
        encoder=await createReviewEncoder({...viewport,fps,frameCount,format:options.format,quality:options.quality,signal});
        const indexStart=performance.now();
        progress("Preparando el índice para el video…");
        const model=await read({type:"open",file,retainGeometry:true,remote:source.remote,expectedStamp:source.remote?.stamp,catalogSnapshot,
            quiet:true,video:true,...viewport,pixels:5},"ready");
        renderer.aspectNames(new Map(model.aspects??[]));
        const indexMs=performance.now()-indexStart;
        const prepared=[];
        const cache=new Map();
        const identity=async values=>{
            const missing=[...new Set(values.filter(uid=>!cache.has(uid)))];
            if(missing.length){
                const {values:ids}=await read({type:"review-identity",ticket:++next,values:missing,resolve:true},"review-identity");
                missing.forEach((uid,i)=>cache.set(uid,ids[i]));
            }
            return values.map(uid=>cache.get(uid));
        };
        for(const view of views){
            cancelled();
            const camera=resizeCamera({...view.camera,parallel:view.camera.parallel??!!view.nativeParallel},viewport,true), angles=view.angles;
            const fov=view.appearance?.fov??60, frustum=sceneFrustum(camera,angles,viewport,fov,model.frame);
            const disabled=new Set((model.aspects??[]).filter(([,name])=>!(view.appearance?.aspects?.[name]??(view.appearance?.aspectMode==="all"||view.appearance?.aspectMode!=="named"&&nativeDefaultAspects(name)))).map(([id])=>id));
            const minimumPixels=view.appearance?.minimumPixels??defaultWebPreferences.minimumPixels;
            const sceneKey=JSON.stringify([camera,angles,fov,[...disabled],minimumPixels]);
            const resolve=async values=>(await identity(values)).filter(id=>id!=null);
            const styles=[...(view.styling??[]),...(view.paints??[])];
            const parts=async entries=>{const ids=await identity(entries.map(([uid])=>uid));
                return new Map(entries.flatMap(([,parts],i)=>ids[i]==null?[]:[[ids[i],new Set(parts)]]));};
            const colors=await identity(styles.map(([uid])=>uid));
            prepared.push({...view,camera,disabled,sceneKey,frustum,minimumPixels,paint:new Map(styles.flatMap(([,value],i)=>colors[i]==null?[]:[[colors[i],value]])),
                hide:new Set(await resolve(view.hidden??[])),only:view.isolated?new Set(await resolve(view.isolated)):null,
                pick:new Set(await resolve(view.selection??[])), parts:await parts(view.selectionParts??[]),
                partMask:view.partVisibility?{defaultVisible:view.partVisibility.defaultVisible,exceptions:await parts(view.partVisibility.exceptions)}:null, lines:view.selectionBounds && (!view.appearance?.selectionMode || view.appearance?.selectionMode==="box")
                    ?boxSegments(view.selectionBounds,[240,33,40],4):undefined});
        }
        await renderer.warmMaterials(prepared.flatMap(view=>[...new Set(view.paint.values())]));
        let until=-1, signature;
        async function prepareSegment(first){
            const start=performance.now();
            // Reserve the next viewpoint in every segment that has a transition.
            let last=Math.min(first+3,prepared.length-1);
            const minimum=Math.min(first+1,prepared.length-1);
            for(;;){
                const segment=prepared.slice(first,last+1), scenes=new Map(segment.map(view=>[view.sceneKey,view]));
                const key=JSON.stringify([...scenes.keys()].sort());
                if(signature===key){until=last<prepared.length-1?last-1:last;return false;}
                progress(`Preparando vistas ${first+1}–${last+1} de ${prepared.length}…`);
                baseOrigin=null;totalBytes=0;overflow=false;
                collected.clear();best.clear();
                for(const {camera,frustum,disabled,minimumPixels} of scenes.values()){
                    const done=await read({type:"scene",request:++next,camera:{...camera,frustum},pixels:4,detail:1,workers:2,video:true,
                        aspects:disabled,minimumPixels},"scene-end");
                    preparedMeshHits+=done.preparedMeshHits??0;
                    if(overflow)break;
                    if(!done.parts&&done.errors)throw new Error("No se pudo preparar una vista del recorrido.");
                }
                if(overflow){
                    if(last<=minimum)throw new Error("Dos vistas consecutivas exceden la memoria disponible para su transición.");
                    last=minimum;
                    continue;
                }
                if(!baseOrigin)throw new Error("El tramo no contiene geometría visible.");
                combine();
                until=last<prepared.length-1?last-1:last;signature=key;
                preparationMs+=performance.now()-start;
                return true;
            }
        }
        let index=0, elapsed=0, active, reportAt=0, date, dateFrame=0, colors, lastStatic, tiled, temporalPass, staticCopy;
        const events=timeline&&(timeline.events??createTimelineEvents(timeline.tasks));
        const fadeFrames=Math.ceil(timelineFadeSeconds*fps);
        const endFade=timeline?.smooth?Math.min(frameCount-1,fadeFrames):0;
        for(let n=0;n<frameCount;n++){
            cancelled();
            let view=prepared[index], nextView=prepared[index+1], t=n/fps-elapsed;
            while(nextView && t>=view.hold+view.transition){elapsed+=view.hold+view.transition;view=nextView;nextView=prepared[++index+1];t=n/fps-elapsed;}
            if(index>until&&await prepareSegment(index)){active=lastStatic=null;}
            const drawStart=performance.now();
            if(active!==view){active=view;tiled=[...view.paint.values()].some(color=>color[3]>0);colors=nextView?reviewStyleTransition(view.paint,nextView.paint):null;renderer.setStyles(view.paint,view.neutralCustom);renderer.setClip(view.clip);renderer.select(view.pick,view.parts);renderer.partVisibility(view.partMask);renderer.aspects(view.disabled);
                renderer.visibility(view.hide,view.only);renderer.emphasize(view.emphasis);renderer.selectionStyle(view.appearance?.selectionMode);}
            const blend=nextView&&t>view.hold?Math.min(1,(t-view.hold)/Math.max(.001,view.transition)):0;
            const current=blend?interpolateReview(view,nextView,blend):view;
            if(blend&&colors&&!timeline)renderer.setStyles(colors.at(blend),view.neutralCustom);
            const appearance={...defaultWebPreferences,...view.appearance,elevationRange:view.elevationRange};
            if(view.emphasis||view.neutralCustom)Object.assign(appearance,{background:"light",groundColor:"#a7a7a7",groundOpacity:view.emphasis ? .4 : 1,textureMode:"normal"});
            if(timeline){
                const progress=Math.min(1,n/Math.max(1,frameCount-1-endFade)), days=(timeline.end-timeline.start)/reviewDay;
                const now=timeline.start+Math.floor(days*progress)*reviewDay;
                const previousDate=date??now, changed=!temporalPass||events.epoch(previousDate)!==events.epoch(now);
                date=now;
                if(changed){
                    dateFrame=n;
                    const eye=viewRay(current.camera,current.angles,appearance.fov,viewport,viewport.width/2,viewport.height/2).origin;
                    temporalPass=timelinePass(timeline.tasks,{...timeline,eye},events,previousDate,date,timeline.smooth);
                }
                const mix=temporalPass.animated?Math.min(1,(n-dateFrame)/fadeFrames):1;
                if(changed||temporalPass.animated&&n-dateFrame<=fadeFrames){
                    const snapshot=temporalPass.at(mix);
                    renderer.setStyles(new Map([...view.paint,...snapshot.colors]),view.neutralCustom);
                    renderer.visibility(new Set([...view.hide,...snapshot.hidden]),view.only);
                }
            }
            const stableTimeline=timeline&&(!temporalPass.animated||n-dateFrame>=fadeFrames);
            const stationary=!blend&&(!timeline||stableTimeline)&&!tiled&&appearance.background!=="clouds"?(temporalPass??view):null;
            if(!stationary||stationary!==lastStatic){
                renderer.draw(current.camera,current.angles,viewport,appearance,view.groundLevel??model.ground,Infinity,view.modelReach,view.lines,true);
                g.drawImage(sceneCanvas,0,0);
                if(options.compass){compass.draw(appearance.compass??"cube",current.angles,true);g.drawImage(compassCanvas,viewport.width-compassWidth,0);}
                if(stationary&&(options.labels||timeline?.stamp)){
                    if(!staticCopy){staticCopy=document.createElement("canvas");staticCopy.width=viewport.width;staticCopy.height=viewport.height;}
                    staticCopy.getContext("2d").drawImage(target,0,0);
                }
            }
            else if(options.labels||timeline?.stamp)g.drawImage(staticCopy,0,0);
            lastStatic=stationary;
            if(options.labels){
                const distance=cameraDistance(current.camera,appearance.fov,viewport.width,viewport.height), direction=cameraAxes(current.angles).eye;
                const eye=viewTarget(current.camera).map((value,i)=>value+direction[i]*distance);
                const project=point=>{
                    const pos=projectModelPoint(point,current.camera,current.angles,viewport,appearance.fov);
                    if(!pos)return null;
                    const ray=viewRay(current.camera,current.angles,appearance.fov,viewport,...pos);
                    const len=Math.hypot(...point.map((v,i)=>v-eye[i]));
                    return Number.isFinite(renderer.hit(ray,true,undefined,Math.max(.001,len-.045)))?null:pos;
                };
                const entry=closestTourLabel(tourLabelWindows(prepared,index,t),eye,project);
                if(entry){
                    const {caption,anchor,format,label,alpha}=entry, text=label.text.split(/\r?\n/), line=format.size*1.22;
                    g.save();g.globalAlpha=alpha;
                    if(format.leader){g.strokeStyle="#eeb85f";g.beginPath();g.moveTo(...anchor);g.lineTo(...caption);g.stroke();}
                    g.font=format.size+"px Segoe UI";g.textBaseline="top";
                    const width=Math.max(...text.map(value=>g.measureText(value).width));
                    g.fillStyle=format.background;g.fillRect(caption[0]-width/2-5,caption[1]-line*text.length-5,width+10,line*text.length+8);
                    g.fillStyle=format.color;text.forEach((value,i)=>g.fillText(value,caption[0]-width/2,caption[1]-line*(text.length-i)-1));g.restore();
                }
            }
            if(timeline?.stamp){
                g.font="bold 18px Segoe UI";g.textBaseline="top";
                const text=reviewDateText(date);
                g.fillStyle="#f2f5fa";g.fillRect(10,10,g.measureText(text).width+16,30);
                g.fillStyle="#182434";g.fillText(text,18,15);
            }
            drawMs+=performance.now()-drawStart;
            const encodeStart=performance.now();
            await encoder.encode(target,n);
            encodeMs+=performance.now()-encodeStart;
            if(n%8===0){
                if(performance.now()-reportAt>=1000){reportAt=performance.now();progress({frame:n+1,total:frameCount});}
                await new Promise(resolve=>setTimeout(resolve,0));
            }
        }
        const flushStart=performance.now();
        const result=await encoder.finish();
        progress({frame:frameCount,total:frameCount,indexMs,preparationMs,drawMs,encodeMs:encodeMs+performance.now()-flushStart,preparedMeshHits});
        return result;
    } finally {
        signal.removeEventListener("abort",onAbort);worker.terminate();
        encoder?.close();renderer.clear();
    }
}
