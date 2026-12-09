function videoSceneFrusta(a,b,viewport,frame,from=0,to=1){
    const ease=t=>t*t*t*(10+t*(-15+t*6));
    const start=ease(from), end=ease(to), duration=b?end-start:0;
    const pose=t=>b?interpolateReview(a,b,t,false):a;
    const frustum=view=>sceneFrustum(view.camera,view.angles,viewport,view.appearance?.fov??60,frame);
    const first=pose(start), last=duration?pose(end):first;
    const begin=frustum(first), finish=duration?frustum(last):begin;
    const travel=duration?Math.hypot(...finish.origin.map((value,i)=>value-begin.origin[i])):0;
    const angle=duration*(b?Math.abs(normalizeYaw(b.angles.yaw-a.angles.yaw))+Math.abs(b.angles.pitch-a.angles.pitch):0);
    const distance=view=>cameraDistance(view.camera,view.appearance?.fov??60,viewport.width,viewport.height);
    const closest=Math.min(distance(first),distance(last));
    const count=Math.min(48,Math.max(1,Math.ceil(Math.max(angle/(Math.PI/18),travel/Math.max(.5,closest*.3)))));
    const result=[];
    for(let i=0;i<count;i++){
        const left=i?frustum(pose(start+duration*i/count)):begin;
        const right=i+1===count?finish:frustum(pose(start+duration*(i+1)/count));
        const center=duration?frustum(pose(start+duration*(i+.5)/count)):begin;
        const horizontal=Math.max(left.horizontal,right.horizontal), vertical=Math.max(left.vertical,right.vertical);
        let parallelScale=0;
        if(center.parallel){
            // Distance and lens are monotone, but their product can have an interior extremum.
            const leftDistance=left.focal/viewport.height*2*left.parallel[1];
            const rightDistance=right.focal/viewport.height*2*right.parallel[1];
            const halfHeight=Math.max(leftDistance,rightDistance)*vertical;
            center.parallel=[halfHeight*viewport.width/viewport.height,halfHeight];
            parallelScale=viewport.height/(2*Math.min(leftDistance,rightDistance)*Math.min(left.vertical,right.vertical));
        }
        result.push({...center,horizontal,vertical,distance:Math.max(left.distance,right.distance),focal:Math.max(left.focal,right.focal),far:Math.max(left.far,right.far,a.modelReach??0),
            // Expand the planes for all eye positions and directions within the interval.
            sweep:{travel:travel/(count*2),rotation:2*Math.sin(angle/(count*4)),parallelScale}});
    }
    return result;
}

async function recordReviewVideo({views,options,signal,progress,file,source,workerSource,reader,excludedUids}) {
    if(!file||!source)throw new Error("Abrí la carpeta del modelo para exportar el recorrido.");
    const viewport={width:Math.round(options.w),height:Math.round(options.h),ratio:1};
    const {fps,timeline}=options;
    const total=views.reduce((n,v,i)=>n+v.hold+(i+1<views.length?v.transition:0),0);
    const frames=total*fps;
    const frameCount=Math.max(2,Math.ceil(frames-4*Number.EPSILON*Math.max(1,frames)));
    const sceneCanvas=document.createElement("canvas"), target=document.createElement("canvas");
    target.width=viewport.width;target.height=viewport.height;
    const g=target.getContext("2d"), renderer=createMeshRenderer(sceneCanvas,()=>{},()=>{});
    const compassCanvas=document.createElement("canvas");compassCanvas.width=compassWidth;compassCanvas.height=compassHeight;
    const compass=createCompass(compassCanvas,()=>{});
    let worker=reader;
    if(!worker){
        const url=URL.createObjectURL(new Blob([workerSource],{type:"text/javascript"}));
        try{worker=new Worker(url);}finally{URL.revokeObjectURL(url);}
    }
    const cancelled=()=>{if(signal.aborted)throw new DOMException("Exportación cancelada.","AbortError");};
    let waiting, next=0, encoder, writer;
    let preparationMs=0, drawMs=0, encodeMs=0, preparedMeshHits=0, scenePreparations=0, sceneOmissions=0;
    const maxBytes=Math.min(800,Math.max(256,(navigator.deviceMemory||4)*110))*1024*1024;
    const workers=Math.min(4,Math.max(2,Math.floor((navigator.hardwareConcurrency||4)/2)));
    function read(command, finish) {
        cancelled();
        return new Promise((resolve,reject)=>{waiting={finish,resolve,reject};worker.postMessage(command);});
    }
    const onAbort=()=>waiting?.reject(new DOMException("Exportación cancelada.","AbortError"));
    signal.addEventListener("abort",onAbort);
    worker.onerror=()=>waiting?.reject(new Error("No se pudo iniciar el lector de video."));
    worker.onmessageerror=()=>waiting?.reject(new Error("El lector de video no pudo transferir la geometría."));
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
            if(data.type==="scene-start")renderer.clear(data.origin);
            if(data.type==="scene-batch")renderer.add(data.batch);
            if(waiting?.finish===data.type){const {resolve}=waiting;waiting=null;resolve(data);}
        } catch(error){waiting?.reject(error);}
    };

    try {
        if(options.destination)writer=videoFileWriter(await options.destination.createWritable());
        cancelled();
        encoder=await createReviewEncoder({...viewport,fps,frameCount,format:options.format,quality:options.quality,signal,writer,session:source.remote?.session});
        const indexStart=performance.now();
        progress("Preparando el índice para el video…");
        const model=await read(reader?{type:"open"}:{type:"open",file,retainGeometry:true,remote:source.remote,excludedUids,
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
        const reach=Math.hypot(model.frame[2]-model.frame[0],model.frame[3]-model.frame[1])*3;
        for(const view of views){
            cancelled();
            const camera=resizeCamera({...view.camera,parallel:view.camera.parallel??!!view.nativeParallel},viewport,true), angles=view.angles;
            const fov=view.appearance?.fov??60;
            const disabled=new Set((model.aspects??[]).filter(([,name])=>!(view.appearance?.aspects?.[name]??(view.appearance?.aspectMode==="all"||view.appearance?.aspectMode!=="named"&&nativeDefaultAspects(name)))).map(([id])=>id));
            const minimumPixels=view.appearance?.minimumPixels??defaultWebPreferences.minimumPixels;
            const modelReach=Number.isFinite(view.modelReach)?view.modelReach:reach;
            const poseKey=JSON.stringify([camera,angles,fov,modelReach]);
            const drawKey=JSON.stringify([[...disabled],minimumPixels]);
            const resolve=async values=>(await identity(values)).filter(id=>id!=null);
            const styles=[...(view.styling??[]),...(view.paints??[])];
            const parts=async entries=>{const ids=await identity(entries.map(([uid])=>uid));
                return new Map(entries.flatMap(([,parts],i)=>ids[i]==null?[]:[[ids[i],new Set(parts)]]));};
            const colors=await identity(styles.map(([uid])=>uid));
            prepared.push({...view,camera,modelReach,disabled,poseKey,drawKey,minimumPixels,paint:new Map(styles.flatMap(([,value],i)=>colors[i]==null?[]:[[colors[i],value]])),
                hide:new Set(await resolve(view.hidden??[])),only:view.isolated?new Set(await resolve(view.isolated)):null,
                pick:new Set(await resolve(view.selection??[])), parts:await parts(view.selectionParts??[]),
                partMask:view.partVisibility?{defaultVisible:view.partVisibility.defaultVisible,exceptions:await parts(view.partVisibility.exceptions)}:null,
                lines:savedReviewLines(view)});
        }
        await Promise.all([renderer.warmMaterials(prepared.flatMap(view=>[...new Set(view.paint.values())])),
            prepared.some(view=>(view.appearance?.background??defaultWebPreferences.background)==="clouds")&&renderer.warmClouds()]);
        let resident;
        async function prepareSegment(index,blend){
            const view=prepared[index], nextView=prepared[index+1];
            const destination=nextView&&view.transition>0?nextView:null;
            const clip=destination?reviewClipEnvelope(view.clip,destination.clip):view.clip??null;
            const moving=destination&&view.poseKey!==destination.poseKey;
            if(resident?.view===view&&blend<=resident.end)return false;
            if(!moving&&resident?.end===1&&resident.view.drawKey===view.drawKey&&
                resident.view.camera.parallel===view.camera.parallel&&
                (resident.destination?.poseKey===view.poseKey||!resident.destination&&resident.view.poseKey===view.poseKey)&&
                (!resident.clip||clip&&clip.every((value,i)=>i<3?value>=resident.clip[i]:value<=resident.clip[i])))return false;
            const start=performance.now();
            let end=resident?.view===view?Math.min(1,blend+resident.span):1;
            const quantum=1/(fps*Math.max(view.transition,.001));
            for(;;){
                progress(moving?`Preparando geometría de la transición ${index+1}–${index+2}…`:`Preparando vista ${index+1} de ${prepared.length}…`);
                const frusta=videoSceneFrusta(view,moving?destination:null,viewport,model.frame,blend,end);
                const done=await read({type:"scene",request:++next,camera:{...view.camera,frustum:frusta[0],videoFrusta:frusta},pixels:0,detail:1,workers,video:true,
                    videoBudget:maxBytes,aspects:view.disabled,minimumPixels:view.minimumPixels,clip},"scene-end");
                if(done.capacityLimited){
                    if(!moving||end===blend)throw new Error("La geometría visible de un fotograma supera la memoria disponible para exportar.");
                    end=end-blend<=quantum?blend:blend+(end-blend)/2;
                    continue;
                }
                if(done.errors)throw new Error(`No se pudo leer toda la geometría del recorrido. ${done.lastError??""}`);
                preparedMeshHits+=done.preparedMeshHits??0;
                scenePreparations++;sceneOmissions+=done.omitted??0;
                resident={view,destination,clip,end,span:Math.max(quantum,end-blend)};
                preparationMs+=performance.now()-start;
                return true;
            }
        }
        let index=0, elapsed=0, active, reportAt=0, date, dateFrame=0, colors, visibility, lineTransition, lastStatic, temporalPass, staticCopy;
        const events=timeline&&(timeline.events??createTimelineEvents(timeline.tasks));
        const fadeFrames=Math.ceil(timelineFadeSeconds*fps);
        const endFade=timeline?.smooth?Math.min(frameCount-1,fadeFrames):0;
        for(let n=0;n<frameCount;n++){
            cancelled();
            let view=prepared[index], nextView=prepared[index+1], t=n/fps-elapsed;
            while(nextView && t>=view.hold+view.transition){elapsed+=view.hold+view.transition;view=nextView;nextView=prepared[++index+1];t=n/fps-elapsed;}
            const blend=nextView&&t>view.hold?Math.min(1,(t-view.hold)/Math.max(.001,view.transition)):0;
            if(await prepareSegment(index,blend)){active=lastStatic=null;}
            const drawStart=performance.now();
            if(active!==view){active=view;colors=nextView?reviewStyleTransition(view.paint,nextView.paint):null;
                visibility=nextView?reviewVisibilityChanges(view,nextView):null;
                lineTransition=nextView?reviewLineTransition(view,nextView):null;
                renderer.visibilityTransition(null);
                renderer.setStyles(view.paint,view.neutralCustom);renderer.setClip(view.clip);renderer.select(view.pick,view.parts);renderer.partVisibility(view.partMask);renderer.aspects(view.disabled);
                renderer.visibility(view.hide,view.only);renderer.emphasize(view.emphasis);renderer.selectionStyle(view.appearance?.selectionMode);}
            const current=blend?interpolateReview(view,nextView,blend):view;
            if(blend)renderer.setClip(current.clip??null);
            if(blend&&visibility)renderer.visibilityTransition(visibility,current.transitionMix);
            if(blend&&colors&&!timeline)renderer.setStyles(colors.at(blend),view.neutralCustom);
            // The coverage pass applies the size threshold to whole objects, including all of their parts.
            const appearance={...defaultWebPreferences,...current.appearance,elevationRange:view.elevationRange,minimumPixels:0};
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
            const stationary=!blend&&(!timeline||stableTimeline)?(temporalPass??view):null;
            if(!stationary||stationary!==lastStatic){
                if(renderer.contextLost())throw new Error("Se perdió el contexto gráfico durante la exportación del recorrido.");
                const lines=blend&&lineTransition?lineTransition(current.transitionMix):view.lines;
                renderer.draw(current.camera,current.angles,viewport,appearance,view.groundLevel??model.ground,Infinity,view.modelReach,lines,true);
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
        if(options.format==="hevc-slow")progress("Cerrando el archivo HEVC…");
        const result=await encoder.finish();
        cancelled();
        if(writer)await writer.commit(signal);
        progress({frame:frameCount,total:frameCount,indexMs,preparationMs,drawMs,encodeMs:encodeMs+performance.now()-flushStart,preparedMeshHits,scenePreparations,sceneOmissions,sharedReader:!!reader});
        return result;
    } finally {
        signal.removeEventListener("abort",onAbort);
        if(!reader)worker.terminate();
        await encoder?.close();renderer.clear();
        await writer?.abort();
    }
}
