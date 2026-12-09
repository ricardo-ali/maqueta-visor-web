// Shared review file contracts from Planta Mínima's review_data.hpp and review_tour_excel.hpp.
const nativeTourColumns=["Recorrido","Orden","Vista","Centro X","Centro Y","Centro Z","Giro","Inclinación","Distancia","Enfoque","Semialtura","Proyección","ID"];
const nativeAxes=([x,y,z])=>[x,z,y];
const nativeDefaultAspects=name=>name!=="Maintenance"&&name!=="Operation";
function nativeTourReader(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), utf8=new TextDecoder("utf-8",{fatal:true});
    let at=0;
    const take=n=>{if(n<0||at+n>view.byteLength)throw new Error("El estado de la vista está truncado.");const start=at;at+=n;return start;};
    const u=()=>view.getUint32(take(4),true), i=()=>view.getInt32(take(4),true), f=()=>{
        const value=view.getFloat64(take(8),true);if(!Number.isFinite(value))throw new Error("Coordenada no válida.");return value;
    };
    const blob=(max=1024*1024)=>{const n=u();if(n>max)throw new Error("Campo de vista demasiado grande.");const start=take(n);return bytes.subarray(start,start+n);};
    const count=(max,stride)=>{const n=u();if(n>max||n*stride>view.byteLength-at)throw new Error("Cantidad de datos de vista inválida.");return n;};
    const point=()=>[f(),f(),f()];
    return {u,i,f,blob,count,point,take:n=>bytes.subarray(take(n),at),text:max=>utf8.decode(blob(max)),byte:()=>bytes[take(1)],uid:()=>nativeUid(bytes.subarray(take(16),at)),done:()=>at===view.byteLength};
}
function nativePatternRows(bytes){
    const reader=nativeTourReader(bytes), magic=String.fromCharCode(...reader.take(8));
    if(magic!=="MVPAT1\0\0")throw new Error("Formato de patrones original no válido.");
    const layers=Array.from({length:reader.count(16,12)},()=>{
        const name=styleHeading(reader.text(4096).replaceAll("\\","/").split("/").at(-1)).replace(/\.(png|bmp)$/i,"");
        return [stylePatterns.get(name)?.[1]??0,reader.f()];
    });
    const patterns=new Map();
    for(let n=reader.count(100000,24);n-->0;){
        const uid=reader.uid(), aspect=reader.i(), layer=layers[reader.u()-1];
        if(layer?.[0]&&layer[1]>=.01&&layer[1]<=10000)patterns.set(uid+"/"+aspect,layer);
    }
    if(!reader.done())throw new Error("Datos adicionales en los patrones.");
    return patterns;
}
function groupNativeColors(rows){
    const grouped=new Map();
    for(const [uid,rgb,aspect] of rows){
        if(!grouped.has(uid))grouped.set(uid,[]);
        grouped.get(uid).push([aspect>=0?aspect:"",rgb]);
    }
    return [...grouped].map(([uid,rows])=>[uid,aspectStyleRows(rows.sort((a,b)=>Number(a[0]==="")-Number(b[0]==="")))]);
}
function nativeUid(bytes){
    const hex=[3,2,1,0,5,4,7,6,8,9,10,11,12,13,14,15].map(i=>bytes[i].toString(16).padStart(2,"0")).join("");
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}
function nativeUidBytes(uid){
    if(!tourUid.test(uid))throw new Error("UID de revisión inválido.");
    const bytes=uid.replaceAll("-","").match(/../g).map(value=>parseInt(value,16));
    return Uint8Array.from([3,2,1,0,5,4,7,6,8,9,10,11,12,13,14,15],i=>bytes[i]);
}
function nativeTourWriter(){
    const chunks=[], utf8=new TextEncoder();
    function number(value,size,write){const bytes=new Uint8Array(size);new DataView(bytes.buffer)[write](0,value,true);chunks.push(bytes);}
    const u=value=>number(value,4,"setUint32"), i=value=>number(value,4,"setInt32"), f=value=>number(value,8,"setFloat64");
    const blob=bytes=>{u(bytes.length);chunks.push(bytes);}, text=value=>blob(utf8.encode(value));
    return {u,i,f,text,blob,point:value=>nativeAxes(value).forEach(f),raw:bytes=>chunks.push(bytes),finish(){
        const out=new Uint8Array(chunks.reduce((sum,part)=>sum+part.length,0));
        let offset=0;for(const part of chunks){out.set(part,offset);offset+=part.length;}return out;
    }};
}
function decodeNativeFilter(bytes,comparisons){
    const inFile=nativeTourReader(bytes), kind=inFile.text(16);
    const rule=()=>{const field=inFile.text(4096),value=inFile.text(16384),op=comparisons[inFile.u()];
        if(!field||!op)throw new Error("Condición nativa no válida.");return {field,value,op,literal:true};};
    let nodes=0;
    const read=depth=>{
        if(depth>16||++nodes>401)throw new Error("El filtro supera los límites del visor original.");
        const group=inFile.u(), any=inFile.u();if(group>1||any>1||!group&&any)throw new Error("Nodo de filtro no válido.");
        return group?{join:any?"OR":"AND",children:Array.from({length:inFile.count(400,12)},()=>read(depth+1))}:rule();
    };
    const root=kind==="PMFILTER1"?{join:inFile.u()?"OR":"AND",children:Array.from({length:inFile.count(200,12)},rule)}
        :kind==="PMFILTER2"?read(1):null;
    if(!root?.children||!inFile.done())throw new Error("El archivo de filtro no es compatible.");
    return root;
}
function encodeNativeFilter(root){
    const out=nativeTourWriter(), comparisons=createFilterEngine().comparisons;
    let count=0;
    const emit=node=>{
        const group=Array.isArray(node.children);
        out.u(Number(group));out.u(Number(group&&node.join==="OR"));
        if(group){out.u(node.children.length);for(const kid of node.children)emit(kid);}
        else{
            if(++count>200||!node.literal&&/[\*%]/.test(node.value))throw new Error("El filtro utiliza condiciones que el original no puede interpretar de la misma manera.");
            out.text(node.field);out.text(node.value);out.u(comparisons.indexOf(node.op));
        }
    };
    out.text("PMFILTER2");emit(root);return out.finish();
}
function nativeAppearanceDecode(text){
    const rows=text.trim().split(/\r?\n/).map(line=>line.trim().split(/\s+/));
    const [back,light,ambient,highlight,modelColors,,fov,minimum]=rows[3]?.map(Number)??[];
    const [mode,contours]=rows[12]?.map(Number)??[], [unit,precision]=rows[2]?.slice(3).map(Number)??[];
    const unshaded=light===2||light===3;
    return {background:["original","dark","light","sky","clouds"][back],selectionMode:["red","yellow","yellow","box"][highlight],
        fov:[30,45,60,75][fov]??60,lighting:unshaded?"camera":["fixed","camera"][light],ambient:unshaded?100:ambientLevels[ambient],minimumPixels:minimum,transparency:rows[8]?.[0]!=="0",
        textureMode:["normal","height","blueprint","gray"][mode]??(modelColors===0?"gray":"normal"),contours:!!contours,
        measureUnit:["m","mm","in","ft"][unit],measurePrecision:[2,3,6][precision],
        compass:["cube","needle","ring","arrow"][Number(rows[17]?.[0])],selectByPart:rows[9]?.[1]==="1"};
}
function nativeAppearanceEncode(settings={}){
    const pick=(values,key,fallback)=>Math.max(0,values.indexOf(settings[key]??fallback));
    const light=settings.lighting==="fixed"||settings.lighting==="natural"?0:1;
    const ambient=settings.lighting==="flat"?ambientLevels.indexOf(100):pick(ambientLevels,"ambient",60);
    return [
        "MVOPTIONS24","0 2 1 0 30",
        `3 3 3 ${pick(["m","mm","in","ft"],"measureUnit","m")} ${pick([2,3,6],"measurePrecision",3)} 0`,
        `${pick(["original","dark","light","sky","clouds"],"background","original")} ${light} ${ambient} ${settings.selectionMode==="box"?3:settings.selectionMode==="yellow"?2:0} 1 0 ${pick([30,45,60,75],"fov",60)} ${Math.round(settings.minimumPixels??0)}`,
        "2","9","3","1",`${Number(settings.transparency!==false)} 2`,`0 ${Number(!!settings.selectByPart)} 1 0`,"0","80",
        `${pick(["normal","height","blueprint","gray"],"textureMode","normal")} ${Number(!!settings.contours)} 5000000 3495253 314572800`,
        "0","0","0","60",String(pick(["cube","needle","ring","arrow"],"compass","cube")),"1",""
    ].join("\n");
}
function nativeReadAspect(text){
    const [,kind,...names]=text.trim().split(/\r?\n/), mode=Number(kind?.split(" ")[0]);
    if(mode===-1)return {aspectMode:"all",aspects:{}};
    if(mode!==-3)return {aspectMode:"physical",aspects:{}};
    const namesOnly=names.map(name=>name.replace(/^"|"$/g,"").replace(/\\(.)/g,"$1"));
    return {aspectMode:"named",aspects:Object.fromEntries(namesOnly.map(name=>[name,true]))};
}
function nativeAspectEncode(settings,aspectNames){
    const selected=aspectNames.filter(name=>settings.aspects?.[name]??(settings.aspectMode==="all"||settings.aspectMode!=="named"&&nativeDefaultAspects(name)));
    if(!aspectNames.length||settings.aspectMode==="physical"&&!Object.keys(settings.aspects??{}).length)return "MVASPECT1\n-2 0\n";
    if(selected.length===aspectNames.length)return "MVASPECT1\n-1 0\n";
    return `MVASPECT1\n-3 ${selected.length}\n`+selected.map(name=>JSON.stringify(name)).join("\n")+"\n";
}
function readNativeNotes(bytes){
    const reader=nativeTourReader(bytes), magic=reader.text(16), labels=[];
    if(!/^PMNOTES[1-4]$/.test(magic))throw new Error("Formato de etiquetas original no reconocido.");
    const model=reader.text(16384);
    let format;
    if(magic==="PMNOTES3"||magic==="PMNOTES4"){
        const size=reader.u()*4/3, hex=()=>"#"+Array.from({length:4},reader.byte).slice(0,3).map(n=>n.toString(16).padStart(2,"0")).join("");
        format={size,color:hex(),background:hex(),length:magic==="PMNOTES4"?reader.u()/100:.6,leader:true};
    }
    const length=reader.count(500,48);
    for(let i=0;i<length;i++){
        reader.text(128);
        const uid=reader.text(128),part=reader.i(),point=nativeAxes(reader.point()),text=reader.text(16384);
        reader.u();
        const visible=magic==="PMNOTES1"||!!reader.u(), leader=Number(magic.at(-1))<3||!!reader.u();
        reader.blob();
        labels.push({point,text,uid,part,visible,leader});
    }
    if(!reader.done())throw new Error("Datos adicionales en las etiquetas.");
    return {model,labels,format};
}

function readNativeState(bytes){
    const src=nativeTourReader(bytes), magic=src.text(16);
    if(!["PMVIEW1","PMVIEW2"].includes(magic))throw new Error("Versión de vista nativa desconocida.");
    const model=src.text(16384), name=src.text(1024);
    const point=nativeAxes(src.point()), yaw=src.f(),pitch=src.f(),distance=src.f(),focus=src.f(),half=src.f(),projection=src.i();
    const clipEnabled=src.u(), box=[...nativeAxes(src.point()),...nativeAxes(src.point())];
    src.u();src.point();src.point();
    const appearance={...nativeAppearanceDecode(src.text()),...nativeReadAspect(src.text(140*1024))};
    const defaultVisible=!!src.u();
    const keys=()=>Array.from({length:src.count(2_000_000,28)},()=>[src.uid(),src.i(),src.i(),src.i()]);
    const exceptions=keys(), hasColors=!!src.u(), uidColors=!!src.u();src.u();
    const colorRows=()=>Array.from({length:src.count(2_000_000,24)},()=>{
        const uid=src.uid(), aspect=src.i(), rgb=[src.byte()/255,src.byte()/255,src.byte()/255,0,src.byte()/255];
        if(rgb[4]<1)rgb[10]=true;
        return [uid,rgb,aspect];
    });
    const styles=colorRows(), paints=colorRows();
    const labels=[], measures=[];
    let emphasis=false, picks=[], filter=null,labelFormat, nativePattern=false, custom="";
    if(magic==="PMVIEW2"){
        src.u();emphasis=!!src.u();
        const encoded=src.blob(5*1024*1024);
        if(encoded.length){const filterRoot=decodeNativeFilter(encoded,createFilterEngine().comparisons);if(filterRoot.children.length)filter=filterRoot;}
        custom=src.text(1024);picks=keys();
        const points=Array.from({length:src.count(2,36)},()=>{const p=nativeAxes(src.point());src.text(128);src.i();src.i();return p;});
        if(points.length===2)measures.push({a:points[0],b:points[1]});
        const encodedNotes=src.blob(12*1024*1024);
        const patternBytes=src.blob(4*1024*1024);
        if(patternBytes.length){
            const patterns=nativePatternRows(patternBytes);
            nativePattern=!patterns.size;
            for(const [uid,color,aspect] of styles){
                const pattern=patterns.get(uid+"/"+aspect);
                if(pattern){color[3]=pattern[0];color[8]=pattern[1];}
            }
        }
        if(encodedNotes.length){
            const notes=readNativeNotes(encodedNotes);
            if(notes.model!==model)throw new Error("Etiquetas de otra maqueta.");
            labelFormat=notes.format;
            labels.push(...notes.labels);
        }
    }
    if(!src.done())throw new Error("Datos adicionales en la vista original.");
    return {model,point,yaw,pitch,distance,focus,half,projection,defaultVisible,exceptions,name,appearance,
        clip:clipEnabled?box:null,styling:hasColors?groupNativeColors(styles):[],paints:groupNativeColors(paints),uidColors,filter,filterActive:!!filter,custom,
        labels,labelFormat,measures,emphasis,picks,nativePattern};
}
function nativeViewPose(row,appearance){
    const nums=row.slice(3,12).map(Number), [x,y,z,yaw,pitch,distance,,half,projection]=nums;
    if(nums.length!==9||!nums.every(Number.isFinite)||distance<=0||Math.abs(pitch)>Math.PI/2||projection<0||projection>3)throw new Error("Cámara nativa no válida.");
    const halfHeight=projection&&half>0?half:distance*Math.tan((appearance.fov??60)*Math.PI/360);
    return {camera:{x,y:z,z:y,span:2*halfHeight*4/3,width:800,height:600,parallel:!!projection},angles:{yaw:normalizeYaw(yaw),pitch},
        nativeParallel:!!projection};
}
function portableNativeView(state,row,serialized){
    const {appearance,picks,exceptions,model,...settings}=state;
    const group=entries=>{
        const map=new Map();
        for(const [uid,part] of entries){if(!map.has(uid))map.set(uid,new Set());map.get(uid).add(part);}
        return [...map].map(([uid,parts])=>[uid,[...parts]]);
    };
    const selectionParts=group(picks);
    return {...settings,appearance,...nativeViewPose(row,appearance),hold:2,transition:3,
        selection:selectionParts.map(([uid])=>uid),selectionParts,partVisibility:{defaultVisible:state.defaultVisible,exceptions:group(exceptions)},
        hidden:[],isolated:null,nativeState:serialized};
}
const nativeTimingColumns=["ID","Pausa (s)","Transición (s)"];

function readNativeTour(poses,states,timing){
    if(!poses[1]||poses.length>129||states[0]?.join("|")!=="ID|Bloque|Datos")throw new Error("El recorrido original no tiene un estado válido.");
    const blocks=new Map(), order=new Set(), ids=new Set(), name=poses[1][0].trim();
    if(!name||name.length>256)throw new Error("Nombre de recorrido no válido.");
    for(const [id,raw,value] of states.slice(1)){
        const n=Number(raw);
        if(!id||!Number.isInteger(n)||n<1||!value||value.length>16000)throw new Error("Bloque nativo inválido.");
        if(!blocks.has(id))blocks.set(id,new Map());
        const parts=blocks.get(id);
        if(parts.has(n))throw new Error("Bloque nativo duplicado.");
        parts.set(n,value);
    }
    const times=new Map();
    if(timing?.length){
        if(timing[0].join("|")!==nativeTimingColumns.join("|")||timing.length!==poses.length)throw new Error("La hoja de tiempos del recorrido no es válida.");
        for(const [id,hold,transition] of timing.slice(1)){
            if(!blocks.has(id)||times.has(id)||[hold,transition].some(value=>value==null||String(value).trim()===""||!Number.isFinite(+value)||+value<0||+value>120))
                throw new Error("Una vista tiene tiempos no válidos.");
            times.set(id,{hold:+hold,transition:+transition});
        }
    }
    const views=poses.slice(1).map(row=>{
        const [tour,n,title,,,,,,,,,,id]=row;
        if(tour.trim()!==name||!title?.trim()||!Number.isInteger(+n)||+n<=0||order.has(+n)||ids.has(id)||!blocks.has(id))throw new Error("Vista nativa inválida.");
        order.add(+n);ids.add(id);
        const parts=blocks.get(id), chunks=[];
        for(let i=1;i<=parts.size;i++){if(!parts.has(i))throw new Error("Faltan bloques de una vista nativa.");
            chunks.push(Uint8Array.from(atob(parts.get(i)),c=>c.charCodeAt(0)));}
        const bytes=new Uint8Array(chunks.reduce((sum,part)=>sum+part.length,0));
        let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}
        const view={...portableNativeView(readNativeState(bytes),row,chunks.map((_,i)=>parts.get(i+1))),name:title.trim(),...times.get(id)};
        return {n:+n,view};
    }).sort((a,b)=>a.n-b.n).map(item=>item.view);
    return {name,views};
}

function packNativeView(view,model,pose,partRows,aspectNames,aspectEntries=new Map()){
    const out=nativeTourWriter(), style=view.appearance??{}, labels=view.labels??[];
    const poseBytes=(writer,name)=>{
        writer.text("PMVIEW2");writer.text(model);writer.text(name);
        writer.point([pose.camera.x,pose.camera.y,pose.camera.z]);
        for(const value of [pose.angles.yaw,pose.angles.pitch,pose.distance,pose.distance,pose.half])writer.f(value);
        writer.i(Number(!!pose.camera.parallel));
    };
    const hdr=(w,clip)=>{
        w.u(Number(!!clip));w.point(clip?.slice(0,3)??[0,0,0]);w.point(clip?.slice(3)??[0,0,0]);
        w.u(0);w.point([0,0,0]);w.point([0,0,1]);
        w.text(nativeAppearanceEncode(style));w.text(nativeAspectEncode(style,aspectNames));
    };
    function keys(entries){
        const rows=entries.map(([uid,part,category,aspect])=>{
            const bytes=nativeUidBytes(uid), data=new DataView(bytes.buffer);
            return {bytes,low:data.getBigUint64(0,true),high:data.getBigUint64(8,true),part,category,aspect};
        }).sort((a,b)=>a.low===b.low?a.high===b.high?a.part-b.part||a.category-b.category||a.aspect-b.aspect:a.high<b.high?-1:1:a.low<b.low?-1:1);
        out.u(rows.length);
        for(const {bytes,part,category,aspect} of rows){out.raw(bytes);out.i(part);out.i(category);out.i(aspect);}
    }
    const restrict=view.partVisibility;
    const hidden=new Set(view.hidden??[]), isolated=view.isolated?new Set(view.isolated):null, selected=new Set(view.selection??[]);
    const selectionParts=new Map(view.selectionParts), exceptions=new Map(restrict?.exceptions);
    const visible=restrict?.defaultVisible??!isolated;
    const affectedVisibility=[];
    for(const row of partRows){
        const [uid,part]=row;
        const partVisible=(!restrict||restrict.defaultVisible!==!!exceptions.get(uid)?.includes(part)) && !hidden.has(uid) && (!isolated||isolated.has(uid));
        if(partVisible!==visible)affectedVisibility.push(row);
    }
    poseBytes(out,view.name);hdr(out,view.clip);
    out.u(Number(visible));keys(affectedVisibility);
    const styles=new Map(view.styling??[]), paints=new Map(view.paints??[]), patternNames=[...stylePatterns.keys()];
    const perAspect=[...styles.values(),...paints.values()].some(value=>value[3]>0||value[9]);
    const byUid=new Map();
    if(perAspect)for(const [uid,,,aspect] of partRows){
        if(!byUid.has(uid))byUid.set(uid,new Set());
        byUid.get(uid).add(aspect);
    }
    const encodeRows=(items,painted)=>{
        const entries=[];
        for(const [uid,value] of items){
            const aspects=perAspect?byUid.get(uid)??[]:[-1];
            for(const aspect of aspects){
                const material=materialForAspect(value,styleText(aspectEntries.get(aspect)),aspect);
                const paint=painted?null:materialForAspect(paints.get(uid),styleText(aspectEntries.get(aspect)),aspect);
                const selected=paint?.[3]>0?paint:material;
                if(!selected||painted&&selected[3]>0)continue;
                const uidBytes=nativeUidBytes(uid), data=new DataView(uidBytes.buffer);
                entries.push({uidBytes,a:data.getBigUint64(0,true),b:data.getBigUint64(8,true),aspect,material:selected});
            }
        }
        return entries.sort((a,b)=>a.a<b.a?-1:a.a>b.a?1:a.b<b.b?-1:a.b>b.b?1:a.aspect-b.aspect);
    };
    for(const [uid,value] of paints)if(value[3]>0&&!styles.has(uid))styles.set(uid,value);
    const styleRows=encodeRows(styles,false), paintRows=encodeRows(paints,true);
    out.u(Number(!!styleRows.length));out.u(Number(!perAspect));
    out.u(Number(![...styleRows,...paintRows].some(row=>row.material[4]<1)));
    for(const rows of [styleRows,paintRows]){
        out.u(rows.length);
        for(const {uidBytes,material,aspect} of rows){
            out.raw(uidBytes);out.i(aspect);
            out.raw(Uint8Array.from([...material.slice(0,3),material[4]??1],v=>Math.round(v*255)));
        }
    }
    out.u(1);out.u(Number(!!view.emphasis));
    const filter=view.filter?encodeNativeFilter(view.filter):new Uint8Array();
    out.blob(filter);out.text(view.custom??"");
    keys(partRows.filter(([uid,part])=>selected.has(uid)&&(!selectionParts.has(uid)||selectionParts.get(uid).includes(part))));
    const measurement=view.measures?.at(-1);out.u(measurement?2:0);
    if(measurement)for(const point of [measurement.a,measurement.b]){out.point(point);out.text("");out.i(-1);out.i(-1);}
    if(labels.length){
        const modelNotes=nativeTourWriter(), format=view.labelFormat??{};
        const hex=value=>Uint8Array.from([...value.slice(1).match(/../g).map(c=>parseInt(c,16)),255]);
        modelNotes.text("PMNOTES4");modelNotes.text(model);
        modelNotes.u(Math.round(Math.min(24,Math.max(6,(format.size??13)*.75))));
        modelNotes.raw(hex(format.color??"#273444"));modelNotes.raw(hex(format.background??"#fff8de"));
        modelNotes.u(Math.min(1000,Math.round((format.length??.6)*100)));modelNotes.u(labels.length);
        for(const [i,label] of labels.entries()){
            modelNotes.text("label-"+(i+1));modelNotes.text(label.uid??"");modelNotes.i(label.part??-1);
            modelNotes.point(label.point);modelNotes.text(label.text);modelNotes.u(0);modelNotes.u(Number(!!label.visible));
            modelNotes.u(Number(label.leader??(format.leader!==false)));
            const entry=nativeTourWriter();poseBytes(entry,"Nota");hdr(entry,null);
            entry.u(1);for(let n=0;n<9;n++)entry.u(0);entry.u(0);entry.u(0);entry.u(0);entry.u(0);
            modelNotes.blob(entry.finish());
        }
        out.blob(modelNotes.finish());
    }else out.u(0);
    const textureRows=styleRows.filter(row=>row.material[3]>0);
    if(!textureRows.length){out.u(0);return out.finish();}
    if(textureRows.length>100000)throw new Error("La vista supera el límite de patrones del formato original.");
    const patterns=nativeTourWriter(), layers=new Map();
    for(const {material} of textureRows){
        const tag=material[3]+"/"+(material[8]??1);
        if(!layers.has(tag))layers.set(tag,layers.size+1);
    }
    if(layers.size>16)throw new Error("La vista supera 16 combinaciones de patrón y escala del formato original.");
    patterns.raw(Uint8Array.of(77,86,80,65,84,49,0,0));patterns.u(layers.size);
    for(const tag of layers.keys()){
        const [layer,size]=tag.split("/").map(Number);
        patterns.text("patrones/"+patternNames[layer-1]+".png");patterns.f(size);
    }
    patterns.u(textureRows.length);
    for(const {uidBytes,aspect,material} of textureRows){
        patterns.raw(uidBytes);patterns.i(aspect);patterns.u(layers.get(material[3]+"/"+(material[8]??1)));
    }
    out.blob(patterns.finish());return out.finish();
}

async function buildNativeReviewTour(name,views,readParts,aspectNames,model,aspectEntries=new Map()){
    const poses=[nativeTourColumns],states=[["ID","Bloque","Datos"]];
    const fileId=model??"PlantaMinimaWeb";
    let originalModel;
    if(views.some(view=>view.nativeState)&&views.some(view=>!view.nativeState))throw new Error("Exportá por separado las vistas nativas y las nuevas vistas web.");
    for(const [i,view] of views.entries()){
        const id="v"+(i+1), {camera,angles}=view;
        if(view.nativeState){
            const original=view.nativeState.map(part=>Uint8Array.from(atob(part),c=>c.charCodeAt(0)));
            const combined=new Uint8Array(original.reduce((sum,part)=>sum+part.length,0));
            let p=0;for(const bytes of original){combined.set(bytes,p);p+=bytes.length;}
            const originalState=readNativeState(combined);
            const reader=nativeTourReader(combined);reader.text();const sourceModel=reader.text();
            if(originalModel!==undefined&&sourceModel!==originalModel)throw new Error("Las vistas originales provienen de distintas maquetas.");
            originalModel=sourceModel;
            const [x,y,z]=nativeAxes([camera.x,camera.y,camera.z]);
            poses.push([name,i+1,view.name,x,y,z,angles.yaw,angles.pitch,originalState.distance,originalState.focus,originalState.half,originalState.projection,id]);
            for(const [index,part] of view.nativeState.entries())states.push([id,index+1,part]);
            continue;
        }
        const half=camera.span*camera.height/(2*camera.width), distance=half/Math.tan((view.appearance?.fov??60)*Math.PI/360);
        const [x,y,z]=nativeAxes([camera.x,camera.y,camera.z]);
        poses.push([name,i+1,view.name,x,y,z,angles.yaw,angles.pitch,distance,distance,half,Number(!!camera.parallel),id]);
        const styles=[...(view.styling??[]),...(view.paints??[])];
        const styled=styles.some(([,value])=>value[3]>0||value[9])?styles.map(([uid])=>uid):[];
        const uids=[...new Set([...(view.selection??[]),...(view.hidden??[]),...(view.isolated??[]),...styled,
            ...(view.partVisibility?.exceptions??[]).map(([uid])=>uid)])];
        const parts=await readParts(uids);
        const bytes=packNativeView(view,fileId,{camera,angles,distance,half},parts,aspectNames,aspectEntries);
        if(bytes.length>12*1024*1024)throw new Error("La vista supera 12 MiB de estado intercambiable.");
        for(let at=0;at<bytes.length;at+=9000)states.push([id,at/9000+1,btoa(String.fromCharCode(...bytes.subarray(at,at+9000)))]);
    }
    const times=views.map(({hold,transition},i)=>["v"+(i+1),hold??2,transition??3]);
    return xmlWorkbook([["Recorrido",poses],["Estado",states],["Tiempos", [nativeTimingColumns,...times]]]);
}

async function exportNativeReviewTour(name,views,readParts,aspectNames,model,aspectEntries){
    const filename=name.replace(/[^\p{L}\p{N}_.-]+/gu,"-")||"Recorrido";
    downloadReview(await buildNativeReviewTour(name,views,readParts,aspectNames,model,aspectEntries),`PlantaMinima-${filename}-original.xml`);
}
