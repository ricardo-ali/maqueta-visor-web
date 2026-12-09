const tourColumns = ["Recorrido","Orden","Vista","X","Y","Z","Giro","Inclinación","Amplitud","Ancho","Alto","Pausa (s)","Transición (s)","ID"];
const tourUid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const maxTourViews = 128;

function exportReviewTour(name, views) {
    const poses = [tourColumns], states = [["ID","Bloque","Estado Web 1"]], utf8 = new TextEncoder();
    let size = 0;
    views.forEach(({name:viewName,camera,angles,hold,transition,...state}, index)=>{
        const id = `v${index+1}`;
        poses.push([name,index+1,viewName,camera.x,camera.y,camera.z,angles.yaw,angles.pitch,camera.span,
            camera.width,camera.height,hold,transition,id]);
        const payload = utf8.encode(JSON.stringify({...state,parallel:!!camera.parallel}));
        size += payload.length;
        if (size > 12*1024*1024) throw new Error("El estado del recorrido supera los 12 MiB.");
        for (let at=0; at<payload.length; at+=9000) {
            states.push([id,at/9000+1,btoa(String.fromCharCode(...payload.subarray(at,at+9000)))]);
        }
    });
    const filename = name.replace(/[^\p{L}\p{N}_.-]+/gu,"-") || "Recorrido";
    downloadWorkbook([["Recorrido",poses],["Estado Web",states]],`PlantaMinima-${filename}.xml`);
}

function readTourState(parts) {
    const decoder = new TextDecoder("utf-8",{fatal:true});
    let text = "";
    for (let n=1; n<=parts.size; n++) {
        if (!parts.has(n)) throw new Error("Faltan bloques de una vista.");
        text += decoder.decode(Uint8Array.from(atob(parts.get(n)),c=>c.charCodeAt(0)),{stream:true});
    }
    const state = JSON.parse(text+decoder.decode());
    const validPoint = value => Array.isArray(value) && value.length===3 && value.every(v=>Number.isFinite(v)&&Math.abs(v)<1e15);
    const ids = values => Array.isArray(values) ? values.filter(id=>typeof id==="string"&&tourUid.test(id)) : [];
    function readMaterial(value,layered=true){
        if(!Array.isArray(value)||value.length<4||value.slice(0,3).some(n=>!Number.isFinite(n)||n<0||n>1)||
            !Number.isInteger(value[3])||value[3]<0||value[3]>8)return null;
        const material=value.slice(0,4);
        if(Number.isFinite(value[4])&&value[4]>=0&&value[4]<=1)material[4]=value[4];
        if(Number.isFinite(value[8])&&value[8]>=.01&&value[8]<=10000)material[8]=value[8];
        if(value[10]===true)material[10]=true;
        if(layered&&Array.isArray(value[9])){
            const rows=value[9].slice(0,128).flatMap(row=>{
                if(!Array.isArray(row))return [];
                const [aspect,style]=row, valid=readMaterial(style,false);
                return valid&&(typeof aspect==="string"&&aspect.length<=256||Number.isInteger(aspect)&&aspect>=0)?[[aspect,valid]]:[];
            });
            if(rows.length)material[9]=rows;
        }
        return material;
    }
    const colors = values => Array.isArray(values) ? values.flatMap(entry=>{
        if(!Array.isArray(entry)||typeof entry[0]!=="string"||!tourUid.test(entry[0]))return [];
        const color=readMaterial(entry[1]);
        return color?[[entry[0],color]]:[];
    }) : [];
    const appearance = {};
    const settings = state.appearance ?? {};
    if (Object.hasOwn(viewerBackgrounds,settings.background)) appearance.background = settings.background;
    if ([30,45,60,75].includes(settings.fov)) appearance.fov = settings.fov;
    if (typeof settings.groundColor==="string" && /^#[a-f\d]{6}$/i.test(settings.groundColor)) appearance.groundColor=settings.groundColor;
    for(const field of ["ground","transparency","contours","selectByPart"]) if(typeof settings[field]==="boolean") appearance[field]=settings[field];
    if(settings.lighting==="flat"){
        appearance.lighting="camera";
        appearance.ambient=100;
    }else{
        if(lightModes.includes(settings.lighting))appearance.lighting=settings.lighting;
        if(ambientLevels.includes(settings.ambient))appearance.ambient=settings.ambient;
    }
    if (["cube","needle","ring","arrow"].includes(settings.compass)) appearance.compass=settings.compass;
    if (["box","red","yellow","fuchsia"].includes(settings.selectionMode)) appearance.selectionMode=settings.selectionMode;
    if (Object.hasOwn(measureUnits,settings.measureUnit)) appearance.measureUnit=settings.measureUnit;
    if ([2,3,6].includes(settings.measurePrecision)) appearance.measurePrecision=settings.measurePrecision;
    if(["normal","gray","blueprint","height"].includes(settings.textureMode))appearance.textureMode=settings.textureMode;
    if(["all","physical","named"].includes(settings.aspectMode))appearance.aspectMode=settings.aspectMode;
    if(Number.isFinite(settings.minimumPixels))appearance.minimumPixels=Math.max(0,Math.min(64,settings.minimumPixels));
    if(settings.aspects&&typeof settings.aspects==="object")appearance.aspects=Object.fromEntries(Object.entries(settings.aspects).filter(([,state])=>typeof state==="boolean"));
    const format=state.labelFormat ?? {}, hex = value=>typeof value==="string"&&/^#[a-f\d]{6}$/i.test(value);
    const validBounds = clip => Array.isArray(clip)&&clip.length===6&&validPoint(clip.slice(0,3))&&validPoint(clip.slice(3))&&
        clip.slice(0,3).every((v,i)=>v<=clip[i+3])?clip:null;
    const readParts=entries=>Array.isArray(entries)?entries.filter(entry=>Array.isArray(entry)&&tourUid.test(entry[0])&&Array.isArray(entry[1]))
        .map(([uid,parts])=>[uid,parts.filter(part=>Number.isInteger(part)&&part>=0)]):[];
    return {
        appearance,parallel:state.parallel===true||state.nativeParallel===true,clip:validBounds(state.clip),selectionBounds:validBounds(state.selectionBounds),
        groundLevel: Number.isFinite(state.groundLevel)?state.groundLevel:0,
        modelReach: Number.isFinite(state.modelReach)?Math.max(0,state.modelReach):0,
        filterActive:!!state.filterActive,filter:state.filter??null,emphasis:!!state.emphasis,neutralCustom:!!state.neutralCustom,
        elevationRange:Number.isFinite(state.elevationRange)&&state.elevationRange>0?state.elevationRange:5,
        selectionParts:readParts(state.selectionParts),partVisibility:state.partVisibility?{defaultVisible:!!state.partVisibility.defaultVisible,exceptions:readParts(state.partVisibility.exceptions)}:null,
        selection: ids(state.selection), hidden: ids(state.hidden), isolated: Array.isArray(state.isolated)?ids(state.isolated):null,
        paints: colors(state.paints), styling: colors(state.styling),
        labels: Array.isArray(state.labels)?state.labels.filter(label=>validPoint(label?.point)&&typeof label.text==="string")
            .map(({text,point,uid,visible,leader,part})=>({text,point,uid:typeof uid==="string"&&tourUid.test(uid)?uid:null,visible:!!visible,
                ...(typeof leader==="boolean"?{leader}:{}),...(Number.isInteger(part)?{part}:{})})):[],
        labelFormat:{size:Number.isFinite(format.size)?Math.min(48,Math.max(8,format.size)):13,
            color:hex(format.color)?format.color:"#273444", background:hex(format.background)?format.background:"#fff8de",
            leader:format.leader!==false,length:Number.isFinite(format.length)?Math.min(30,Math.max(0,format.length)):.6},
        measures: Array.isArray(state.measures)?state.measures.filter(item=>validPoint(item?.a)&&validPoint(item.b))
            .map(({a,b})=>({a,b})):[]
    };
}

async function importReviewTour(file) {
    const [poses, states, native,timing] = await workbookRows(file,["Recorrido","Estado Web","Estado","Tiempos"]);
    if(nativeTourColumns.every((label,i)=>poses[0]?.[i]===label))return readNativeTour(poses,native,timing);
    if (!poses?.[0] || !states?.[0] || tourColumns.some((name,i)=>poses[0][i]!==name) ||
        states[0][0]!=="ID" || states[0][1]!=="Bloque" || states[0][2]!=="Estado Web 1") {
        throw new Error("Elegí un recorrido exportado desde Planta Mínima Web.");
    }
    if (poses.length<2 || poses.length>maxTourViews+1) throw new Error("El recorrido debe tener entre 1 y 128 vistas.");
    const blocks = new Map(), ids = new Set(), order = new Set();
    for (const [id,raw,part] of states.slice(1)) {
        const index = Number(raw);
        if (!id || !Number.isInteger(index) || index<1 || !part || part.length>12000) throw new Error("Bloque de estado inválido.");
        if (!blocks.has(id)) blocks.set(id,new Map());
        const group = blocks.get(id);
        if (group.has(index)) throw new Error("Bloque de estado duplicado.");
        group.set(index,part);
    }
    const name = String(poses[1][0]??"").trim(), names = new Set();
    if (!name || name.length>100) throw new Error("Nombre de recorrido inválido.");
    const views = poses.slice(1).map(([tour,index,title,x,y,z,yaw,pitch,span,width,height,hold,transition,id])=>{
        const n=Number(index), label=String(title??"").trim(), key=label.toLowerCase();
        const values=[x,y,z,yaw,pitch,span,width,height,hold,transition];
        if (String(tour).trim()!==name || !Number.isInteger(n) || n<1 || n>=poses.length || order.has(n) ||
            !label || label.length>100 || names.has(key) || !blocks.has(id) || ids.has(id) ||
            values.some(v=>v==null || !String(v).trim() || !Number.isFinite(Number(v)) || Math.abs(Number(v))>=1e15) ||
            Math.abs(pitch)>Math.PI/2 || span<=0 || width<=0 || height<=0 || hold<0 || hold>120 || transition<0 || transition>120) {
            throw new Error("La hoja del recorrido tiene una vista inválida.");
        }
        order.add(n); names.add(key); ids.add(id);
        const {parallel,...state}=readTourState(blocks.get(id));
        return {n,view:{...state,name:label,camera:{x:+x,y:+y,z:+z,span:+span,width:+width,height:+height,parallel},
            angles:{yaw:normalizeYaw(+yaw),pitch:+pitch},hold:+hold,transition:+transition}};
    }).sort((a,b)=>a.n-b.n).map(item=>item.view);
    return {name,views};
}
