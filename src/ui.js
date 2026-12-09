(() => {
    const $ = id => document.getElementById(id);
    const canvas = $("map"), canvas3d = $("meshView"), context = canvas.getContext("2d", { alpha: false });
    const planner = createLoadingSimulation();
    const workerSource=viewerWorkerSource();
    const viewport = { width: 1, height: 1, ratio: 1 };
    const modelFile = /^(?:(?:lod(?:[0-9]|[12][0-9]|3[01])nodes|proceduralnodes)\/[0-9]{1,10}\.bytes|attributeLookupGroups\/(?:AttributeLookupMapping|[0-9]{1,5})\.bytes|attributeStringStore\/attributeStringStore\.bytes|attributes\.xlsx|attributedata\.xlsx)$/i;
    const originalAttributeLayout=readAttributeLayout(defaultWebPreferences.nativeAttributeLayout);
    let attributeLayout=originalAttributeLayout, attributeGroupsKey;
    const collapsedGroups = new Set([4]);
    const compass = createCompass($("compassView"), orientCompass);
    const filterEngine = createFilterEngine();
    let activeFilter=null;
    let searchTicket = 0, matched = 0, searchSelectionPending = false, filterPending = false, filterActive = false, attributeSelectionPending=false;
    const attributeRows=new WeakMap();
    let attributeSelectionMs=null,indexedAttributeGroups=0,menuRow=null, customLoad, customReady=false, shownAttributes;
    let aspectNames=new Map(), disabledAspects=null, selectedParts=null, selectedPartBounds=null;
    let selectedIds = new Set(), hiddenIds = new Set(), isolatedIds = null, emphasis = false, partVisibilitySettings=null;
    let paintSelection = selectedIds;
    const assemblySelections = new Set(), selectionAssemblies = new Map();
    let excludedUids=[], excludedIds=new Set(), exclusionsKey=null, savingExclusions=false;
    let preview3d = false, zoomMode = false, walking = false, walkReady = false, lastPrefetch = 0, animation = 0;
    const filterDialog = createFilterDialog(filterEngine, filter => beginSearch(filter, true));
    const arrowKeys=new Set(["arrowleft","arrowright","arrowup","arrowdown"]), walkKeys=new Set(["a","d","w","s"]);
    const keyboard={keys:new Set(),frame:0,panDepth:null,shift:false,control:false,point:null};
    const walkMouse={active:false,dx:0,dy:0};
    const walkMetersPerSecond=5.6;
    const walkEyeHeight=1.8, jumpSpeed=4, gravity=12;
    let walkJump=null;
    const rifle=$("walkRifle"),flash=$("walkFlash");
    let recoilAnimation,flashAnimation,lastShot=-Infinity;
    let queueStarted=0,firstDrawing,firstFrame,sceneFrame,openingStarted=0,openingRequestedAt=0,openingSummary,previewCoveragePending=false;
    let refreshTimer, refreshWorker, refreshingModel=false, modelStamp, restore3d=false;
    let sceneInbox=[],sceneInboxAt=0,sceneInboxFrame=0,sceneUploadMs=4;
    let reviewSerial=0, reviewRequests=new Map(), projectExtent, activeModelFile, appearanceHidden=new Set();
    const review = createReviewTools({
        target:setTargeting, redraw, clip:applyClip, bounds:reviewBounds, selected:()=>[...paintSelection], appearance:applyReviewAppearance,
        settings:()=>preferences.current,eye:()=>{const direction=cameraAxes(angles).eye;return viewTarget(camera).map((v,i)=>v+direction[i]*distanceFor(camera));},attributeFields:quantityFields,objectCount:()=>index?.objects??0,
        identity:reviewIdentity,nativeParts:uids=>requestReview("review-native-parts",{uids}),aspectNames:()=>[...new Set(aspectNames.values())],aspectEntries:()=>aspectNames,query:reviewQuery, cancelQuery:cancelReviewQuery, capture:reviewCapture, restore:reviewRestore, preview:reviewPreview,endPreview,visibilityTransition:reviewVisibilityTransition,
        timelineGeometry:async ids=>new Map(await requestReview("review-spatial",{ids})),
        profile:reviewProfile, nativeView, hevcSlow:async()=>{
            const target=source?.remote;
            if(!target)return false;
            const response=await fetch("/api/hevc",{headers:{"X-PlantaMinima-Session":target.session},mode:"same-origin",redirect:"error"});
            return response.ok&&(await response.json()).available;
        }, notify:showError, customFile:reviewCustomFile, video:(...args)=>exportReviewVideo(...args)
    });
    const initialAngles = { yaw: .55, pitch: .60 };
    let angles = { ...initialAngles };
    let worker, renderer, source, viewTimer, drawPending, pointer, scenePlan, displayedPlan;
    let coverageRevision=0,sceneLoading=false,prefetchLoading=false;
    let videoReader, viewAfterVideo=false;
    let activeClip=null, clipPending=false, transitionCoverage, transitionAppearance, transitionVisibility, transitionLocked;
    let camera, frame, modelReach = 0, overviewDistance = 1, groundLevel = 0, drawData, selected, navigationAnchor;
    let selectionTicket = 0, selectedObject, wheelTarget, focused;
    let meshMode = false, request = 0, lastProgress = 0, bytes = 0, moved = false;
    let index = null, state = "empty", meshPhase = "idle", telemetry = null;
    let routeBeingEdited = -1;
    let logoLoop=0,logoAngle=2.49,logoPitch=.42,logoMesh,logoPointer;
    const searchSections=new Map(), searchItems=new WeakMap();
    const key = location.hash.slice(1);
    const directSession = location.protocol === "http:" && location.hostname === "127.0.0.1" && /^[0-9a-f]{32}$/.test(key) ? key : null;

    if(directSession&&defaultWebPreferences.managedSession){
        let tab;
        function sessionRequest(id,method){
            return fetch("/api/session/"+id,{method,mode:"same-origin",redirect:"error",keepalive:true,
                headers:{"X-PlantaMinima-Session":directSession}}).catch(()=>{});
        }
        addEventListener("pageshow",()=>{
            tab=crypto.randomUUID().replaceAll("-","");
            sessionRequest(tab,"PUT");
        });
        addEventListener("pagehide",()=>{
            if(tab)sessionRequest(tab,"DELETE");
            tab=null;
        });
    }

    function localStateApi(path,method,limit,fileName) {
        return fetch(path,{method,mode:"same-origin",redirect:"error",
            headers:{"X-PlantaMinima-Session":directSession,...(method==="PUT"?{"Content-Type":"application/json"}:{})},body:method==="PUT"?fileName:undefined,keepalive:method==="PUT"&&fileName.length<20000})
            .then(async response=>{if(!response.ok)throw new Error("Preferencias locales no disponibles.");
                if(method==="GET"){const bytes=Number(response.headers.get("Content-Length"));if(bytes>limit)throw new Error("Preferencias locales demasiado grandes.");return response.json();}});
    }

    const preferences = createPreferences(defaultWebPreferences, updateAppearance, text => { $("configStatus").textContent = text; },
        directSession?((method,data)=>localStateApi("/api/preferences",method,2*1024*1024,data)):null);
    let cameraSaveTimer=0, restoredCamera=null;
    function reviewProfile(id){
        if(!/^[\da-f]{64}$/.test(id??"")||!directSession)return null;
        return (method,data)=>localStateApi("/api/model/"+id+"/review-state",method,16*1024*1024,data);
    }
    async function nativeView(id,file){
        const target=source?.remote;
        if(!target||!/^[a-f\d]{64}$/.test(id))throw new Error("La vista original requiere el lector de esta maqueta.");
        const response=await fetch(target.base+"native-view/"+id,{method:file?"PUT":"GET",body:file,
            headers:{"X-PlantaMinima-Session":target.session,...(file?{"Content-Type":"application/octet-stream"}:{})},
            mode:"same-origin",redirect:"error"});
        if(!response.ok||target!==source?.remote)throw new Error("No se pudo acceder a la vista original del perfil.");
        if(!file)return new Uint8Array(await response.arrayBuffer());
    }
    function cameraFile(method,value,directory=source){
        if(!directory?.remote)return Promise.resolve(null);
        return localStateApi(directory.remote.base+"last-camera",method,8192,value);
    }
    function saveLastCamera(){
        if(!camera||!meshMode||state!=="ready"||!source?.remote)return;
        cameraFile("PUT",JSON.stringify({camera,angles})).catch(()=>{});
    }
    function lastCameraValid(saved){
        const c=saved?.camera,a=saved?.angles;
        return c&&a&&[c.x,c.y,c.z,c.span,c.width,c.height,a.yaw,a.pitch].every(Number.isFinite)&&c.span>0&&c.width>0&&c.height>0;
    }
    addEventListener("pagehide",saveLastCamera);
    Object.defineProperty(window, "plantaMinimaStatus", { get: () => ({ state, phase: meshPhase, index, scene: telemetry,
        request, viewport: { ...viewport }, camera: camera && { ...camera, ...angles }, mode: meshMode ? "3d" : "plan",
        visible: drawData?.ids.length || 0, logo: logoLoop ? logoAngle : null,
        firstDrawing,firstFrame,sceneFrame,coverage:renderer?.coverage(),selected: selectedIds.size, isolated: isolatedIds?.size ?? null, hidden: hiddenIds.size,
        indexedAttributeGroups,attributeSelectionMs,walk: walkReady ? "walking" : walking ? "target" : null, review:review.status(),
        error: $("errorBox").hidden ? "" : $("errorBox").textContent }) });

    function updateAspects(settings, rebuild=false) {
        const physical=name=>name!=="Maintenance" && name!=="Operation";
        const enabled=name=>settings.aspects[name]??(settings.aspectMode==="all"||settings.aspectMode!=="named"&&physical(name));
        const next=new Set([...aspectNames].filter(([,name])=>!enabled(name)).map(([id])=>id));
        const changed=next.size!==(disabledAspects?.size??0)||[...next].some(id=>!disabledAspects?.has(id));
        if(changed){
            disabledAspects=next.size?next:null;
            renderer?.aspects(disabledAspects);
            coverageRevision++;
            queueView(0);
        }
        if(rebuild){
            $("aspectControls").hidden=!aspectNames.size;
            $("aspects").replaceChildren(...[...new Set(aspectNames.values())].sort().map(name=>{
                const label=document.createElement("label"), input=document.createElement("input");
                label.className="inline";input.type="checkbox";input.dataset.aspect=name;label.append(input,name);
                input.onchange=()=>preferences.save({aspects:{...preferences.current.aspects,[name]:input.checked}});
                return label;
            }));
        }
        for(const input of $("aspects").querySelectorAll("input"))input.checked=enabled(input.dataset.aspect);
    }

    let previousMinimum, groundSampling=false;
    function updateAppearance(settings) {
        const groupsKey=JSON.stringify(settings.attributeGroups);
        if(groupsKey!==attributeGroupsKey){
            attributeGroupsKey=groupsKey;
            attributeLayout={categories:originalAttributeLayout.categories,groups:new Map(originalAttributeLayout.groups)};
            for(const [id,label] of Object.entries(settings.attributeGroups))if(id!=="4")attributeLayout.groups.set(+id,label);
        }
        for (const name of ["background", "fov", "groundColor", "compass", "selectionMode", "measureUnit", "measurePrecision","textureMode","minimumPixels","openView","lighting","ambient"]) $(name).value = settings[name];
        $("wheelGain").value = settings.navigation.zoom;
        for (const name of ["ground", "transparency","contours","selectByPart","avoidCollisions"]) $(name).checked = settings[name];
        $("groundColorRow").hidden = !settings.ground;
        if(!settings.ground&&groundSampling)setGroundSampling(false);
        $("controlPanel").hidden = !settings.controlsVisible;
        $("workspace").classList.toggle("panel-visible", settings.controlsVisible);
        const panelToggle = $("toolbar").querySelector('[data-action="panel"]');
        if (panelToggle) {
            labelIcon(panelToggle, settings.controlsVisible ? "panelOpen" : "panelClose", settings.controlsVisible ? "Ocultar panel" : "Mostrar panel");
            panelToggle.setAttribute("aria-controls", "controlPanel");
            panelToggle.setAttribute("aria-expanded", String(settings.controlsVisible));
        }
        for (const tab of $("controlTabs").children) {
            const active = tab.id === "tab" + settings.controlTab;
            tab.setAttribute("aria-selected", String(active));
            tab.tabIndex = active ? 0 : -1;
            $(tab.getAttribute("aria-controls")).hidden = !active;
        }
        if ($("modelsDialog").open) renderRoutes();
        updateAspects(settings);
        if(previousMinimum!==settings.minimumPixels){previousMinimum=settings.minimumPixels;coverageRevision++;queueView(0);}
        if(scenePlan?.occlusion&&settings.textureMode==="blueprint")queueView(0);
        renderer?.selectionStyle(settings.selectionMode);
        syncSearchFields(settings.searchFields);
        refreshSelectionBox();
        redraw();
    }

    function showError(message) {
        $("errorBox").textContent = message;
        $("errorBox").hidden = false;
        $("loadBox").hidden = true;
    }

    function startWorker() {
        const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
        try {
            return new Worker(url);
        } finally { URL.revokeObjectURL(url); }
    }

    function connectWorker(next){
        next.onmessage=({data})=>{
            if(worker!==next)return;
            if(!data.type.startsWith("scene-")){receive(data);return;}
            if(data.request!==request)return;
            sceneInbox.push(data);
            if(!sceneInboxFrame)sceneInboxFrame=requestAnimationFrame(uploadScene);
        };
        next.onerror=()=>{
            if(worker!==next)return;
            state="error";
            showError("El navegador no pudo iniciar el lector de la maqueta.");
            showStartupLogo();
        };
    }

    function uploadScene(){
        sceneInboxFrame=0;
        const start=performance.now();
        // At least one message progresses even when an individual upload is costly.
        do {
            const data=sceneInbox[sceneInboxAt++];
            if(data.request===request)receive(data);
        } while(sceneInboxAt<sceneInbox.length&&performance.now()-start<sceneUploadMs);
        const elapsed=performance.now()-start;
        if(elapsed>8)sceneUploadMs=Math.max(2,sceneUploadMs-.5);
        else if(sceneInboxAt<sceneInbox.length&&elapsed<4)sceneUploadMs=Math.min(6,sceneUploadMs+.15);
        if(sceneInboxAt<sceneInbox.length){
            if(sceneInboxAt>128){sceneInbox.splice(0,sceneInboxAt);sceneInboxAt=0;}
            sceneInboxFrame=requestAnimationFrame(uploadScene);
        }else{sceneInbox.length=0;sceneInboxAt=0;}
    }

    function discardSceneMessages(){
        cancelAnimationFrame(sceneInboxFrame);
        sceneInboxFrame=sceneInboxAt=0;
        sceneInbox.length=0;
    }

    function watchModel(){
        clearTimeout(refreshTimer);
        if(source?.remote)refreshTimer=setTimeout(refreshModel,15000);
    }

    async function refreshModel(){
        const origin=source;
        function reviewBusy(){
            const status=review.status();
            return status.recording||status.playing||$("reviewDialog").open;
        }
        if(!origin?.remote||(state!=="ready"&&!preview3d)||document.hidden||reviewBusy()){watchModel();return;}
        const endpoint=origin.remote;
        const headers={"X-PlantaMinima-Session":endpoint.session};
        const poll=async()=>{
            const response=await fetch(endpoint.base+"index-stamp",{headers,mode:"same-origin",redirect:"error",signal:AbortSignal.timeout(10000)});
            if(!response.ok)throw new Error("La revisión todavía se está actualizando.");
            return response.json();
        };
        try {
            const update=await poll();
            if(origin!==source)return;
            if(update.stamp===modelStamp){
                if(state==="ready"&&meshMode)worker?.postMessage({type:"check-geometry",batches:renderer?.residency()?.batches});
                return;
            }
            refreshingModel=true;updateLoadingIndicator();
            const next=refreshWorker=startWorker();
            const remote={...endpoint,stamp:update.stamp,sharedCatalog:update.sharedCatalog===true};
            const file={...activeModelFile,size:update.bytes};
            const message=await new Promise((resolve,reject)=>{
                next.onmessage=({data})=>{
                    if(data.type==="ready")resolve(data);
                    if(data.type==="error")reject(new Error(data.message));
                };
                next.onerror=reject;
                next.postMessage({type:"open",file,remote,excludedUids,expectedStamp:update.stamp,quiet:true,retainGeometry:true,...viewport,pixels:5});
                refreshReject=reject;
            });
            if(origin!==source||(await poll()).stamp!==update.stamp)return;
            if(origin!==source||reviewBusy())return;
            let restored;
            if(state==="ready"&&camera){
                const snapshot=await review.capture("",0,0);
                const resolve=values=>!values.length?Promise.resolve([]):new Promise((resolve,reject)=>{
                    const ticket=++reviewSerial;
                    const timer=setTimeout(()=>{next.removeEventListener("message",done);reject(new Error("No se resolvieron las vistas en la revisión nueva."));},8000);
                    function done({data}){
                        if(data.type!=="review-identity"||data.ticket!==ticket)return;
                        next.removeEventListener("message",done);clearTimeout(timer);resolve(data.values);
                    }
                    next.addEventListener("message",done);
                    next.postMessage({type:"review-identity",ticket,values,resolve:true});
                });
                restored=await review.prepare(snapshot,resolve);
            }
            if(origin!==source||reviewBusy())return;
            worker.terminate();worker=next;refreshWorker=null;
            discardSceneMessages();request++;
            connectWorker(next);
            activeModelFile=file;source.remote=remote;
            for(const {reject} of reviewRequests.values())reject(new Error("La revisión de la maqueta cambió."));
            reviewRequests.clear();
            customLoad?.abort();customLoad=null;customReady=false;
            excludedIds=new Set();
            renderer?.invalidateModel();scenePlan=displayedPlan=null;
            resetSearch();
            if(restored){
                review.adopt(restored);
                restoreReviewState(restored);
            }else{
                hiddenIds=new Set();isolatedIds=partVisibilitySettings=null;appearanceHidden=new Set();
                review.initialize(remote.base.split("/").at(-2));
                renderer?.partVisibility(null);renderer?.visibility(hiddenIds,null);setFilterActive(false);
            }
            receive({...message,updated:true});
        } catch { /* A changing source is retried while the published revision remains navigable. */ }
        finally {
            if(origin===source){
                refreshWorker?.terminate();refreshWorker=null;refreshReject=null;
                refreshingModel=false;updateLoadingIndicator();watchModel();
            }
        }
    }

    let refreshReject;
    function load(file, directory = null, started = performance.now()) {
        discardSceneMessages();
        clearTimeout(refreshTimer);refreshWorker?.terminate();refreshWorker=null;refreshReject?.();refreshReject=null;
        refreshingModel=false;modelStamp=null;restore3d=false;
        previewCoveragePending=false;partVisibilitySettings=null;
        clearTimeout(cameraSaveTimer);saveLastCamera();restoredCamera=null;
        clearTimeout(viewTimer);
        viewTimer = null;
        queueStarted = 0;
        cancelReviewQuery();
        for(const {reject} of reviewRequests.values()) reject(new Error("La maqueta se cerró."));
        reviewRequests.clear();
        worker?.terminate();
        worker = null;
        stopStartupLogo();
        stopNavigationModes();
        $("sampleGround").disabled=true;
        preview3d = false;
        projectExtent=null;activeModelFile=file;appearanceHidden=new Set();
        const modelKey=file?(directory?.remote?.base?.split("/").at(-2)??((file.webkitRelativePath||file.name)+":"+file.size)):null;
        exclusionsKey=modelKey?"planta-minima-exclusions:"+modelKey:null;
        excludedIds=new Set();excludedUids=[];
        if(exclusionsKey){
            try{excludedUids=normalizedExclusions(directory?.remote?directory.exclusions?.uids:JSON.parse(localStorage.getItem(exclusionsKey))?.uids);}
            catch{}
        }
        review.initialize(modelKey);
        $("modelMaintenance").hidden=true;
        $("modelMaintenanceStatus").textContent="";
        indexedAttributeGroups=0;attributeSelectionMs=null;customLoad?.abort();customLoad=null;customReady=false;shownAttributes=null;
        aspectNames=new Map();selectedPartBounds=selectedParts=null;activeFilter=null;updateAspects(preferences.current,true);
        activeClip=null;clipPending=false;transitionCoverage=transitionAppearance=transitionVisibility=transitionLocked=undefined;
        renderer?.setStyles(new Map());renderer?.setClip(null);renderer?.partVisibility(null);
        hiddenIds = new Set(); isolatedIds = null; emphasis = false;
        renderer?.visibility(hiddenIds, isolatedIds);
        renderer?.emphasize(false);
        renderer?.clear();
        request++;
        source = directory;
        if(file&&directory?.remote)cameraFile("GET",undefined,directory).then(saved=>{
            if(source!==directory||!lastCameraValid(saved))return;
            restoredCamera=saved;
            if(state==="ready"&&meshMode&&!moved&&preferences.current.openView==="last")reviewPreview(saved,true);
        }).catch(()=>{});
        index = camera = frame = drawData = telemetry = scenePlan = displayedPlan = null;
        modelReach = 0;
        $("startupTitle").hidden = false;
        $("openGuide").hidden = !!file;
        $("toolbar").querySelector('[data-action="highlight"]').setAttribute("aria-pressed", "false");
        if (!file) $("toolbar").scrollTop = 0;
        collapsedGroups.add(4);
        prefetchLoading=false;
        setMeshPhase("idle");
        navigationAnchor = pointer = wheelTarget = focused = null;
        angles = { ...initialAngles };
        moved = meshMode = false;
        groundLevel = 0;
        canvas.hidden = false;
        canvas3d.hidden = true;
        state = file ? "loading" : "empty";
        openingStarted=performance.now();openingRequestedAt=started;
        firstDrawing=firstFrame=sceneFrame=null;openingSummary=null;
        navIntervals.reset(); drawTimes.reset(); renderer?.resetTimings();
        $("publishModelStatus").textContent="";
        const entry=source;
        if(entry?.remote){
            localStateApi(entry.remote.base+"opening-summary","GET",8192).then(data=>{
                if(entry===source&&data?.frame?.length===4&&data.frame.every(Number.isFinite)&&
                    data.frame[0]<=data.frame[2]&&data.frame[1]<=data.frame[3]&&[1,2].includes(data.axis)&&Number.isFinite(data.ground))
                    openingSummary=data;
            }).catch(()=>{});
        }
        bytes = file?.size || 0;
        lastProgress = 0;
        clearSelection();
        resetSearch();
        setFilterActive(false);
        $("searchUid").value = "";
        $("searchStatus").textContent = "";
        $("findObject").disabled = $("searchUid").disabled = true;
        $("errorBox").hidden = true;
        $("loadBox").hidden = !file;
        $("loadProgress").value = 0;
        $("loadText").textContent = "Cargando…";
        showStartupLogo();
        redraw();
        if (!file) return;
        worker = startWorker();
        connectWorker(worker);
        worker.postMessage({ type: "open", file, retainGeometry: !!source, remote: source?.remote,excludedUids,
            ...viewport, pixels: 5 });
    }

    function receive(message) {
        if(message.type==="index-saved"&&index){
            index.indexSaved=message.saved;
            index.indexSaveStatus=message.status;
        } else if (message.type === "source-retry") {
            $("loadText").textContent="La maqueta se está actualizando. Reintentando…";
        } else if (message.type === "progress" && performance.now() - lastProgress > 90) {
            lastProgress = performance.now();
            const progress = Math.min(.999, message.consumed / bytes);
            $("loadProgress").value = progress;
            $("loadText").textContent = `Cargando… ${Math.floor(progress * 100)} %`;
        } else if (message.type === "preview") {
            if(message.continued&&preview3d){
                if(firstDrawing){
                    coverageRevision++;
                    queueView(0);
                }else previewCoveragePending=true;
                return;
            }
            $("startupTitle").hidden = true;
            stopStartupLogo();
            drawData = message;
            camera = resizeCamera(message.camera, viewport, false);
            const stored=openingSummary;
            const box=message.frame;
            const reuse=message.geometry&&stored?.axis===message.axis&&
                box[0]<=stored.frame[2]&&box[2]>=stored.frame[0]&&box[1]<=stored.frame[3]&&box[3]>=stored.frame[1];
            frame=reuse?stored.frame:box;
            if (message.geometry) {
                groundLevel=reuse?stored.ground:Number.isFinite(message.ground)?message.ground:0;
                preview3d = true;
                enter3d(true);
            } else redraw();
        } else if (message.type === "ready") {
            $("startupTitle").hidden = true;
            stopStartupLogo();
            const canKeep = (moved||message.updated) && camera;
            index = { objects: message.objects, parts: message.parts, geometryParts: message.geometryParts, elapsed: message.elapsed,indexCache:message.indexCache,stamp:message.stamp,phases:message.indexPhases };
            modelStamp=message.stamp;
            if(source?.remote&&modelStamp){source.remote.stamp=modelStamp;watchModel();}
            state = "ready";
            coverageRevision++;
            preview3d = false;
            previewCoveragePending=false;
            $("findObject").disabled = $("searchUid").disabled = false;
            frame = message.frame;
            aspectNames=new Map(message.aspects);renderer?.aspectNames(aspectNames);updateAspects(preferences.current,true);
            modelReach = Math.hypot(frame[2] - frame[0], frame[3] - frame[1]) * 3;
            groundLevel = message.ground;
            if(source?.remote&&message.geometryParts){
                localStateApi(source.remote.base+"opening-summary","PUT",8192,
                    JSON.stringify({frame:message.frame,ground:message.ground,axis:message.axis})).catch(()=>{});
            }
            const order=[0,message.axis,3-message.axis];
            projectExtent=[...order.map(i=>message.extent[i]),...order.map(i=>message.extent[i+3])];
            if (!canKeep) fit(false);
            $("loadBox").hidden = true;
            if (message.geometryParts){
                enter3d(!canKeep,!!message.updated);
                if(!canKeep&&restoredCamera&&preferences.current.openView==="last")reviewPreview(restoredCamera,true);
            }
            else { meshMode = false; canvas3d.hidden = true; canvas.hidden = false; queueView(); }
        } else if (message.type === "view" && message.request === request) {
            drawData = message;
            redraw();
        } else if (message.type === "object" && message.ticket === selectionTicket) {
            selectedObject = message.object ? { ...message.object, axis: message.axis } : null;
            refreshSelectionBox(); redraw();
            showAttributes(selectedObject, undefined, source ? "Cargando atributos…" : "");
        } else if (message.type === "object-attributes" && message.ticket === selectionTicket) {
            showAttributes(selectedObject, message.values, message.unavailable ? "Atributos de origen no disponibles." : "");
        } else if (message.type === "selection-assembly" && message.result && assemblySelections.has(message.id)) {
            selectionAssemblies.set(message.id,message.result);
            applySelectionPaint();
            refreshSelectionBox();
            syncSearchSelection();
            redraw();
        } else if (message.type === "object-bounds" && message.ticket === selectionTicket) {
            selectedObject = message.object;
            refreshSelectionBox(); redraw();
        } else if (message.type === "object-common" && message.ticket === selectionTicket) {
            selectedObject = message.object;
            refreshSelectionBox(); redraw();
            showAttributes(selectedObject, message.values, `${selectedIds.size} objetos seleccionados`);
        } else if (message.ticket === searchTicket && attributeSelectionPending && message.type === "attribute-progress") {
            attributeAction(`Buscando coincidencias · ${message.complete}/${message.total} grupos`,true);
        } else if (message.ticket === searchTicket && attributeSelectionPending && message.type === "attribute-error") {
            attributeSelectionPending=false;
            attributeAction(message.message);
        } else if (message.ticket === searchTicket && attributeSelectionPending && message.type === "attribute-selection") {
            attributeSelectionPending=false;indexedAttributeGroups=message.indexedGroups??0;attributeSelectionMs=message.elapsed??null;
            setEmphasis(false);
            setFilterActive(false);
            setSelection(message.ids,false,null,message.values);
            const count=selectedIds.size;
            attributeAction(`${count} ${count===1?"elemento seleccionado":"elementos seleccionados"}${message.errors?` · ${message.errors} grupos con error`:""}`);
        } else if (message.type === "search-results" && message.ticket === searchTicket) {
            showSearchResults(message);
        } else if (message.type === "search-error" && message.ticket === searchTicket) {
            $("searchStatus").textContent = message.message;
            $("cancelSearch").hidden = true;
            searchSelectionPending = filterPending = false;
        } else if (message.type === "search-selection" && message.ticket === searchTicket && searchSelectionPending) {
            searchSelectionPending = false;
            setSelection(message.ids);
            if (filterPending) setFilterActive(true);
            filterPending = false;
        } else if (message.type.startsWith("review-")) {
            settleReview(message);
        } else if(message.type==="geometry-changed"){
            coverageRevision++;
            queueView(0);
        } else if(message.type==="prefetch-state"){
            prefetchLoading=message.active;
            updateLoadingIndicator();
        } else if (message.type === "node-file") {
            serveNode(message);
        } else if (message.type.startsWith("scene-") && message.request === request && meshMode) {
            if(message.occludedParts&&scenePlan){
                const first=!scenePlan.occludedParts;
                scenePlan.occludedParts=message.occludedParts;
                if(first&&camera){
                    const current=sceneFrustum(camera,angles,viewport,transitionAppearance?.fov??preferences.current.fov,frame);
                    if(!sameOcclusionPose(scenePlan.frustum,current))queueView(0);
                }
            }
            if (message.type === "scene-start") {
                scenePlan.origin = message.origin;
                scenePlan.incremental = message.incremental;
                scenePlan.refreshing=!!message.refreshNodes;
                renderer.begin(message.origin, message.incremental, message.evicted,scenePlan.refreshing);
                setMeshPhase(message.incremental ? "updating" : "loading");
            }
            else if (message.type === "scene-batch") {
                if (renderer.add(message.batch, message.upgrade, message.early&&!scenePlan?.refreshing, message.batchId)) {
                    firstDrawing ??= { ms: performance.now() - openingStarted, beforeIndex: state === "loading" };
                    if(preview3d&&previewCoveragePending){
                        previewCoveragePending=false;
                        coverageRevision++;
                        queueView(0);
                    }else redraw();
                }
            } else if (message.type === "scene-base") {
                if (!scenePlan?.preserveDetail&&!scenePlan?.refreshing) {
                    presentScene(message);
                    redraw();
                }
                setMeshPhase(scenePlan?.incremental ? "updating" : "refining");
            } else if (message.type === "scene-background") {
                telemetry = { ...telemetry, ...message, type:"scene-end" };
                setMeshPhase("done",!message.backgroundDone);
            } else if (message.type === "scene-end") {
                if (message.refreshErrors||!scenePlan?.incremental&&scenePlan?.preserveDetail&&message.errors) {
                    renderer.discardStaging();
                    scenePlan = displayedPlan;
                } else {
                    presentScene(message);
                    redraw();
                    telemetry = { ...message };
                    if (!message.parts && message.errors) scenePlan = null;
                }
                setMeshPhase("done",!!message.backgroundPending);
            }
        } else if (message.type === "error") {
            if (message.stage === "open") {
                if(preview3d&&firstDrawing){$("loadText").textContent="Vista provisional · esperando una revisión válida";watchModel();return;}
                state = "error"; showStartupLogo();
            }
            else if (message.stage === "scene") { scenePlan = null; setMeshPhase("error"); }
            showError(message.message);
        }
    }

    async function serveNode({ request, path }) {
        const target = worker;
        try {
            if (!source || !modelFile.test(path)) throw new Error("Ruta de datos de maqueta inválida.");
            const file = await source.get(path);
            if (target === worker) worker.postMessage({ type: "node-response", request, file });
        } catch (error) {
            if (target === worker) worker.postMessage({ type: "node-response", request, error: error.message });
        }
    }

    let routeOpen;
    function startRouteOpen(){
        routeOpen?.abort();
        routeOpen=new AbortController();
        return routeOpen.signal;
    }

    async function openHandle(root,signal,started) {
        let data = root, channel;
        try { channel = await data.getFileHandle("octree.bytes"); }
        catch (error) {
            if (error.name !== "NotFoundError") throw error;
            data = await root.getDirectoryHandle("data");
            channel = await data.getFileHandle("octree.bytes");
        }
        const folders = new Map();
        const get = async path => {
            const [name, filename] = path.split("/");
            if(!filename)return (await data.getFileHandle(name)).getFile();
            if (!folders.has(name)) folders.set(name, data.getDirectoryHandle(name === "proceduralnodes" ? "proceduralNodes" : name));
            const directory = await folders.get(name);
            return (await directory.getFileHandle(filename)).getFile();
        };
        const file=await channel.getFile();
        signal.throwIfAborted();
        load(file,{get},started);
        $("modelsDialog").close();
    }

    function showRouteHint(message) {
        $("routeHint").textContent = message;
        $("routeHint").hidden = !message;
    }

    function matchesRouteFolder(route, name) {
        const leaf = route.path.split(/[\\/]+/).filter(Boolean).at(-1);
        return !leaf || /^[a-z]:$/i.test(leaf) || leaf.toLowerCase() === name.toLowerCase();
    }

    async function openDirectory(route) {
        const started=performance.now();
        const signal=startRouteOpen();
        showRouteHint("");
        try {
            if (directSession) {
                showRouteHint(`Abriendo ${route.name}…`);
                const response = await fetch("/api/model", { method: "POST", mode: "same-origin",
                    headers: { "X-PlantaMinima-Session": directSession, "Content-Type": "application/json" },
                    body: JSON.stringify({ path: route.path }), redirect: "error",signal });
                const model = await response.json();
                signal.throwIfAborted();
                if (!response.ok) throw new Error(model.error || "El servicio local no pudo abrir la maqueta.");
                if (!/^[0-9a-f]{64}$/.test(model.id) || !Number.isSafeInteger(model.bytes) || model.bytes < 1) {
                    throw new Error("Respuesta de apertura no válida.");
                }
                const base = `${location.origin}/api/model/${model.id}/`;
                load({ size: model.bytes, url: base + "octree.bytes" }, { routePath:route.path,exclusions:model.exclusions,remote: { base, session: directSession,network:model.network===true,stamp:model.stamp,sharedCatalog:model.sharedCatalog===true } },started);
                $("modelMaintenance").hidden=false;
                if(model.purge)showCacheMaintenance(model.purge,source?.remote);
                $("modelsDialog").close();
                return;
            }
            const saved = await preferences.routeHandle(route);
            if (saved && matchesRouteFolder(route, saved.name) && await saved.queryPermission({ mode: "read" }) === "granted") {
                try { await openHandle(saved,signal,started); return; }
                catch (error) { if (!["NotFoundError", "NotReadableError"].includes(error.name)) throw error; }
            }
            showRouteHint("Usá Abrir carpeta… para elegir la maqueta. La apertura directa de rutas requiere el lector local.");
        } catch (error) {
            if (signal.aborted || error.name === "AbortError") return;
            showRouteHint("No se pudo abrir la carpeta. " + error.message);
        }
    }

    function openDirectoryFiles(files) {
        let channel = null;
        for (const file of files) {
            const path = file.webkitRelativePath.toLowerCase();
            if (/^[^/]+\/(?:data\/)?octree\.bytes$/.test(path) && (!channel || path.length < channel.webkitRelativePath.length)) channel = file;
        }
        if (!channel) {
            const message = "La carpeta elegida no contiene el índice de una maqueta.";
            if ($("modelsDialog").open) showRouteHint(message);
            else showError(message);
            return;
        }
        const prefix = channel.webkitRelativePath.toLowerCase().slice(0, -"octree.bytes".length);
        const catalog = new Map();
        for (const file of files) {
            const path = file.webkitRelativePath.toLowerCase();
            if (!path.startsWith(prefix)) continue;
            const key = path.slice(prefix.length);
            if (modelFile.test(key)) catalog.set(key, file);
        }
        $("modelsDialog").close();
        load(channel, { get(path) {
            const file = catalog.get(path.toLowerCase());
            if (!file) throw new Error("El nodo no está en la carpeta seleccionada.");
            return file;
        } });
    }

    function ensureRenderer() {
        if (renderer) return;
        renderer = createMeshRenderer(canvas3d, () => {
            stopStartupLogo();
            if (meshMode) {
                restore3d = true;
                meshMode = false;
                if(groundSampling)setGroundSampling(false);
                $("sampleGround").disabled=true;
                discardSceneMessages();
                scenePlan = displayedPlan = null;
                setMeshPhase("idle");
                worker?.postMessage({ type: "scene-cancel" });
                canvas.hidden = false;
                canvas3d.hidden = true;
                showError("Se interrumpió WebGL. El visor recuperará la vista al restablecerse.");
                queueView();
            }
        }, () => {
            if(restore3d&&(index?.geometryParts||preview3d)){
                restore3d=false;
                $("errorBox").hidden=true;
                enter3d(false,true);
            }else if(state==="empty"||state==="error")showStartupLogo();
        }, true);
        renderer.selectionStyle(preferences.current.selectionMode);
        renderer.aspectNames(aspectNames);
        renderer.aspects(disabledAspects);
    }

    function showStartupLogo() {
        if (logoLoop || state === "ready") return;
        $("startupTitle").hidden = false;
        let last;
        try {
            ensureRenderer();
            logoMesh ??= createStartupLogo();
            renderer.clear([0, 0, 0]);
            renderer.add(logoMesh);
            $("workspace").classList.add("logo-visible");
            canvas.hidden = true;
            canvas3d.hidden = false;
        } catch { return; }
        const appearance = { fov: 38, background: "light", ground: false, transparency: false };
        const spin = time => {
            if(last===undefined||time-last>=31){
                if(!logoPointer&&last!==undefined)logoAngle=normalizeYaw(logoAngle+Math.min(100,time-last)/3800);
                last=time;
                const width = Math.max(1, $("toolbar").offsetLeft);
                const logoViewport = { ...viewport, width };
                const scale = Math.max(1, width / viewport.height);
                renderer.draw({ x: 0, y: 0, z: 1.95, span: 8.4 * scale },
                    {yaw:logoAngle,pitch:logoPitch},logoViewport,appearance,0,Infinity,0,undefined,true);
            }
            logoLoop = requestAnimationFrame(spin);
        };
        logoLoop = requestAnimationFrame(spin);
    }

    function stopStartupLogo() {
        if (!logoLoop) return;
        cancelAnimationFrame(logoLoop);
        logoLoop=0;
        if(logoPointer&&canvas3d.hasPointerCapture(logoPointer.id))canvas3d.releasePointerCapture(logoPointer.id);
        logoPointer=null;
        canvas3d.classList.remove("dragging");
        $("workspace").classList.remove("logo-visible");
        renderer?.clear();
        canvas.hidden = false;
        canvas3d.hidden = true;
    }

    function enter3d(resetFrame = false, preserveSelection=false) {
        if (!index?.geometryParts && !preview3d) return;
        try { ensureRenderer(); }
        catch (error) { showError(error.message); queueView(); return; }
        meshMode = true;
        $("sampleGround").disabled=false;
        canvas.hidden = true;
        canvas3d.hidden = false;
        if (resetFrame) fit(true);
        else overviewDistance = distanceFor(overviewCamera(true));
        if(!preserveSelection)clearSelection();
        queueView(0);
    }

    function distanceFor(view) {
        return cameraDistance(view, preferences.current.fov, viewport.width, viewport.height);
    }

    function overviewCamera(perspective) {
        const fitted = { ...planner.fitCamera(frame, viewport.width, viewport.height), z: groundLevel };
        if (perspective) fitted.span = Math.max(fitted.span, perspectiveSpan(fitted, frame, initialAngles, preferences.current.fov));
        return fitted;
    }

    function fit(perspective = meshMode) {
        if (!frame) return;
        camera = overviewCamera(perspective);
        if (perspective) overviewDistance = distanceFor(camera);
    }

    function home() {
        angles = { ...initialAngles };
        navigationAnchor = wheelTarget = focused = null;
        moved = false;
        fit();
        clearSelection();
        queueView(0);
    }

    function presentScene(message) {
        if (renderer.publish(!message.errors && (message.eligible === 0 || activeClip && !message.parts)))
            displayedPlan = scenePlan;
    }

    function updateLoadingIndicator(){
        const indicator=$("detailLoading"), label=refreshingModel?"Actualizando maqueta…":"Cargando…";
        indicator.hidden=!sceneLoading&&!prefetchLoading&&!refreshingModel;
        if(indicator.textContent!==label)indicator.textContent=label;
    }

    function setMeshPhase(phase, background=false) {
        meshPhase = phase;
        sceneLoading=background||["loading","refining","updating"].includes(phase);
        updateLoadingIndicator();
    }

    function sameOcclusionPose(a,b){
        return a.origin.every((value,i)=>value===b.origin[i])&&a.forward.every((value,i)=>value===b.forward[i]);
    }

    function queueView(delay = meshMode ? 125 : 32) {
        redraw();
        if (state !== "ready" && !preview3d || !camera) return;
        if(videoReader&&worker===videoReader){viewAfterVideo=true;return;}
        clearTimeout(viewTimer);
        const now = performance.now();
        if (!queueStarted) queueStarted = now;
        const wait = Math.min(delay, Math.max(0, 350 - (now - queueStarted)));
        viewTimer = setTimeout(() => {
            queueStarted = 0;
            viewTimer = null;
            if (!meshMode) {
                worker.postMessage({ type:"view",request:++request,camera,pixels:Math.max(5,preferences.current.minimumPixels) });
                return;
            }
            if(state==="ready"&&moved){
                clearTimeout(cameraSaveTimer);
                cameraSaveTimer=setTimeout(saveLastCamera,800);
            }
            const fov=transitionAppearance?.fov??preferences.current.fov;
            const frustum = sceneFrustum(camera, angles, viewport, fov, frame);
            const focusDepth = navigationDepth(camera, angles, viewport, fov, navigationAnchor);
            const depth = focusDepth > 0 && Number.isFinite(focusDepth) ? focusDepth : distanceFor(camera);
            const relative = depth / overviewDistance;
            const close = closestDetailTarget(frustum);
            const detail = close || relative < .14 ? 2 : relative < .42 ? 1 : 0;
            const occlusion=state==="ready"&&transitionCoverage===undefined&&preferences.current.textureMode!=="blueprint"&&renderer.canDeferOccluded();
            const next = { frustum, depth, detail, close, occlusion, revision:coverageRevision };
            // Measure from the last covered camera. Losing a close target
            // leaves its fine geometry resident without scheduling a downgrade.
            if (scenePlan?.revision===next.revision && scenePlan.occlusion===occlusion &&
                (!scenePlan.occludedParts||sameOcclusionPose(scenePlan.frustum,frustum)) &&
                insideSceneMargin(scenePlan, next) && (!close || scenePlan.close?.id === close.id) &&
                detail <= scenePlan.detail) return;
            next.preserveDetail = insideSceneMargin(displayedPlan, next, 2);
            next.requestedAt=performance.now();
            scenePlan = next;
            if(renderer.resumeZone(camera))redraw();
            const residency=renderer.residency();
            setMeshPhase(residency?.batches.length ? "updating" : "loading");
            discardSceneMessages();
            clipPending=false;
            worker.postMessage({ type: "scene", request: ++request, camera: { ...camera, frustum }, pixels: 5,
                detail, close: close ? { id: close.id, distance: close.distance } : null,
                clip:transitionCoverage===undefined?activeClip:transitionCoverage, workers: state==="ready"&&source?.remote?.network&&navigator.deviceMemory>=4?3:2,
                progressive:true,residency,aspects:disabledAspects,minimumPixels:preferences.current.minimumPixels,occlusion });
        }, wait);
    }

    let lastHeightRange;
    function showHeightLegend(range){
        const legend=$("heightLegend");
        legend.hidden=range==null;
        if(range==null||range===lastHeightRange)return;
        lastHeightRange=range;
        const bar=document.createElement("i");
        const rgb=at=>"rgb("+elevationColor(at).map(v=>Math.round(v*255)).join(",")+")";
        bar.style.background="linear-gradient(to top,"+Array.from({length:17},(_,i)=>rgb(i/16)).join(",")+")";
        legend.replaceChildren(bar,...Array.from({length:9},(_,i)=>{
            const tick=document.createElement("span"), t=.5-i/8, d=Math.abs(t), inner=Math.max(1,range/50),outer=.25/(.5-.25/inner);
            const value=Math.sign(t)*(d<=.25?d/inner:.5+(d-.5)/outer)*range*2;
            tick.style.top=i*12.5+"%";tick.textContent=new Intl.NumberFormat("es-AR",{maximumFractionDigits:2}).format(value)+" m";
            if(i===4)tick.textContent+=" · suelo";
            return tick;
        }));
    }

    function redraw() {
        if(!drawPending)drawPending=requestAnimationFrame(paintViewport);
    }

    function flushViewport(){
        if(drawPending){cancelAnimationFrame(drawPending);paintViewport();}
        else renderer?.flush();
    }

    const navIntervals=createFrameTimings(), drawTimes=createFrameTimings();
    let lastPaintAt=0, smoothMotionFrames=0, motionAaRetry=0, motionLastPaint=false;
    function paintViewport(now=performance.now()){
        drawPending=0;
        const frameInterval=now-lastPaintAt;
        lastPaintAt=now;
        compass.draw(preferences.current.compass, angles, meshMode && !!camera);
        const current=transitionAppearance?{...preferences.current,...transitionAppearance}:preferences.current;
        const range=elevationRange(projectExtent,groundLevel);
        showHeightLegend(meshMode&&projectExtent&&current.textureMode==="height"&&!emphasis&&!review.neutral()?range:null);
        if (meshMode) {
            const options=emphasis||review.neutral()?{...current,background:"light",groundColor:"#a7a7a7",groundOpacity:emphasis ? .4 : 1,textureMode:"normal"}:current;
            const moving=!!pointer||keyboard.keys.size>0||walking||transitionCoverage!==undefined;
            if(!moving||frameInterval>70) {
                smoothMotionFrames=0;
            } else if(frameInterval>23) {
                smoothMotionFrames=0;
                motionAaRetry=now+450;
            } else if(frameInterval>0&&now>=motionAaRetry) {
                smoothMotionFrames=Math.min(4,smoothMotionFrames+1);
            }
            const canSmoothMotion=options.contours&&smoothMotionFrames===4;
            const smaa=state==="ready"&&meshPhase==="done"&&(!moving||canSmoothMotion)&&navigator.deviceMemory>=4;
            const drawStarted=performance.now();
            if(moving&&motionLastPaint&&frameInterval>0)navIntervals.add(frameInterval);
            motionLastPaint=moving;
            const submitted=renderer.draw(camera,angles,viewport,{...options,elevationRange:range,smaa,contactShadows:state==="ready"},
                groundLevel,navigationDepth(camera,angles,viewport,preferences.current.fov,navigationAnchor),modelReach,review.points(),true);
            const submittedAt=performance.now();
            if(submitted!=null)drawTimes.add(submittedAt-drawStarted);
            if(submitted>0){
                firstFrame??={ms:submittedAt-openingRequestedAt,beforeIndex:state==="loading"};
                if(scenePlan===displayedPlan&&scenePlan?.requestedAt!=null&&sceneFrame?.request!==request)
                    sceneFrame={request,ms:submittedAt-scenePlan.requestedAt};
            }
            review.overlays(projectReviewPoint);
        } else {
            if($("reviewOverlay").hasChildNodes())$("reviewOverlay").replaceChildren();
            drawMap();
        }
    }

    function drawMap() {
        if (canvas.hidden) return;
        const { width, height, ratio } = viewport;
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        const rgb = viewerBackgrounds[camera ? preferences.current.background : "light"];
        context.fillStyle = `rgb(${rgb.map(v => Math.round(v * 255)).join(",")})`;
        context.fillRect(0, 0, width, height);
        if (!camera || !drawData) return;
        const scale = width / camera.span;
        const left = camera.x - camera.span / 2, top = camera.y + height / (2 * scale);
        const palette = ["#4d647a", "#315b78", "#186957", "#7e5339"], minimum=preferences.current.minimumPixels;
        for (let i = 0; i < drawData.ids.length; i++) {
            const id = drawData.ids[i];
            if (hiddenIds.has(id) || (isolatedIds && !isolatedIds.has(id))) continue;
            const p = i * 4, b = drawData.coords;
            const w=(b[p+2]-b[p])*scale,h=(b[p+3]-b[p+1])*scale;
            if(Math.max(w,h)<minimum)continue;
            const x=(b[p]-left)*scale,y=(top-b[p+3])*scale;
            context.strokeStyle=paintSelection.has(id)?"#f93131":palette[drawData.types[i]];
            context.strokeRect(x,y,Math.max(1,w),Math.max(1,h));
        }
    }

    function readAttributeLayout(raw) {
        const defaultGroups = [[0, "Favoritos"], [1, "Dimensiones"], [2, "Fechas"], [3, "Codigos"], [4, "Otros"]];
        const groups = new Map(raw?.startsWith("MVATTRPREF2") ? [] : defaultGroups);
        const categories = new Map();
        for (const line of raw?.split(/\r?\n/).slice(1) ?? []) {
            const row = /^([GC]) (\d{1,6}) "((?:[^"\\]|\\.)+)"$/.exec(line);
            if (!row) continue;
            const id = Number(row[2]), label = row[3].replace(/\\(.)/g, "$1");
            if (row[1] === "G") groups.set(id, label);
            else categories.set(label.toLowerCase(), id);
        }
        groups.set(4, "Otros");
        if (groups.size === 1) for (const [id, label] of defaultGroups) groups.set(id, label);
        return { groups, categories };
    }

    async function loadCustomAttributes(){
        if(customLoad||customReady||!source||state!=="ready")return;
        const controller=customLoad=new AbortController(), {signal}=controller;
        try {
            const definitions=await readModelStyleCatalog(await reviewCustomFile("attributes.xlsx",signal));
            if(!definitions.length)return;
            const saved=await readModelStyleValues(await reviewCustomFile("attributedata.xlsx",signal),null,signal);
            signal.throwIfAborted();
            const supported=definitions.flatMap(({id,name,field,fallback,expression})=>{
                try{return [{id,name,field,fallback,filter:modelStyleFilter(expression),values:saved.get(id)}];}catch{return [];}
            });
            if(!supported.length)return;
            worker.postMessage({type:"custom-definitions",definitions:supported});customReady=true;
            const ticket=selectionTicket;
            if(selectedIds.size===1)worker.postMessage({type:"object",ticket,id:selected,attributes:true});
            else if(selectedIds.size>1)worker.postMessage({type:"common",ticket,ids:Uint32Array.from(selectedIds),attributes:true});
        }catch{}finally{if(customLoad===controller){customLoad=null;customReady=true;}}
    }

    function quantityFields(){
        const {groups,categories}=attributeLayout, listed=new Map(), spelling=new Map();
        for(const name of [...nativeSearchFields,"Material","Size","UID",...preferences.current.searchFields,...(shownAttributes?.values??[]).filter(v=>!v[2]).map(v=>v[0])])spelling.set(name.toLowerCase(),name);
        for(const name of [...categories.keys(),...Object.keys(preferences.current.attributeCategories)])if(!spelling.has(name))spelling.set(name,name);
        for(const [key,name] of spelling){
            const id=preferences.current.attributeCategories[key]??categories.get(key)??(key==="uid"||nativeSearchFields.includes(name)||["Size","Material"].includes(name)?0:4);
            if(!groups.has(id))continue;
            if(!listed.has(id))listed.set(id,[]);
            listed.get(id).push(name);
        }
        const compare=new Intl.Collator("es",{numeric:true}).compare;
        return [...listed].sort(([a],[b])=>a-b).map(([id,names])=>[groups.get(id),names.sort(compare)]);
    }

    function showAttributes(object, values = [], status = "") {
        shownAttributes={object,values,status};
        if(object&&values.length)loadCustomAttributes();
        const table = $("attributes");
        table.replaceChildren();
        if (object) {
            const { groups, categories } = attributeLayout;
            const byGroup = new Map();
            const rows = object.count ? values.map(([name,value,custom])=>[name,value,!custom&&name!=="Partes",custom]) :
                [["UID",object.uid,true],...values.map(([name,value,custom])=>[name,value,!custom,custom]),
                    ["Partes",object.parts,false],["Triángulos del índice",object.triangles,false]];
            for (const pair of rows) {
                const key = pair[0].toLowerCase();
                const id = preferences.current.attributeCategories[key] ?? categories.get(key) ?? (groups.has(0) && ["name", "description", "tag"].includes(key) ? 0 : 4);
                const category = groups.has(id) ? id : 4;
                if (!byGroup.has(category)) byGroup.set(category, []);
                byGroup.get(category).push(pair);
            }
            const order = [...groups.keys()].filter(id => id !== 4).sort((a, b) => a - b).concat(4);
            const collator = new Intl.Collator("es", { sensitivity: "accent", numeric: true });
            for (const id of order) {
                const rows = byGroup.get(id);
                if (!rows?.length) continue;
                const header = document.createElement("th");
                header.scope = "rowgroup";
                header.colSpan = 2;
                const toggle = document.createElement("button");
                toggle.type = "button";
                toggle.className = "attribute-group";
                toggle.textContent = groups.get(id);
                header.append(toggle);
                table.insertRow().append(header);
                const members = [];
                for (const [label, value, searchable, custom] of rows.sort(([a], [b]) => collator.compare(a, b))) {
                    const name = document.createElement("th");
                    name.scope = "row";
                    name.textContent = label;
                    const row = table.insertRow();
                    row.append(name);
                    row.tabIndex=-1;
                    if(custom)row.className="attribute-custom";
                    const text=String(value??"");
                    row.insertCell().textContent=text;
                    attributeRows.set(row,{name:label,value:text,searchable});
                    members.push(row);
                }
                const layout = () => {
                    const collapsed = collapsedGroups.has(id);
                    toggle.setAttribute("aria-expanded", String(!collapsed));
                    for (const row of members) row.hidden = collapsed;
                };
                toggle.addEventListener("click", () => {
                    if (!collapsedGroups.delete(id)) collapsedGroups.add(id);
                    layout();
                });
                layout();
            }
        }
        const message = $("attributeStatus");
        message.textContent = status || (!selectedIds.size ? "Hacé clic en un objeto para consultar sus atributos." : "");
        message.hidden = !message.textContent;
        $("organizeAttributes").disabled=!values.length;
    }

    function applySelectionPaint() {
        paintSelection = selectedIds;
        if (selectionAssemblies.size) {
            paintSelection = new Set(selectedIds);
            for (const {members} of selectionAssemblies.values()) for (const id of members) paintSelection.add(id);
        }
        renderer?.select(paintSelection,selectedParts);
    }

    function clearSelection() {
        if(attributeSelectionPending)stopSearch();
        selectionTicket++;
        worker?.postMessage({ type: "common-cancel" });
        selected = selectedObject = null;
        selectedPartBounds=selectedParts=null;
        assemblySelections.clear();selectionAssemblies.clear();
        worker?.postMessage({type:"selection-scope",ids:[]});
        refreshSelectionBox();
        selectedIds = new Set();
        applySelectionPaint();
        syncSearchSelection();
        if (emphasis) setEmphasis(false);
        showAttributes(null);
    }

    function setSelection(ids, reopen = true, knownObject = null, commonValues, parts=null, partBounds=null, assemblyChange={}) {
        if(attributeSelectionPending)stopSearch();
        selectedIds = new Set(ids);
        selectedParts=parts;selectedPartBounds=partBounds;
        selected = selectedIds.size === 1 ? selectedIds.values().next().value : null;
        selectedObject = selected != null && knownObject?.id === selected ? knownObject : null;
        for (const id of assemblySelections) if (!assemblyChange.extend || !selectedIds.has(id)) {
            assemblySelections.delete(id);selectionAssemblies.delete(id);
        }
        const assembly = assemblyChange.id;
        if (assembly != null && meshMode && source) assemblySelections.add(assembly);
        worker.postMessage({type:"selection-scope",ids:[...assemblySelections],read:selectedIds.size>1?assembly:null});
        refreshSelectionBox();
        applySelectionPaint();
        syncSearchSelection();
        const size = selectedIds.size, ticket = ++selectionTicket;
        if (!size && emphasis) setEmphasis(false);
        showAttributes(selectedObject, undefined, size > 1 ? `Consultando atributos comunes de ${size} objetos…` : size ? "Consultando objeto…" : "");
        if (size && reopen && preferences.current.controlsVisible && preferences.current.controlTab !== "Attributes") {
            preferences.save({ controlTab: "Attributes" });
        }
        if (!size) worker.postMessage({ type: "common-cancel" });
        if (size === 1) worker.postMessage({ type: "object", ticket, id: selected, attributes: !!source,
            assembly: assemblySelections.has(selected)&&!selectionAssemblies.has(selected) });
        if (size > 1) {
            const items = Uint32Array.from(selectedIds);
            worker.postMessage({ type: "common", ticket, ids: items, attributes: !!source, values:commonValues }, [items.buffer]);
        }
        redraw();
    }

    function selectObject(id, additive = false, knownObject = null, reopen = true) {
        if (!additive) { setSelection(id == null ? [] : [id], reopen, knownObject,undefined,null,null,{id}); return; }
        if (id == null) return;
        const next = new Set(selectedIds);
        let anchor=id;
        for (const [candidate,{members}] of selectionAssemblies) if (members.includes(id)) {anchor=candidate;break;}
        const added=!next.delete(anchor);
        if (added) next.add(id);
        setSelection(next,reopen,knownObject,undefined,null,null,{id:added?id:null,extend:true});
    }

    function applyVisibility(kind) {
        if (!camera || (kind !== "all" && !selectedIds.size)) return;
        if (kind === "all") { hiddenIds = new Set(); isolatedIds = null; renderer?.partVisibility(null); }
        if (kind === "only") { isolatedIds = new Set(paintSelection); for (const id of paintSelection) hiddenIds.delete(id); }
        if (kind === "hide") { for (const id of paintSelection) hiddenIds.add(id); clearSelection(); }
        updateVisibility();
        queueView(0);
    }

    function normalizedExclusions(values) {
        if(!Array.isArray(values))return [];
        if(values.length>100000||values.some(uid=>typeof uid!=="string"||!tourUid.test(uid))){
            throw new Error("Usá hasta 100.000 UID válidos, uno por línea.");
        }
        return [...new Set(values.map(uid=>uid.toLowerCase()))];
    }
    async function saveExclusions(values) {
        if(savingExclusions||state!=="ready")return false;
        const owner=worker, key=exclusionsKey, next=normalizedExclusions(values), data=JSON.stringify({uids:next});
        savingExclusions=true;
        try{
            if(source?.remote)await localStateApi(source.remote.base+"exclusions","PUT",4*1024*1024,data);
            else localStorage.setItem(key,data);
            if(key!==exclusionsKey)return false;
            excludedUids=next;
            worker.postMessage({type:"exclusions",uids:next});
            const ids=await reviewIdentity(next,true);
            if(owner!==worker)return false;
            excludedIds=new Set(ids.filter(id=>id!=null));
            stopSearch();resetSearch();
            if([...paintSelection].some(id=>excludedIds.has(id)))clearSelection();
            updateVisibility();queueView(0);
            return true;
        }finally{savingExclusions=false;}
    }
    async function excludeSelected() {
        if(!selectedIds.size||state!=="ready")return;
        try{await saveExclusions(excludedUids.concat((await reviewIdentity([...paintSelection],false)).filter(Boolean)));}
        catch(error){showError(error.message);}
    }
    function organizeExclusions() {
        if(state!=="ready")return;
        const dialog=$("reviewDialog"), body=$("reviewBody"), status=$("reviewStatus");
        $("reviewTitle").textContent="Exclusiones de esta maqueta";status.textContent="";
        const list=document.createElement("textarea"), save=document.createElement("button");
        list.rows=12;list.value=excludedUids.join("\n");list.setAttribute("aria-label","UID excluidos, uno por línea");
        save.textContent="Guardar";
        save.onclick=async()=>{
            save.disabled=true;
            try{if(await saveExclusions(list.value.trim().split(/\s+/).filter(Boolean)))dialog.close();}
            catch(error){status.textContent=error.message;}
            finally{save.disabled=false;}
        };
        body.replaceChildren(list,save);if(!dialog.open)dialog.showModal();
    }

    function setEmphasis(value) {
        const changed=emphasis!==value;
        emphasis = value;
        renderer?.emphasize(value);
        if(changed&&scenePlan?.occlusion!==undefined)queueView(0);
        $("toolbar").querySelector('[data-action="highlight"]').setAttribute("aria-pressed", String(value));
    }

    function toggleEmphasis() {
        if (!camera || (!selectedIds.size && !emphasis)) return;
        setEmphasis(!emphasis);
        redraw();
    }

    function focusObject(object = selectedObject) {
        if (!object || !camera) return;
        const { bounds, axis } = object, vertical = 3 - axis;
        const center = [0, axis, vertical].map(i => (bounds[i] + bounds[i + 3]) * .5);
        const next = planner.fitCamera([bounds[0], bounds[axis], bounds[3], bounds[axis + 3]], viewport.width, viewport.height);
        if (meshMode) {
            const radius = Math.max(.15, Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]) * .5);
            const fov = preferences.current.fov * Math.PI / 360;
            const smallerHalfAngle = Math.min(fov, Math.atan(Math.tan(fov) * viewport.width / viewport.height));
            const distance = radius * 1.15 / Math.sin(smallerHalfAngle);
            next.span = distance * 2 * Math.tan(fov) * viewport.width / viewport.height;
        }
        camera = { ...next, x: center[0], y: center[1], z: center[2] };
        navigationAnchor = center;
        wheelTarget = null;
        focused = selected;
        moved = true;
        queueView(0);
    }
    function selectInPlan(x, y, additive) {
        if (!drawData || state !== "ready") return;
        const units = camera.span / viewport.width;
        const px = camera.x + (x - viewport.width / 2) * units, py = camera.y + (viewport.height / 2 - y) * units;
        let hit;
        const minimum=preferences.current.minimumPixels*units;
        for (let i = drawData.ids.length - 1; i >= 0; i--) {
            const id = drawData.ids[i];
            if (hiddenIds.has(id) || (isolatedIds && !isolatedIds.has(id))) continue;
            const p = i * 4, b = drawData.coords;
            if(Math.max(b[p+2]-b[p],b[p+3]-b[p+1])<minimum)continue;
            if (px < b[p] - 2 * units || px > b[p + 2] + 2 * units || py < b[p + 1] - 2 * units || py > b[p + 3] + 2 * units) continue;
            hit = drawData.ids[i];
            break;
        }
        selectObject(hit, additive);
    }

    function rayAt(x, y) { return viewRay(camera, angles, preferences.current.fov, viewport, x, y); }
    function pointerRay(x,y){
        const rect=canvas3d.getBoundingClientRect();
        return rayAt((x-rect.left)*viewport.width/rect.width,(y-rect.top)*viewport.height/rect.height);
    }
    const rayPoint = (ray, distance) => Number.isFinite(distance) ?
        ray.origin.map((v, i) => v + distance * ray.direction[i]) : ray.planePoint;

    function closestDetailTarget(frustum) {
        if(!renderer.currentModel())return null;
        const reach = planner.nearDetailRadius;
        function visibleProbe(probe) {
            if (!probe?.point) return null;
            const offset = probe.point.map((value, i) => value - frustum.origin[i]);
            const distance = Math.hypot(...offset);
            const z = viewDot(offset, frustum.forward);
            return distance <= reach && z > 0 &&
                Math.abs(viewDot(offset, frustum.right)) <= frustum.horizontal * z &&
                Math.abs(viewDot(offset, frustum.up)) <= frustum.vertical * z ? { ...probe, distance } : null;
        }
        const aimed = visibleProbe(wheelTarget);
        if (aimed) return aimed;
        const ray = rayAt(viewport.width / 2, viewport.height / 2);
        // A search can reposition the camera before the new object's surfaces arrive.
        if (focused != null && focused === selected && selectedObject) {
            const { bounds, axis } = selectedObject;
            const axes = [0, axis, 3 - axis];
            const distance = Math.hypot(...axes.map((i, j) => Math.max(0, bounds[i] - ray.origin[j], ray.origin[j] - bounds[i + 3])));
            const center = axes.map(i => (bounds[i] + bounds[i + 3]) * .5);
            const offset = center.map((value, i) => value - ray.origin[i]);
            const depth = viewDot(offset, frustum.forward);
            if (depth > 0 && Math.abs(viewDot(offset, frustum.right)) < frustum.horizontal * depth &&
                Math.abs(viewDot(offset, frustum.up)) < frustum.vertical * depth) {
                const point = axes.map((i, j) => Math.min(bounds[i + 3], Math.max(bounds[i], ray.origin[j])));
                return { id: selected, distance, point };
            }
        }
        const previous = visibleProbe(scenePlan?.close);
        if (previous) return previous;
        const hit = renderer.trace(ray, !preferences.current.transparency, reach + 1e-5);
        return hit.id != null && hit.distance <= reach ? { ...hit, point: rayPoint(ray, hit.distance) } : null;
    }

    function orientCompass(direction) {
        if (!direction) { orientView("N"); return; }
        if (!camera || !meshMode) return;
        angles = compassViewAngles(direction);
        navigationAnchor = wheelTarget = focused = null;
        moved = true;
        queueView(0);
    }

    function orientView(direction) {
        if (!camera || !meshMode) return;
        const headings = { N: Math.PI, S: 0, O: Math.PI / 2, E: -Math.PI / 2 };
        const { origin, distance } = rayAt(viewport.width / 2, viewport.height / 2);
        const next = { yaw: headings[direction] ?? Math.PI, pitch: direction === "Superior" ? Math.PI / 2 : direction === "Inferior" ? -Math.PI / 2 : 0 };
        angles = next;
        const axis = cameraAxes(next).eye;
        camera = withViewTarget(camera, origin.map((value, i) => value - axis[i] * distance));
        navigationAnchor = wheelTarget = focused = null;
        moved = true;
        queueView(0);
    }

    function showPerspective() {
        if(!camera)return;
        stopNavigationModes();
        camera={...camera,parallel:false};
        angles={...initialAngles};
        navigationAnchor=wheelTarget=focused=null;
        if(!meshMode){enter3d(true);return;}
        moved=true;
        queueView(0);
    }

    function stopNavigationModes() {
        if (animation) cancelAnimationFrame(animation);
        animation = 0;
        if(walkJump&&camera){
            camera={...camera,z:camera.z-walkJump.height};
            redraw();
        }
        walkJump=null;
        zoomMode = walking = walkReady = false;
        if(groundSampling)setGroundSampling(false);
        releaseWalkMouse();
        setRifle(false);
        setTargeting(false);
        $("zoomRectangle").hidden = true;
        $("toolbar").querySelector('[data-action="walk"]')?.setAttribute("aria-pressed", "false");
    }

    function setTargeting(active) {
        canvas.classList.toggle("targeting", active);
        canvas3d.classList.toggle("targeting", active);
    }

    function setGroundSampling(active){
        groundSampling=active;
        $("sampleGround").setAttribute("aria-pressed",String(active));
        setTargeting(active);
    }

    function armZoom() {
        if (!camera) return;
        stopNavigationModes();
        zoomMode = true;
        setTargeting(true);
    }

    function zoomWindow(rect) {
        const width = rect.right - rect.left, height = rect.bottom - rect.top;
        if (Math.min(width, height) < 6) return;
        const x = (rect.left + rect.right) / 2, y = (rect.top + rect.bottom) / 2;
        const fraction = Math.max(width / viewport.width, height / viewport.height);
        const before = camera;
        let target;
        if (meshMode) {
            const ray = pointerRay(x,y);
            const hit = renderer.trace(ray, !preferences.current.transparency);
            const point = rayPoint(ray, hit.distance);
            const depth = Number.isFinite(hit.distance) ? -viewDot(ray.direction, ray.axes.eye) * hit.distance : ray.distance;
            target = withViewTarget({ ...camera, span: Math.max(.04, camera.span * depth / ray.distance * fraction) }, point);
            navigationAnchor = point;
            wheelTarget = hit.id == null ? null : { id: hit.id, point };
        } else {
            const units = camera.span / viewport.width;
            target = { ...camera, x: camera.x + (x - viewport.width / 2) * units,
                y: camera.y + (viewport.height / 2 - y) * units, span: camera.span * fraction };
        }
        focused = null;
        moved = true;
        const start = performance.now();
        function tick(time) {
            const t = Math.min(1, Math.max(0, (time - start) / 260)), blend = t * t * (3 - 2 * t);
            camera = { ...target };
            for (const key of ["x", "y", "z", "span"]) camera[key] = before[key] + (target[key] - before[key]) * blend;
            redraw();
            animation = t < 1 ? requestAnimationFrame(tick) : 0;
            if (t === 1) queueView(0);
        }
        animation = requestAnimationFrame(tick);
    }

    function walkToggle() {
        if (walking) { stopNavigationModes(); return; }
        if (!meshMode || state !== "ready") return;
        stopNavigationModes();
        walking = true;
        setTargeting(true);
        $("toolbar").querySelector('[data-action="walk"]').setAttribute("aria-pressed", "true");
    }

    function startWalk(x, y) {
        flushViewport();
        const ray = pointerRay(x,y);
        const hit = renderer.hit(ray, true);
        if (!Number.isFinite(hit)) return;
        const eye = rayPoint(ray, hit);
        eye[2] += walkEyeHeight;
        angles = { ...angles, pitch: Math.min(.35, Math.max(-.35, angles.pitch)) };
        const axis = cameraAxes(angles).eye, distance = distanceFor(camera);
        camera = withViewTarget({ ...camera, parallel:false }, eye.map((value, i) => value - axis[i] * distance));
        navigationAnchor = [eye[0], eye[1], eye[2] - walkEyeHeight];
        wheelTarget = focused = null;
        moved = walkReady = true;
        setTargeting(false);
        captureWalkMouse();
        queueView(0);
    }

    function captureWalkMouse(){
        walkMouse.active=true;
        // When the browser declines capture, mouse movement still works over the view.
        try { canvas3d.requestPointerLock?.()?.catch(()=>{}); } catch {}
    }

    function releaseWalkMouse(){
        walkMouse.active=false;
        clearKeyboardNavigation();
        if(document.pointerLockElement===canvas3d)document.exitPointerLock();
    }

    document.addEventListener("pointerlockchange",()=>{
        const locked=document.pointerLockElement===canvas3d;
        canvas3d.classList.toggle("walk-look-locked",locked);
        if(locked){
            if(!walkReady||!walkMouse.active)document.exitPointerLock();
        }else if(walkReady){
            walkMouse.active=false;
            clearKeyboardNavigation();
        }
    });

    canvas3d.addEventListener("mousemove",event=>{
        const dx=event.movementX||0, dy=event.movementY||0;
        if(!walkReady||!walkMouse.active||(!dx&&!dy))return;
        walkMouse.dx+=dx;
        walkMouse.dy+=dy;
        if(pointer)pointer.moved=true;
        wakeNavigation();
    });

    function clearKeyboardNavigation() {
        if(keyboard.frame)cancelAnimationFrame(keyboard.frame);
        keyboard.frame=0;
        keyboard.keys.clear();
        keyboard.panDepth=null;
        walkMouse.dx=walkMouse.dy=0;
        if(walkReady&&walkJump)wakeNavigation();
    }

    function wakeNavigation(){
        if(!keyboard.frame)keyboard.frame=requestAnimationFrame(time=>tickNavigation(time,time-16));
    }

    function movementKeys() {
        const held=(arrow,alias)=>Number(keyboard.keys.has("arrow"+arrow)||(walkReady&&keyboard.keys.has(alias)));
        return [held("right","d")-held("left","a"),held("down","s")-held("up","w")];
    }

    function walkingVelocity(horizontal,vertical) {
        const speed=walkMetersPerSecond/(Math.hypot(horizontal,vertical)||1);
        const x=Math.sin(angles.yaw), y=Math.cos(angles.yaw);
        return [(vertical*x-horizontal*y)*speed,(vertical*y+horizontal*x)*speed];
    }

    function clearTravel(origin,step) {
        const distance=Math.hypot(...step);
        if(distance<1e-6)return step;
        const direction=step.map(value=>value/distance), horizontal=Math.hypot(direction[0],direction[1]);
        const side=horizontal>.001?[-direction[1]/horizontal,direction[0]/horizontal,0]:[1,0,0];
        const gap=.18, opaqueOnly=!preferences.current.transparency;
        let allowed=distance;
        for(const offset of [0,-gap,gap]){
            const start=origin.map((value,axis)=>value+side[axis]*offset);
            const hit=renderer.hit({origin:start,direction},opaqueOnly,undefined,allowed+gap);
            if(Number.isFinite(hit))allowed=Math.max(0,hit-gap);
            if(!allowed)break;
        }
        return allowed<distance?step.map(value=>value*allowed/distance):step;
    }
    function collisionCamera(before,next,previousDirection=angles,direction=angles) {
        if(!preferences.current.avoidCollisions||!renderer?.currentModel())return next;
        const fov=preferences.current.fov, x=viewport.width/2, y=viewport.height/2;
        const from=viewRay(before,previousDirection,fov,viewport,x,y).origin;
        const to=viewRay(next,direction,fov,viewport,x,y).origin;
        const step=to.map((value,axis)=>value-from[axis]), travel=clearTravel(from,step);
        return travel===step?next:withViewTarget(next,viewTarget(next).map((value,axis)=>value+travel[axis]-step[axis]));
    }

    function startJump(){
        if(walkJump)return;
        const velocity=keyboard.control&&!keyboard.shift?[0,0]:walkingVelocity(...movementKeys());
        walkJump={elapsed:0,height:0,velocity};
        wakeNavigation();
    }

    function tickNavigation(time,last){
        keyboard.frame=0;
        if(!camera||(walking&&!walkReady)){clearKeyboardNavigation();return;}
        const turned=walkReady&&walkMouse.active&&(walkMouse.dx!==0||walkMouse.dy!==0);
        if(turned){
            const ray=rayAt(viewport.width/2,viewport.height/2);
            ({camera,angles}=moveMouseNavigation({camera,angles,mode:"look",eye:ray.origin,distance:ray.distance},
                walkMouse.dx,walkMouse.dy,viewport,preferences.current.navigation.look));
            walkMouse.dx=walkMouse.dy=0;
            focused=wheelTarget=null;
            moved=true;
        }
        const [horizontal,vertical]=movementKeys();
        const dt=Math.max(0,Math.min(.05,(time-last)/1000));
        const mode=keyboard.shift?"pan":keyboard.control?"look":"travel";
        const walkingStep=walkReady&&dt&&(walkJump||mode!=="look"&&(horizontal||vertical));
        if(dt&&(horizontal||vertical)&&(!walkReady||mode==="look")){
            const gain=preferences.current.navigation;
            if(meshMode){
                if(mode==="pan"&&keyboard.panDepth===null){
                    const point=keyboard.point;
                    const ray=point?pointerRay(...point):rayAt(viewport.width/2,viewport.height/2);
                    const hit=renderer.hit(ray,true);
                    const depth=Number.isFinite(hit)?-viewDot(ray.direction,ray.axes.eye)*hit:ray.distance;
                    keyboard.panDepth=depth>0?depth:ray.distance;
                }
                const before=camera;
                ({camera,angles}=moveKeyboardCamera(camera,angles,viewport,preferences.current.fov,horizontal,vertical,dt,mode,
                    mode==="look"?gain.look:gain.pan,keyboard.panDepth));
                wheelTarget=focused=null;
                if(mode!=="look"){
                    camera=collisionCamera(before,camera);
                    if(navigationAnchor){
                        const delta=[camera.x-before.x,camera.y-before.y,camera.z-before.z];
                        navigationAnchor=navigationAnchor.map((value,i)=>value+delta[i]);
                    }
                    prefetchForward(before,30);
                }
                moved=true;
                queueView();
            }else{
                const step=camera.span/viewport.width*180*dt*gain.pan;
                camera={...camera,x:camera.x+horizontal*step,y:camera.y-vertical*step};
                queueView();
            }
        }else if(turned&&!walkingStep)queueView();
        if(walkingStep){
            const jump=walkJump, [vx,vy]=jump?.velocity??walkingVelocity(horizontal,vertical);
            const previousHeight=jump?.height??0;
            if(jump){
                jump.elapsed+=dt;
                jump.height=Math.max(0,jump.elapsed*(jumpSpeed-gravity*jump.elapsed/2));
                if(!jump.height)walkJump=null;
            }
            moveWalking(vx*dt,vy*dt,previousHeight,jump?.height??0);
        }
        if(keyboard.keys.size||walkJump)keyboard.frame=requestAnimationFrame(now=>tickNavigation(now,time));
    }

    function setRifle(active){
        rifle.hidden=!active;
        canvas3d.classList.toggle("rifle-active",active);
        recoilAnimation?.cancel();
        flashAnimation?.cancel();
        lastShot=-Infinity;
    }

    function fireRifle(){
        const now=performance.now();
        if(now-lastShot<120)return;
        lastShot=now;
        recoilAnimation?.cancel();
        flashAnimation?.cancel();
        recoilAnimation=rifle.animate([
            {transform:"translate(0,0)"},
            {transform:"translate(13px,20px)",offset:.23},
            {transform:"translate(0,0)"}
        ],{duration:220,easing:"ease-out"});
        flashAnimation=flash.animate([{opacity:1},{opacity:0}],65);
    }

    function moveWalking(dx, dy, previousHeight, height) {
        const old = camera;
        const eye = rayAt(viewport.width / 2, viewport.height / 2).origin;
        if(preferences.current.avoidCollisions&&renderer.currentModel())[dx,dy]=clearTravel(eye,[dx,dy,0]);
        const floorOrigin = [eye[0]+dx,eye[1]+dy,eye[2]-previousHeight-1.2];
        const floor = renderer.hit({origin:floorOrigin,direction:[0,0,-1]}, true, undefined, 1.8);
        const groundEye = Number.isFinite(floor) ? floorOrigin[2]-floor+walkEyeHeight : eye[2]-previousHeight;
        const next=withViewTarget(camera,[camera.x+dx,camera.y+dy,camera.z+groundEye+height-eye[2]]);
        camera=collisionCamera(old,next);
        navigationAnchor = [eye[0]+dx,eye[1]+dy,groundEye-walkEyeHeight];
        prefetchForward(old,55);
        queueView();
    }

    function prefetchForward(before, lead) {
        const now = performance.now();
        if (!meshMode || state !== "ready" || clipPending || now - lastPrefetch < 320 || (camera.x === before.x && camera.y === before.y)) return;
        lastPrefetch = now;
        const predicted = { ...camera, x: camera.x + lead * (camera.x - before.x), y: camera.y + lead * (camera.y - before.y) };
        const frustum = sceneFrustum(predicted, angles, viewport, preferences.current.fov, frame);
        worker.postMessage({ type: "prefetch", clip:activeClip, aspects:disabledAspects,minimumPixels:preferences.current.minimumPixels,camera: { ...predicted, frustum } });
    }

    function endNavigationMode(event, gesture) {
        $("zoomRectangle").hidden = true;
        if (gesture.zoom) {
            zoomMode = false;
            setTargeting(false);
            if (event.type === "pointerup") zoomWindow({
                left: Math.min(gesture.startX, event.clientX), right: Math.max(gesture.startX, event.clientX),
                top: Math.min(gesture.startY, event.clientY), bottom: Math.max(gesture.startY, event.clientY)
            });
            return true;
        }
        if (!walking || walkReady || gesture.button !== 0 || gesture.moved || event.type !== "pointerup") return false;
        if(canvas3d.hasPointerCapture(event.pointerId))canvas3d.releasePointerCapture(event.pointerId);
        startWalk(event.clientX, event.clientY);
        return true;
    }

    function updateKeyboardModifiers(event){
        if(event.shiftKey!==keyboard.shift)keyboard.panDepth=null;
        keyboard.shift=event.shiftKey;
        keyboard.control=event.ctrlKey;
    }

    document.addEventListener("keydown",event=>{
        if(document.querySelector("dialog:modal")||event.defaultPrevented||event.target.closest?.("dialog"))return;
        updateKeyboardModifiers(event);
        if(event.key==="F12"&&event.ctrlKey&&walkReady&&!event.altKey&&!event.shiftKey&&!event.metaKey){
            event.preventDefault();
            if(!event.repeat)setRifle(rifle.hidden);
            return;
        }
        if(event.key==="Escape"){
            if(groundSampling){setGroundSampling(false);event.preventDefault();return;}
            const releaseMouse=walkReady&&walkMouse.active;
            if(releaseMouse){releaseWalkMouse();event.preventDefault();}
            if(review.mode()){review.cancel();event.preventDefault();}
            if(selectedIds.size){
                if(filterPending||attributeSelectionPending)stopSearch();
                searchSelectionPending=false;
                clearSelection();setFilterActive(false);redraw();event.preventDefault();
            }
            else if(!releaseMouse&&(walking||zoomMode)){stopNavigationModes();event.preventDefault();}
            return;
        }
        if(!camera||(walking&&!walkReady)||event.altKey||event.metaKey||
            event.target.closest?.("input,select,textarea,button,a,[contenteditable],dialog"))return;
        if(walkReady&&(event.code==="Space"||event.key===" ")){
            event.preventDefault();
            if(!event.repeat)startJump();
            return;
        }
        const key=event.key.toLowerCase();
        if(!arrowKeys.has(key)&&!(walkReady&&walkKeys.has(key)))return;
        event.preventDefault();
        keyboard.keys.add(key);
        wakeNavigation();
    });
    document.addEventListener("keyup",event=>{
        updateKeyboardModifiers(event);
        keyboard.keys.delete(event.key.toLowerCase());
        if(!keyboard.keys.size)keyboard.panDepth=null;
    });
    document.addEventListener("focusin",event=>{
        if(event.target!==canvas&&event.target!==canvas3d)clearKeyboardNavigation();
    });
    window.addEventListener("blur",clearKeyboardNavigation);

    function navigateWheel(event) {
        if (!camera) return;
        event.preventDefault();
        const mode=event.deltaMode;
        const steps = wheelDetents(event.deltaY, mode, event.wheelDeltaY);
        if (event.altKey || !steps) return;
        const gain = preferences.current.navigation;
        if (walking) {
            if (!walkReady) return;
            if (!event.ctrlKey) {
                if(walkJump)return;
                const [vx,vy]=walkingVelocity(0,Math.sign(steps)), step=Math.abs(steps)*.9*gain.zoom/walkMetersPerSecond;
                moveWalking(vx*step,vy*step,0,0);
                return;
            }
            const ray=rayAt(viewport.width/2,viewport.height/2);
            angles={...angles,yaw:normalizeYaw(angles.yaw+steps*gain.orbit*Math.PI/72)};
            const {eye}=cameraAxes(angles);
            camera=withViewTarget(camera,ray.origin.map((v,i)=>v-eye[i]*ray.distance));
            queueView();
            return;
        }
        focused = null;
        if (meshMode) {
            const ray = pointerRay(event.clientX,event.clientY);
            if (event.ctrlKey) {
                const before=camera, previousDirection=angles;
                wheelTarget = null;
                const bounds = worldBounds(selectedObject);
                const pivot = bounds ? [0,1,2].map(i=>(bounds[i]+bounds[i+3])*.5) : rayPoint(ray, renderer.hit(ray, true));
                const orbit = beginMouseNavigation(camera, angles, "wheel-orbit", ray, pivot);
                camera = orbit.camera;
                angles = { ...orbit.angles, yaw: normalizeYaw(orbit.angles.yaw + steps * gain.orbit * Math.PI / 72) };
                camera=collisionCamera(before,camera,previousDirection,angles);
                navigationAnchor = pivot;
            } else {
                const hit = renderer.trace(ray, !preferences.current.transparency);
                const nearest = hit.distance;
                const travel=mouseWheelTravel(ray,nearest,steps,gain.zoom);
                const span=camera.parallel?Math.max(.05,Math.min(1e9,camera.span*Math.exp(-steps*gain.zoom*.12))):camera.span;
                const target=viewTarget(camera).map((v,i)=>camera.parallel?ray.planePoint[i]+(v-ray.planePoint[i])*span/camera.span:v+travel*ray.direction[i]);
                if (target.some(v => !Number.isFinite(v) || Math.abs(v) >= 1e15)) return;
                navigationAnchor = rayPoint(ray, nearest);
                wheelTarget = hit.id == null ? null : { id: hit.id, point: navigationAnchor };
                const before = camera;
                camera = collisionCamera(before,withViewTarget({...camera,span},target));
                if (steps>0) prefetchForward(before, 2);
            }
        } else {
            const span = Math.max(.05, Math.min(1e9, camera.span * Math.exp(-steps * gain.zoom * .05)));
            const delta = (camera.span - span) / viewport.width;
            camera = { ...camera, span, x: camera.x + (event.clientX - viewport.width / 2) * delta,
                y: camera.y + (viewport.height / 2 - event.clientY) * delta };
        }
        moved = true;
        queueView();
    }

    function movePointer(event) {
        if(logoPointer?.id===event.pointerId){
            logoAngle=normalizeYaw(logoAngle+(event.clientX-logoPointer.x)*.008);
            logoPitch=Math.max(-1.4,Math.min(1.4,logoPitch+(event.clientY-logoPointer.y)*.008));
            logoPointer.x=event.clientX;
            logoPointer.y=event.clientY;
            return;
        }
        if(walkReady&&event.pointerType==="mouse")return;
        if(camera&&meshMode)keyboard.point=[event.clientX,event.clientY];
        if (!camera || pointer?.id !== event.pointerId) return;
        if (pointer.zoom) {
            const box = $("zoomRectangle");
            box.hidden = false;
            Object.assign(box.style, { left: Math.min(pointer.startX, event.clientX) + "px",
                top: Math.min(pointer.startY, event.clientY) + "px", width: Math.abs(event.clientX - pointer.startX) + "px",
                height: Math.abs(event.clientY - pointer.startY) + "px" });
            return;
        }
        const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
        if (!pointer.moved && Math.abs(event.clientX - pointer.startX) + Math.abs(event.clientY - pointer.startY) <= 4) return;
        if (!dx && !dy) return;
        if (meshMode) {
            wheelTarget = focused = null;
            const mode = walking ? "look" : mouseNavigationMode(pointer.button, event);
            if (pointer.gesture?.mode !== mode) {
                const useStart = !pointer.moved && (mode === "orbit" || mode === "alt-orbit");
                const ray = pointerRay(useStart?pointer.startX:pointer.x,useStart?pointer.startY:pointer.y);
                const pivot = mode === "look" ? ray.planePoint : rayPoint(ray, renderer.hit(ray, true));
                pointer.gesture = beginMouseNavigation(camera, angles, mode, ray, pivot);
                pointer.panX = pointer.panY = 0;
                if (mode !== "look") navigationAnchor = pivot;
            }
            const gain = preferences.current.navigation[mode === "alt-orbit" ? "orbit" : mode];
            let result;
            if (mode === "pan") {
                pointer.panX += dx; pointer.panY += dy;
                result = moveMouseNavigation(pointer.gesture, pointer.panX, pointer.panY, viewport, gain);
                const after = viewTarget(result.camera), before = viewTarget(pointer.gesture.camera);
                navigationAnchor = pointer.gesture.pivot.map((v, i) => v + after[i] - before[i]);
            } else {
                result = moveMouseNavigation(pointer.gesture, dx, dy, viewport, gain);
                pointer.gesture.angles = result.angles;
            }
            camera=mode==="look"?result.camera:collisionCamera(camera,result.camera,angles,result.angles);
            angles=result.angles;
        } else {
            const units = camera.span / viewport.width;
            camera = { ...camera, x: camera.x - units * dx, y: camera.y + units * dy };
        }
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        pointer.moved = moved = true;
        queueView();
    }

    for (const surface of [canvas, canvas3d]) {
        surface.tabIndex = -1;
        surface.addEventListener("wheel", navigateWheel, { passive: false });
        surface.addEventListener("pointerdown", event => {
            if(surface===canvas3d&&logoLoop&&!camera&&event.button===0&&!logoPointer){
                event.preventDefault();
                logoPointer={id:event.pointerId,x:event.clientX,y:event.clientY};
                surface.setPointerCapture(event.pointerId);
                surface.classList.add("dragging");
                return;
            }
            if (!camera || pointer || event.button < 0 || event.button > 2) return;
            event.preventDefault();
            surface.focus({ preventScroll: true });
            if(walkReady&&!walkMouse.active&&event.pointerType==="mouse"&&event.button===0){captureWalkMouse();return;}
            if(walkReady&&!rifle.hidden&&event.button===0){fireRifle();return;}
            if(document.pointerLockElement!==surface)surface.setPointerCapture(event.pointerId);
            surface.classList.add("dragging");
            const { clientX: x, clientY: y } = event;
            pointer = { id: event.pointerId, button: event.button, x, y, startX: x, startY: y,
                moved: false, zoom: zoomMode && event.button === 0 };
        });
        surface.addEventListener("pointermove", movePointer);
        const end = event => {
            if(logoPointer?.id===event.pointerId){
                logoPointer=null;
                surface.classList.remove("dragging");
                return;
            }
            if (pointer?.id !== event.pointerId) return;
            if (endNavigationMode(event, pointer)) {
                pointer = null;
                surface.classList.remove("dragging");
                return;
            }
            if (pointer.button !== 1 && !pointer.moved && event.type === "pointerup" && state === "ready" && (!meshMode||renderer.currentModel()) &&
                !event.altKey && !event.shiftKey) {
                if(meshMode){
                    if(groundSampling)paintViewport();
                    else flushViewport();
                }
                const locked=document.pointerLockElement===canvas3d;
                const hitRay=()=>locked?rayAt(viewport.width/2,viewport.height/2):pointerRay(event.clientX,event.clientY);
                if(meshMode&&groundSampling&&pointer.button===0){
                    if(Number.isFinite(renderer.hit(hitRay(),!preferences.current.transparency))){
                        const rect=canvas3d.getBoundingClientRect();
                        const color=renderer.sampleColor(Math.floor((event.clientX-rect.left)*canvas3d.width/rect.width),
                            Math.floor((event.clientY-rect.top)*canvas3d.height/rect.height));
                        if(color){preferences.save({groundColor:color});setGroundSampling(false);}
                    }
                    pointer=null;surface.classList.remove("dragging");return;
                }
                if (meshMode && pointer.button===0 && review.mode()) {
                    const ray=hitRay(), hit={snap:review.mode()==="vertex"};
                    const distance=renderer.hit(ray,!preferences.current.transparency,hit);
                    review.consume(Number.isFinite(distance)?hit.vertex??rayPoint(ray,distance):null,hit.objectId);
                    pointer=null;surface.classList.remove("dragging");return;
                }
                const additive = event.ctrlKey || pointer.button === 2;
                if (meshMode){
                    const ray=hitRay();
                    if(!preferences.current.selectByPart)selectObject(renderer.pick(ray,!preferences.current.transparency),additive);
                    else {
                        const {id,part,bounds}=renderer.trace(ray,!preferences.current.transparency,Infinity,true);
                        if(id==null || part==null){if(!additive)clearSelection();}
                        else {
                            const parts=additive?new Map(selectedParts):new Map();
                            const ids=additive?new Set(selectedIds):new Set();
                            const group=new Set(parts.get(id));
                            if(additive&&group.has(part))group.delete(part);else group.add(part);
                            if(group.size){parts.set(id,group);ids.add(id);}else{parts.delete(id);ids.delete(id);}
                            setSelection(ids,true,null,undefined,parts,ids.size===1&&group.size===1?bounds:null);
                        }
                    }
                }
                else selectInPlan(event.clientX, event.clientY, additive);
            }
            pointer = null;
            surface.classList.remove("dragging");
        };
        for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) surface.addEventListener(name, end);
        surface.addEventListener("contextmenu", event => event.preventDefault());
        surface.addEventListener("mousedown", event => { if (event.button === 1) event.preventDefault(); });
    }

    function renderRoutes() {
        $("bookmarks").replaceChildren(...preferences.current.routes.map((route, i) => {
            const row = document.createElement("tr");
            const name = row.insertCell(), path = row.insertCell(), actions = row.insertCell();
            const controls = document.createElement("div");
            controls.className = "bookmark-actions";
            actions.append(controls);
            name.textContent = route.name;
            path.textContent = route.path;
            for (const [icon, label, action] of [["folder", `Abrir ${route.name}`, () => openDirectory(route)],
                ["pencil", "Editar ruta", () => editRoute(i)], ["trash", "Eliminar ruta", () => {
                if (!confirm(`¿Eliminar la ruta guardada ${route.name}?`)) return;
                preferences.save({ routes: preferences.current.routes.filter((_, n) => n !== i) });
            }]]) {
                const button = labelIcon(document.createElement("button"), icon, label);
                button.type = "button";
                button.dataset.action = icon === "folder" ? "openRoute" : icon;
                button.addEventListener("click", action);
                controls.append(button);
            }
            return row;
        }));
    }

    function editRoute(index) {
        routeBeingEdited = index;
        const route = preferences.current.routes[index];
        $("routeName").value = route?.name || "";
        $("routePath").value = route?.path || "";
        $("editRoute").hidden = false;
        $("routeName").focus();
    }

    mountToolbar({ panel: () => preferences.save({ controlsVisible: !preferences.current.controlsVisible }), models: () => {
        $("routeHint").hidden = $("editRoute").hidden = true;
        renderRoutes();
        $("modelsDialog").showModal();
    }, close: () => load(), home, focus: () => focusObject(), perspective: showPerspective,
        zoomWindow: armZoom, north: () => orientView("N"), west: () => orientView("O"), top: () => orientView("Superior"),
        walk: walkToggle, highlight: toggleEmphasis, only: () => applyVisibility("only"),
        hide: () => applyVisibility("hide"), showAll: () => applyVisibility("all"),
        exclude:excludeSelected, exclusions:organizeExclusions,
        filterApply: () => { if (state === "ready") filterDialog.open(); },
        filterClear: () => { stopSearch(); clearSelection(); setFilterActive(false); redraw(); },
        measure:()=>meshMode&&review.measure(), cut:()=>meshMode&&review.clipUI(), paint:()=>meshMode&&review.paint(),
        labelAdd:()=>meshMode&&review.labelAdd(),labelList:()=>meshMode&&review.labelList(),labelStyle:()=>meshMode&&review.labelStyle(),
        saveView:()=>meshMode&&review.saveView(),orderViews:()=>meshMode&&review.views(),manageTours:()=>meshMode&&review.tours(),playTour:()=>meshMode&&review.play(),
        exportTour:()=>meshMode&&review.video(),stopTour:review.stop,timelineSettings:()=>state==="ready"&&review.timeline(),timelineVideo:()=>state==="ready"&&review.timelineVideo(),
        quantities:()=>state==="ready"&&review.quantities() });
    labelIcon($("closeModels"), "x", "Cerrar listado");
    $("closeModels").addEventListener("click", () => $("modelsDialog").close());
    $("modelsDialog").addEventListener("close",event=>{
        if(!event.currentTarget.open)routeOpen?.abort();
    });
    for (const tab of $("controlTabs").children) {
        tab.addEventListener("click", () => preferences.save({ controlTab: tab.id.slice(3) }));
        tab.addEventListener("keydown", event => {
            const tabs = [...$("controlTabs").children];
            const offset = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
            if (!offset) return;
            event.preventDefault();
            const next = tabs[(tabs.indexOf(tab) + offset + tabs.length) % tabs.length];
            next.click();
            next.focus();
        });
    }
    labelIcon($("findObject"), "search", "Buscar");
    let searchFieldSignature;
    function syncSearchFields(fields) {
        const signature=JSON.stringify(fields);
        if(signature===searchFieldSignature)return;
        searchFieldSignature=signature;
        const onlyUID=fields.length===1&&fields[0].toLowerCase()==="uid";
        const uidField=[...$("filterFields").options].find(option=>option.value==="UID");
        uidField.disabled=!fields.some(field=>field.toLowerCase()==="uid");
        $("searchUid").placeholder=onlyUID?"UID del elemento":"Texto o comodines * y %";
        if (state === "ready") { stopSearch(); resetSearch(); $("searchStatus").textContent = ""; }
    }

    $("searchConfig").addEventListener("click",()=>{
        const dialog=$("reviewDialog"), body=$("reviewBody"), enabled=new Set(preferences.current.searchFields);
        $("reviewTitle").textContent="Campos de búsqueda";$("reviewStatus").textContent="";body.replaceChildren();
        const list=document.createElement("div");list.className="review-list";body.append(list);
        function populate() {
            list.replaceChildren();
            for(const field of [...new Set([...nativeSearchFields,"UID",...enabled])]){
                const label=document.createElement("label"), check=document.createElement("input");
                check.type="checkbox";check.checked=enabled.has(field);
                check.onchange=()=>check.checked?enabled.add(field):enabled.delete(field);
                label.append(field,check);list.append(label);
            }
        }
        populate();
        const custom=document.createElement("input");custom.placeholder="Nombre exacto de otro atributo";body.append(custom);
        const add=document.createElement("button");add.textContent="Añadir campo";add.onclick=()=>{
            const field=custom.value.trim();
            if (!field || field.length > 100) return;
            enabled.add([...nativeSearchFields,"UID",...enabled].find(name=>name.toLowerCase()===field.toLowerCase()) ?? field);
            custom.value="";populate();
        };
        const save=document.createElement("button");save.textContent="Guardar";save.onclick=()=>{preferences.save({searchFields:[...enabled]});dialog.close();};
        body.append(add,save);dialog.showModal();
    });

    function settleReview(message) {
        const pending=reviewRequests.get(message.ticket);
        if(!pending)return;
        if(message.type==="review-progress"){pending.progress?.(`Leyendo ${message.read}/${message.total}…`);return;}
        reviewRequests.delete(message.ticket);
        if(message.type==="review-error")pending.reject(new Error(message.message));
        else pending.resolve(message.values??message);
    }
    function requestReview(type, content, progress) {
        if(!worker || state!=="ready")return Promise.reject(new Error("La maqueta debe estar abierta."));
        const ticket=++reviewSerial;
        return new Promise((resolve,reject)=>{
            reviewRequests.set(ticket,{resolve,reject,progress,type});
            worker.postMessage({type,ticket,...content});
        });
    }
    function reviewIdentity(values,resolve){return !values.length?Promise.resolve([]):requestReview("review-identity",{values,resolve});}
    function cancelReviewQuery(){
        worker?.postMessage({type:"review-cancel"});
        for(const [ticket,task] of reviewRequests)if(task.type==="review-data"){
            reviewRequests.delete(ticket);task.reject(new Error("Consulta detenida."));
        }
    }
    async function reviewCustomFile(name,signal){
        if (!source || !["attributes.xlsx","attributedata.xlsx"].includes(name)) throw new Error("Abrí una maqueta.");
        if(!source.remote){
            try{return await source.get(name);}
            catch(error){if(name==="attributedata.xlsx"&&error.name==="NotFoundError")return null;throw error;}
        }
        const {base,session}=source.remote;
        const response=await fetch(base+name,{signal,headers:{"X-PlantaMinima-Session":session},mode:"same-origin",redirect:"error"});
        if(response.status===404&&name==="attributedata.xlsx")return null;
        if (!response.ok) throw new Error("No se encontró "+name+" en esta maqueta.");
        return response.blob();
    }
    function reviewQuery(content,progress){
        if(!source)return Promise.reject(new Error("Abrí la carpeta del modelo para leer sus atributos."));
        cancelReviewQuery();return requestReview("review-data",content,progress);
    }
    function worldBounds(object) {
        if(!object?.bounds)return null;
        const order=[0,object.axis,3-object.axis];
        return [...order.map(i=>object.bounds[i]),...order.map(i=>object.bounds[i+3])];
    }
    function refreshSelectionBox(){
        const object=selectionAssemblies.get(selected)??selectedObject;
        review.setSelectionBox(preferences.current.selectionMode==="box"?(selectedPartBounds??worldBounds(object)):null);
    }
    function reviewBounds(){
        if(!frame || !projectExtent)return null;
        const local=selectedPartBounds??worldBounds(selectedObject);
        if(local)return local.map((v,i)=>v+(i<3?-1:1));
        return [frame[0],frame[1],Math.max(projectExtent[2],groundLevel-20),frame[2],frame[3],projectExtent[5]];
    }
    function applyClip(box,commit=true){
        const next=box??null;
        const changed=next!==activeClip&&(!next||!activeClip||next.some((value,i)=>value!==activeClip[i]));
        if(changed){
            activeClip=next;
            renderer?.setClip(next);
            clipPending=true;
            coverageRevision++;
            if(meshMode&&(scenePlan||displayedPlan)){
                request++;
                worker?.postMessage({type:"scene-cancel",dropReads:true});
                discardSceneMessages();
                renderer.invalidateModel();
                scenePlan=displayedPlan=null;
            }
            redraw();
        }
        if(commit&&clipPending)queueView(0);
    }
    function updateVisibility(){
        coverageRevision++;
        const visibility=transitionVisibility;
        const hidden=new Set([...(visibility?.hidden??hiddenIds),...appearanceHidden,...excludedIds]);
        if(visibility)transitionLocked=new Set([...appearanceHidden,...excludedIds]);
        else renderer?.visibility(hidden,isolatedIds);
        worker?.postMessage({type:"visibility",hidden,isolated:visibility?visibility.only:isolatedIds});
    }
    function reviewVisibilityTransition(data,mix){
        if(data!==transitionVisibility){transitionVisibility=data;updateVisibility();}
        renderer?.visibilityTransition(data,mix,transitionLocked);
    }
    function applyReviewAppearance(styles,hidden,gray=false){
        const before=renderer?.canDeferOccluded();
        renderer?.setStyles(styles,gray);
        if(before!==renderer?.canDeferOccluded())queueView(0);
        if(appearanceHidden!==hidden&&(appearanceHidden.size!==hidden.size || [...hidden].some(id=>!appearanceHidden.has(id)))) { appearanceHidden=hidden;updateVisibility();queueView(0); }
    }
    function projectReviewPoint(point, handle=false){
        const projected=projectModelPoint(point,camera,angles,viewport,preferences.current.fov);
        if(!projected||handle)return projected;
        const ray=rayAt(projected[0],projected[1]);
        const length=Math.hypot(...point.map((v,i)=>v-ray.origin[i]));
        return Number.isFinite(renderer.hit(ray,true,undefined,Math.max(.001,length-.045)))?null:projected;
    }
    function reviewCapture(){
        const partVisibility=partVisibilitySettings?{defaultVisible:partVisibilitySettings.defaultVisible,
            exceptions:[...partVisibilitySettings.exceptions].map(([id,parts])=>[id,[...parts]])}:null;
        return {camera:{...camera},angles:{...angles},appearance:{...preferences.current,routes:undefined,navigation:undefined,searchFields:undefined,controlsVisible:undefined,controlTab:undefined},
            selection:[...paintSelection],selectionParts:selectedParts?[...selectedParts].map(([id,parts])=>[id,[...parts]]):[],filter:activeFilter,hidden:[...hiddenIds],isolated:isolatedIds?[...isolatedIds]:null,partVisibility,emphasis,filterActive,groundLevel,modelReach,elevationRange:elevationRange(projectExtent,groundLevel)};
    }
    function reviewPreview(view,final=false){
        if(Object.hasOwn(view,"transitionCoverage")){
            if(!equalReviewClip(transitionCoverage,view.transitionCoverage))coverageRevision++;
            transitionCoverage=view.transitionCoverage;transitionAppearance={fov:view.appearance.fov,ambient:view.appearance.ambient};
            renderer?.setClip(view.clip??null);
        }else endPreview(false);
        camera=resizeCamera({...view.camera,parallel:view.camera.parallel??!!view.nativeParallel},viewport,true);angles={...view.angles};moved=true;
        navigationAnchor=wheelTarget=focused=null;
        queueView(final?0:125);
    }
    function endPreview(queue=true){
        if(transitionCoverage===undefined&&!transitionVisibility)return;
        transitionCoverage=transitionAppearance=undefined;
        coverageRevision++;
        renderer?.setClip(activeClip);
        if(transitionVisibility){
            transitionVisibility=transitionLocked=undefined;
            renderer?.visibilityTransition(null);
            updateVisibility();
        }
        if(queue)queueView(0);
    }
    function restoreReviewState(view){
        hiddenIds=new Set(view.hidden);isolatedIds=view.isolated?new Set(view.isolated):null;
        partVisibilitySettings=view.partVisibility;renderer?.partVisibility(partVisibilitySettings);updateVisibility();setSelection(view.selection,false,null,undefined,view.parts,view.selectionBounds);setEmphasis(!!view.emphasis);setFilterActive(!!view.filterActive);activeFilter=view.filter??null;
    }
    function reviewRestore(view){
        restoreReviewState(view);
        if(view.appearance) preferences.save(Object.fromEntries(Object.entries(view.appearance).filter(([,value])=>value!==undefined)));
        reviewPreview(view,true);
    }
    async function exportReviewVideo(views,options,signal,progress){
        const file=activeModelFile, original=source, reader=worker;
        signal.throwIfAborted();
        if(!reader||state!=="ready"||!meshMode)return recordReviewVideo({views,options,signal,progress,file,source:original,workerSource,excludedUids});
        videoReader=reader;
        viewAfterVideo=!!viewTimer||sceneLoading;
        clearTimeout(viewTimer);viewTimer=null;queueStarted=0;
        if(sceneLoading||prefetchLoading){
            request++;
            reader.postMessage({type:"scene-cancel"});
            discardSceneMessages();
            setMeshPhase("done");
        }
        const {port1,port2}=new MessageChannel();
        try{
            reader.postMessage({type:"video-session"},[port2]);
            return await recordReviewVideo({views,options,signal,progress,file,source:original,reader:port1});
        }finally{
            port1.close();
            reader.postMessage({type:"video-close"});
            videoReader=null;
            if(viewAfterVideo&&reader===worker&&original===source){scenePlan=null;queueView(0);}
            viewAfterVideo=false;
        }
    }

    function setFilterActive(value) {
        filterActive = value;
        if(!value)activeFilter=null;
        $("toolbar").querySelector('[data-action="filters"]').setAttribute("aria-pressed", String(filterActive));
    }

    function resetSearch() {
        searchTicket++;
        attributeSelectionPending=false;
        closeAttributeMenu();
        attributeAction("");
        searchSelectionPending = filterPending = false;
        matched = 0;
        searchSections.clear();
        $("searchResults").replaceChildren();
        $("cancelSearch").hidden = $("selectMatches").hidden = true;
    }

    function stopSearch() {
        worker?.postMessage({ type: "search-cancel" });
        if(attributeSelectionPending){attributeSelectionPending=false;attributeAction("Selección detenida.");}
        $("cancelSearch").hidden = true;
        if (matched) $("selectMatches").hidden = false;
        searchSelectionPending = filterPending = false;
    }

    function attributeAction(message,running=false){
        $("attributeActionStatus").textContent=message;
        $("attributeAction").hidden=!message;
        $("cancelAttributeSelection").hidden=!running;
    }

    function canSelectAttribute(attribute){
        if(!attribute.searchable || state!=="ready")return false;
        if(attribute.name.toLowerCase()==="uid")return preferences.current.searchFields.some(name=>name.toLowerCase()==="uid");
        return !!source;
    }

    function organizeAttributes(attributeName){
        if(!shownAttributes?.object)return;
        const body=$("reviewBody"), dialog=$("reviewDialog");
        $("reviewTitle").textContent="Organizar atributos";$("reviewStatus").textContent="";
        const groups=new Map(attributeLayout.groups), source=shownAttributes, groupEdits=new Map();
        const names=attributeName?[attributeName]:[...new Set(source.values.map(([name])=>name))].sort(new Intl.Collator("es").compare);
        const edits=new Map(), selectors=[], list=document.createElement("div"); list.className="quantity-columns";
        for(const name of names){
            const key=name.toLowerCase(), row=document.createElement("label"), select=document.createElement("select");
            select.append(...[...groups].map(([id,label])=>new Option(label,id)));
            const fallback=["name","description","tag"].includes(key)&&groups.has(0)?0:4;
            select.value=preferences.current.attributeCategories[key]??attributeLayout.categories.get(key)??fallback;
            select.onchange=()=>edits.set(key,+select.value);
            selectors.push(select);
            row.append(name,select);list.append(row);
        }
        const groupControls=document.createElement("div"), categories=document.createElement("select"),
            title=document.createElement("input"), add=document.createElement("button"), rename=document.createElement("button");
        groupControls.className="review-actions";
        categories.setAttribute("aria-label","Categoría a renombrar");
        categories.append(...[...groups].filter(([id])=>id!==4).map(([id,name])=>new Option(name,id)));
        title.type="text";title.placeholder="Nombre de categoría";title.maxLength=100;
        add.textContent="Crear categoría";rename.textContent="Renombrar categoría";
        function changeGroup(existing){
            const name=title.value.trim(), status=$("reviewStatus");
            const id=existing?Number(categories.value):Math.max(4,...groups.keys())+1;
            if(!name||/[\x00-\x1f]/.test(name)||[...groups].some(([other,label])=>other!==id&&label.toLowerCase()===name.toLowerCase())){
                status.textContent="Ingresá un nombre de categoría único.";return;
            }
            if(existing?!groups.has(id)||id===4:groups.size>=64||id>=1000000){status.textContent="Categoría no disponible.";return;}
            groups.set(id,name);groupEdits.set(id,name);
            for(const select of [categories,...selectors]){
                const option=[...select.options].find(option=>Number(option.value)===id);
                if(option)option.textContent=name;
                else select.add(new Option(name,id));
            }
            categories.value=id;
            if(!existing&&selectors.length===1){selectors[0].value=id;selectors[0].onchange();}
            title.value="";status.textContent="";
        }
        add.onclick=()=>changeGroup(false);rename.onclick=()=>changeGroup(true);
        groupControls.append(categories,title,add,rename);
        const save=document.createElement("button");save.textContent="Guardar";save.onclick=()=>{
            preferences.save({attributeCategories:{...preferences.current.attributeCategories,...Object.fromEntries(edits)},
                attributeGroups:{...preferences.current.attributeGroups,...Object.fromEntries(groupEdits)}});
            if(shownAttributes)showAttributes(shownAttributes.object,shownAttributes.values,shownAttributes.status);
            dialog.close();
        };
        body.replaceChildren(list,groupControls,save);if(!dialog.open)dialog.showModal();
    }
    $("organizeAttributes").onclick=()=>organizeAttributes();
    $("migrateNative").onclick=()=>{
        const dialog=$("reviewDialog"), body=$("reviewBody"), status=$("reviewStatus"), owner=worker;
        $("reviewTitle").textContent="Importar datos del visor original";
        status.textContent="";
        const label=document.createElement("label"), picker=document.createElement("input"), apply=document.createElement("button");
        label.textContent="Elegí los archivos del visor original. Para un .pmtours incluí también sus vistas .pmview.";
        picker.type="file";picker.multiple=true;picker.accept=".txt,.pmview,.pmnotes,.pmtours,.xml,.xlsx";
        apply.textContent="Importar";apply.disabled=true;
        let plan, ticket=0;
        picker.onchange=async()=>{
            const revision=++ticket;apply.disabled=true;plan=null;status.textContent="Leyendo archivos…";
            try{
                const parsed=await prepareNativeMigration([...picker.files],state==="ready",source?.routePath,!!source?.remote&&!!crypto.subtle);
                if(revision!==ticket||!body.contains(picker))return;
                plan=parsed;apply.disabled=false;
                status.textContent=[parsed.routes.length+" rutas",parsed.views.length+" vistas",parsed.tours.length+" recorridos",
                    parsed.notes.length+" etiquetas",parsed.exclusions.length+" exclusiones",...(parsed.settings?["categorías y campos de búsqueda"]:[])].join(" · ");
            }catch(error){if(revision===ticket)status.textContent=error.message;}
        };
        apply.onclick=async()=>{
            if(!plan||owner!==worker)return;
            apply.disabled=true;
            try{
                const hasReview=plan.views.length||plan.tours.length||plan.notes.length;
                if(hasReview)review.importNative(plan,false);
                const routes=new Map(preferences.current.routes.map(route=>[route.path.replace(/[/\\]+$/,"").toLowerCase(),route]));
                for(const route of plan.routes){
                    const key=route.path.replace(/[/\\]+$/,"").toLowerCase();
                    if(!routes.has(key))routes.set(key,route);
                }
                if(routes.size>1000)throw new Error("La lista combinada supera las 1.000 rutas.");
                let copied=0;
                for(const [id,file] of plan.blobs){
                    if(owner!==worker)return;
                    status.textContent="Guardando vista "+(++copied)+" de "+plan.blobs.size+"…";
                    await nativeView(id,file);
                }
                if(plan.exclusions.length)await saveExclusions(excludedUids.concat(plan.exclusions));
                if(owner!==worker)return;
                if(hasReview)review.importNative(plan,true);
                if(plan.settings||plan.routes.length)preferences.save({...plan.settings,routes:[...routes.values()]});
                if(shownAttributes)showAttributes(shownAttributes.object,shownAttributes.values,shownAttributes.status);
                status.textContent="Datos importados.";
            }catch(error){status.textContent=error.message;apply.disabled=false;}
        };
        label.append(picker);body.replaceChildren(label,apply);if(!dialog.open)dialog.showModal();
    };

    function closeAttributeMenu(restore=false){
        const row=menuRow;
        menuRow=null;
        $("attributeMenu").hidden=true;
        if(restore && row?.isConnected)row.focus({preventScroll:true});
    }

    const attributeTable=$("attributes"), attributeMenu=$("attributeMenu");
    function openAttributeMenu(event){
        const row=event.target.closest("tr"), attribute=attributeRows.get(row);
        if(!attribute)return;
        event.preventDefault();
        const position=event.type==="keydown"?row.getBoundingClientRect():null;
        const x=position?.left??event.clientX,y=position?.bottom??event.clientY;
        menuRow=row;
        const [copy,select]=attributeMenu.children;
        select.disabled=!canSelectAttribute(attribute);
        attributeMenu.hidden=false;
        attributeMenu.style.left=Math.max(4,Math.min(x,innerWidth-attributeMenu.offsetWidth-4))+"px";
        attributeMenu.style.top=Math.max(4,Math.min(y,innerHeight-attributeMenu.offsetHeight-4))+"px";
        copy.focus({preventScroll:true});
    }
    attributeTable.addEventListener("contextmenu",openAttributeMenu);
    attributeTable.addEventListener("keydown",event=>{
        if(event.key==="ContextMenu" || (event.shiftKey&&event.key==="F10"))openAttributeMenu(event);
    });
    attributeMenu.addEventListener("keydown",event=>{
        if(event.key==="Escape"){event.preventDefault();event.stopPropagation();closeAttributeMenu(true);return;}
        if(event.key==="Tab"){closeAttributeMenu();return;}
        if(!["ArrowUp","ArrowDown","Home","End"].includes(event.key))return;
        event.preventDefault();
        const items=[...attributeMenu.querySelectorAll("button:not(:disabled)")];
        const direction=event.key==="ArrowUp"?-1:1,index=items.indexOf(document.activeElement);
        items[event.key==="Home"?0:event.key==="End"?items.length-1:(index+direction+items.length)%items.length].focus();
    });
    attributeMenu.addEventListener("click",async event=>{
        const action=event.target.closest("button")?.dataset.action, attribute=attributeRows.get(menuRow);
        if(!action||!attribute)return;
        closeAttributeMenu(true);
        if(action==="copy"){
            const modelWorker=worker;
            try{
                await navigator.clipboard.writeText(attribute.value);
                if(worker===modelWorker&&!attributeSelectionPending)attributeAction("Valor copiado.");
            }catch{
                if(worker===modelWorker&&!attributeSelectionPending)attributeAction("El navegador no pudo copiar el valor.");
            }
        }else if(action==="category"){
            organizeAttributes(attribute.name);
        }else if(action==="select"&&canSelectAttribute(attribute)){
            stopSearch();
            resetSearch();
            attributeSelectionPending=true;
            attributeAction("Buscando coincidencias…",true);
            worker.postMessage({type:"search-attribute-value",ticket:searchTicket,attribute:{name:attribute.name,value:attribute.value},configuredFields:preferences.current.searchFields});
        }
    });
    $("cancelAttributeSelection").addEventListener("click",stopSearch);
    document.addEventListener("pointerdown",event=>{
        if(!attributeMenu.hidden&&!attributeMenu.contains(event.target))closeAttributeMenu();
    });
    $("panelAttributes").addEventListener("scroll",()=>closeAttributeMenu());
    window.addEventListener("resize",()=>closeAttributeMenu());

    function beginSearch(filter, apply = false, textQuery) {
        if (state !== "ready") return false;
        const { fields } = filterEngine.compile(filter);
        const onlyUid = fields.size === 1 && fields.has("uid");
        if (fields.has("uid") && !preferences.current.searchFields.some(field => field.toLowerCase() === "uid")) {
            const message="Habilitá UID en Campos de búsqueda para buscar por ese atributo.";
            if (apply) throw new Error(message);
            $("searchStatus").textContent = message;
            return false;
        }
        if (!source && !onlyUid) {
            $("searchStatus").textContent = "Abrí la carpeta de la maqueta para consultar los atributos de origen.";
            return false;
        }
        stopSearch();
        resetSearch();
        filterPending = apply;
        if(apply)activeFilter=structuredClone(filter);
        if (apply && preferences.current.controlsVisible) preferences.save({ controlTab: "Search" });
        $("searchStatus").textContent = "Buscando…";
        $("cancelSearch").hidden = false;
        worker.postMessage({ type: onlyUid ? "search-uids" : "search-attributes", ticket: searchTicket, filter, textQuery });
        return true;
    }

    function renderSearchGroups(batch) {
        const groups=new Map();
        for(const object of batch)for(const [field,value] of object.matching){
            const key=field.toLowerCase();
            let group=groups.get(key);
            if(!group){group={field,rows:[]};groups.set(key,group);}
            group.rows.push({object,value});
        }
        const container=$("searchResults"), next=[];
        const orderByField=new Set([...preferences.current.searchFields.map(name=>name.toLowerCase()),...groups.keys()]);
        for(const field of orderByField)if(groups.has(field))next.push(field);
        for(const key of next){
            const {field,rows}=groups.get(key);
            let view=searchSections.get(key);
            if(!view){
                const details=document.createElement("details"),title=document.createElement("summary"),list=document.createElement("div");
                details.open=true;
                title.textContent=field;
                details.append(title,list);
                view={details,list,buttons:new Map()};
                searchSections.set(key,view);
            }
            const buttons=new Map();
            for(const {object,value} of rows){
                const button=view.buttons.get(object.id)??document.createElement("button");
                button.type="button";
                button.dataset.uid=object.uid;
                button.title="Enfocar elemento";
                markSearchResult(button,object.id);
                const text=value.trim()?value:"(Vacío)";
                if(button.textContent!==text)button.textContent=text;
                searchItems.set(button,object);
                buttons.set(object.id,button);
            }
            const order=[...buttons.values()];
            if(order.length!==view.list.children.length||order.some((button,i)=>view.list.children[i]!==button))view.list.replaceChildren(...order);
            view.buttons=buttons;
        }
        const order=next.map(key=>searchSections.get(key).details);
        if(order.length!==container.children.length||order.some((section,i)=>container.children[i]!==section))container.replaceChildren(...order);
        for(const [key,view] of searchSections)if(!groups.has(key))view.buttons.clear();
    }

    function markSearchResult(button,id){
        const pressed=String(paintSelection.has(id));
        if(button.getAttribute("aria-pressed")!==pressed)button.setAttribute("aria-pressed",pressed);
    }

    function syncSearchSelection(){
        for(const {buttons} of searchSections.values())for(const [id,button] of buttons)markSearchResult(button,id);
    }

    $("searchResults").addEventListener("click",event=>{
        const object=searchItems.get(event.target.closest("button"));
        if(!object)return;
        if(filterActive||filterPending)setFilterActive(false);
        searchSelectionPending=filterPending=false;
        selectObject(object.id,event.ctrlKey,object,false);
        if(!event.ctrlKey)focusObject(object);
    });

    function selectSearchMatches(){
        searchSelectionPending=true;
        worker.postMessage({type:"select-search",ticket:searchTicket});
    }

    function showSearchResults(message) {
        matched=message.matches;
        if(message.batch)renderSearchGroups(message.batch);
        $("searchStatus").textContent = `${matched} coincidencias${message.done ? "" : ` · ${message.complete}/${message.total} grupos`}${message.errors ? ` · ${message.errors} grupos con error` : ""}${matched > 250 ? " · se muestran los 250 objetos de mayor volumen" : ""}`;
        if (!message.done) return;
        $("cancelSearch").hidden = true;
        $("selectMatches").hidden = !matched;
        if (filterPending) selectSearchMatches();
    }

    $("cancelSearch").addEventListener("click", () => {
        stopSearch();
        $("searchStatus").textContent = `Búsqueda detenida · ${matched} coincidencias parciales`;
    });
    $("selectMatches").addEventListener("click", selectSearchMatches);
    $("searchForm").addEventListener("submit", event => {
        event.preventDefault();
        if (state !== "ready") return;
        const value = $("searchUid").value.trim();
        if (!value) { $("searchStatus").textContent = "Ingresá un valor para buscar."; return; }
        const fields = preferences.current.searchFields;
        if (!fields.length) { $("searchStatus").textContent = "Elegí los campos de búsqueda."; return; }
        const exactUid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
        if (exactUid && fields.some(name=>name.toLowerCase()==="uid")) {
            beginSearch({field:"UID",op:"Igual",value});
            return;
        }
        const conditions = fields.map(field=>({field,op:field.toLowerCase()==="uid" && exactUid ? "Igual" : "Contiene",value}));
        beginSearch(conditions.length===1?conditions[0]:{join:"OR",children:conditions},false,value);
    });
    $("addModel").addEventListener("click", () => editRoute(-1));
    $("cancelRoute").addEventListener("click", () => { $("editRoute").hidden = true; });
    $("editRoute").addEventListener("submit", event => {
        event.preventDefault();
        const route = { name: $("routeName").value.trim(), path: $("routePath").value.trim() };
        if (!route.name || !route.path) return;
        const routes = [...preferences.current.routes];
        if (routeBeingEdited < 0) routes.push(route);
        else routes[routeBeingEdited] = route;
        try { preferences.save({ routes }); $("editRoute").hidden = true; }
        catch (error) { showRouteHint(error.message); }
    });
    $("folder").addEventListener("change", event => {
        if (event.target.files.length) openDirectoryFiles(event.target.files);
        event.target.value = "";
    });
    $("openModelFolder").hidden=!!directSession;
    $("openModelFolder").addEventListener("click", async () => {
        const signal=startRouteOpen();
        showRouteHint("");
        if (typeof window.showDirectoryPicker !== "function") {
            $("folder").click();
            return;
        }
        try {
            const root=await window.showDirectoryPicker({id:"planta-minima-modelo",mode:"read"});
            await openHandle(root,signal,performance.now());
        } catch (error) {
            if(signal.aborted||error.name==="AbortError")return;
            showRouteHint(error.name==="NotFoundError"?"La carpeta elegida no contiene el índice de una maqueta.":
                "No se pudo abrir la carpeta. "+error.message);
        }
    });
    $("file").addEventListener("change", event => {
        const [file] = event.target.files;
        if (file) { $("modelsDialog").close(); load(file); }
        event.target.value = "";
    });
    $("cancel").addEventListener("click", () => load());
    for (const name of ["background", "fov", "ground", "groundColor", "transparency", "compass", "selectionMode", "measureUnit", "measurePrecision","textureMode","minimumPixels","openView","contours","selectByPart","lighting","ambient","avoidCollisions"]) {
        $(name).addEventListener("change", event => {
            const input = event.target;
            preferences.save({ [name]: input.type === "checkbox" ? input.checked : (name === "fov" || name === "measurePrecision" || name==="minimumPixels" || name==="ambient") ? Number(input.value) : input.value });
        });
    }
    $("wheelGain").addEventListener("change", event => preferences.save({navigation:{...preferences.current.navigation,zoom:Number(event.target.value)}}));
    $("fov").addEventListener("change", () => { if (meshMode) queueView(0); });
    $("linkConfig").addEventListener("click", () => typeof window.showOpenFilePicker === "function" ? preferences.link() : $("configFile").click());
    $("configFile").addEventListener("change", event => {
        if (event.target.files.length) preferences.importFile(event.target.files[0]);
        event.target.value = "";
    });
    $("saveConfig").addEventListener("click", preferences.download);
    let availableVersion;
    async function updateApp(install){
        const check=$("checkUpdate"), prepare=$("prepareUpdate"), status=$("updateStatus");
        if(!directSession){status.textContent="Abrí el visor con el lanzador para buscar actualizaciones.";return;}
        if(install&&!availableVersion)return;
        check.disabled=prepare.disabled=true;
        status.textContent=install?"Descargando y verificando la actualización…":"Consultando GitHub…";
        try{
            const response=await fetch("/api/update",{method:install?"POST":"GET",headers:{"X-PlantaMinima-Session":directSession},
                body:install?availableVersion:undefined,mode:"same-origin",redirect:"error",signal:AbortSignal.timeout(90000)});
            const result=await response.json();
            if(!response.ok)throw new Error(result.error??"No se pudo consultar la actualización.");
            availableVersion=result.version;
            prepare.hidden=!availableVersion;
            status.textContent=install?`Versión ${result.prepared} verificada. Cerrá todas las pestañas del visor para instalarla y volvé a abrirlo.`:
                availableVersion?`Está disponible Planta Mínima Web ${availableVersion}.`:"GitHub todavía no ofrece un paquete más nuevo.";
        }catch(error){status.textContent=error.message;}
        finally{check.disabled=prepare.disabled=false;}
    }
    $("checkUpdate").onclick=()=>updateApp(false);
    $("prepareUpdate").onclick=()=>updateApp(true);
    let cacheMaintenanceTimer=0;
    function showCacheMaintenance(result,target){
        const mb=bytes=>new Intl.NumberFormat("es-AR",{maximumFractionDigits:1}).format(bytes/1048576)+" MiB";
        if(result.completed)worker?.postMessage({type:"clear-derived"});
        $("modelMaintenanceStatus").textContent=result.scheduled?"Borrado de caché programado para cuando terminen las lecturas.":
            result.completed?"Borrado de caché completado. "+mb(result.removed)+" liberados.":
                mb(result.bytes)+" · "+result.files+" archivos de caché.";
        clearTimeout(cacheMaintenanceTimer);
        if(result.scheduled)cacheMaintenanceTimer=setTimeout(()=>{
            if(target===source?.remote)modelCache("GET");
        },2500);
    }
    async function modelCache(method){
        const target=source?.remote;
        if(!target)return;
        const status=$("modelMaintenanceStatus");
        try{
            const response=await fetch(target.base+"cache",{method,mode:"same-origin",redirect:"error",headers:{"X-PlantaMinima-Session":target.session}});
            const result=await response.json();
            if(!response.ok)throw new Error(result.error);
            if(target!==source?.remote)return;
            showCacheMaintenance(result,target);
        }catch(error){if(target===source?.remote)status.textContent=error.message;}
    }
    $("cacheStatus").onclick=()=>modelCache("GET");
    $("clearModelCache").onclick=()=>modelCache("DELETE");
    $("publishModelIndex").onclick=async event=>{
        const button=event.currentTarget, status=$("publishModelStatus");
        button.disabled=true;
        status.textContent="Preparando índice de la maqueta…";
        try {
            const {bytes}=await requestReview("review-publish-index",{});
            const amount=new Intl.NumberFormat("es-AR",{maximumFractionDigits:1}).format(bytes/1048576);
            status.textContent="Índice publicado · "+amount+" MiB.";
        } catch(error){status.textContent=error.message;}
        finally{button.disabled=false;}
    };
    labelIcon($("sampleGround"),"pipette","Tomar color de una superficie");
    $("sampleGround").onclick=()=>{
        if(!meshMode||!preferences.current.ground)return;
        const activate=!groundSampling;
        if(activate){review.cancel();stopNavigationModes();}
        setGroundSampling(activate);
    };
    $("about").onclick=()=>{
        $("aboutLicense").setAttribute("aria-expanded","false");
        $("aboutLicenseText").hidden=true;
        $("aboutDialog").showModal();
    };
    $("aboutLicense").onclick=()=>{
        const expanded=$("aboutLicenseText").hidden;
        $("aboutLicenseText").hidden=!expanded;
        $("aboutLicense").setAttribute("aria-expanded",String(expanded));
    };
    $("saveDiagnostics").onclick=()=>{
        const {scene,index,firstDrawing,firstFrame,sceneFrame,viewport,coverage,attributeSelectionMs,indexedAttributeGroups}=window.plantaMinimaStatus;
        const report={version:$("startupTitle").textContent.trim(),source:source?.remote?.network?"red":"local",
            firstDrawing,firstFrame,sceneFrame,index,scene,viewport,coverage,attributeSelectionMs,indexedAttributeGroups,
            navigation:{interval:navIntervals.summary(),drawCpu:drawTimes.summary(),...renderer?.timings()}};
        const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
        const link=document.createElement("a");link.href=url;link.download="PlantaMinima-diagnostico.json";link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    new ResizeObserver(() => {
        const rect = $("mapSpace").getBoundingClientRect();
        viewport.width = Math.max(1, rect.width);
        viewport.height = Math.max(1, rect.height);
        viewport.ratio = Math.min(2, devicePixelRatio || 1);
        canvas.width = Math.round(viewport.width * viewport.ratio);
        canvas.height = Math.round(viewport.height * viewport.ratio);
        if (camera) camera = resizeCamera(camera, viewport, meshMode);
        queueView();
    }).observe($("mapSpace"));
    updateAppearance(preferences.current);
    preferences.restore();
    showStartupLogo();
})();
