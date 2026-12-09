function boxSegments(bounds, color, width=1) {
    const corners = Array.from({length:8},(_,n)=>[0,1,2].map(axis=>bounds[axis+((n & (1<<axis)) ? 3 : 0)]));
    const edges=[];
    for (let i=0;i<8;i++) for (const bit of [1,2,4]) if (!(i&bit)) edges.push({a:corners[i],b:corners[i|bit],color,width});
    return edges;
}

const measureUnits = { m:1, mm:1000, in:1/.0254, ft:1/.3048 };

function measurementSegments(a,b) {
    const x=[b[0],a[1],a[2]], y=[b[0],b[1],a[2]];
    return [
        {a,b,color:[255,197,73],width:2},
        {a,b:x,color:[214,48,49],width:2},
        {a:x,b:y,color:[37,154,84],width:2},
        {a:y,b,color:[59,125,218],width:2}
    ];
}

function measurementLabels(a,b,{measureUnit:unit,measurePrecision:precision}) {
    return measurementSegments(a,b).flatMap(({a:start,b:end,color}, i)=>{
        const length=Math.hypot(...start.map((value,axis)=>end[axis]-value));
        if(i && !length)return [];
        const luminance=color.map(value=>value/255).reduce((sum,value,axis)=>sum+[.2126,.7152,.0722][axis]*
            (value<=.04045?value/12.92:((value+.055)/1.055)**2.4),0);
        return [{point:start.map((v,axis)=>(v+end[axis])/2),
            text:`${["Distancia","X","Y","Z"][i]} ${(length*measureUnits[unit]).toFixed(precision)} ${unit}`,
            format:{size:13,color:luminance>.179?"#000000":"#ffffff",background:`rgb(${color.join(",")})`}}];
    });
}

function tourLabelWindows(views,index,elapsed){
    const from=views[index], upcoming=views[index+1], previous=views[index-1], fade=.22;
    const ease=t=>{const x=Math.max(0,Math.min(1,t));return x*x*(3-2*x);};
    const windows=[{view:from,alpha:Math.min(previous?ease((elapsed+fade)/(fade*2)):1,upcoming?ease(1-(elapsed-from.hold)/fade):1)}];
    if(upcoming)windows.push({view:upcoming,alpha:ease((elapsed-from.hold-from.transition+fade)/(fade*2))});
    return windows;
}

function closestTourLabel(windows,eye,project){
    let best=null;
    for(const {view,alpha} of windows){
        if(!alpha || (best&&alpha<best.alpha))continue;
        const format=view.labelFormat??{size:13,color:"#273444",background:"#fff8de",leader:false,length:0};
        for(const label of view.labels??[]){
            if(!label.visible)continue;
            const squared=label.point.reduce((sum,value,i)=>sum+(value-eye[i])**2,0);
            if(best&&alpha===best.alpha&&squared>=best.squared)continue;
            const anchor=project(label.point);
            if(!anchor)continue;
            const leader=label.leader??format.leader;
            const top=label.point.map((v,i)=>v+(leader&&i===2?format.length:0));
            const caption=project(top);
            if(caption)best={label,format:{...format,leader},alpha,squared,anchor,caption,point:top};
        }
    }
    return best;
}

const reviewDay=86400000;
const timelineFadeSeconds=.24;
const reviewMonths=["ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic"];
const timelineColors={future:[125/255,135/255,150/255,0],active:[224/255,145/255,35/255,0],finished:[45/255,155/255,85/255,0]};
function reviewDateText(time,monthOnly=false){
    const value=new Date(time), year=String(value.getUTCFullYear()).slice(-2);
    return (monthOnly?"":String(value.getUTCDate()).padStart(2,"0")+"-")+reviewMonths[value.getUTCMonth()]+"-"+year;
}
function timelineColor(task,time){
    return time<task.start?timelineColors.future:time<task.end?timelineColors.active:timelineColors.finished;
}
function createTimelineEvents(tasks){
    const dates=new Map();
    for(const [id,{start,end}] of tasks){
        for(const date of start===end?[start]:[start,end]){
            if(!dates.has(date))dates.set(date,[]);
            dates.get(date).push(id);
        }
    }
    const keys=[...dates.keys()].sort((a,b)=>a-b), none=new Map();
    const epoch=date=>{
        let lo=0,hi=keys.length;
        while(lo<hi){
            const mid=(lo+hi)>>>1;
            if(keys[mid]<=date)lo=mid+1;
            else hi=mid;
        }
        return lo;
    };
    return {epoch,between(from,to){
        const first=epoch(Math.min(from,to)), last=epoch(Math.max(from,to));
        if(first===last)return none;
        const changed=new Map();
        for(let i=first;i<last;i++)for(const id of dates.get(keys[i]))changed.set(id,tasks.get(id));
        return changed;
    }};
}

function timelinePass(tasks,options,events,previous,date,smooth){
    const baseline=timelineSnapshot(tasks,options,date), changed=smooth?events.between(previous,date):new Map();
    const order=changed.size?timelineOrder(changed,previous,date,options.geometry,options.eye):null;
    return {animated:!!order?.size,at(mix){
        if(!order?.size||mix>=1)return baseline;
        const patch=timelineSnapshot(changed,{...options,undated:null},date,previous,mix,order);
        const colors=new Map(baseline.colors), hidden=new Set(baseline.hidden);
        for(const id of changed.keys()){
            if(patch.hidden.has(id)){hidden.add(id);colors.delete(id);}
            else {hidden.delete(id);colors.set(id,patch.colors.get(id));}
        }
        return {colors,hidden};
    }};
}
function dateValue(source) {
    const value=String(source??"").trim();
    if(/^\d{4,6}(?:\.\d+)?$/.test(value))return (Math.floor(Number(value))-25569)*reviewDay;
    const ymd=/^(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+(?:Z|[+-][\d:]+)?)?$/.exec(value);
    const dmy=/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(value);
    if(!ymd&&!dmy)return NaN;
    const [year,month,day]=ymd?[+ymd[1],+ymd[2],+ymd[3]]:[+dmy[3]+(dmy[3].length===2?2000:0),+dmy[2],+dmy[1]];
    const result=Date.UTC(year,month-1,day), date=new Date(result);
    return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day?result:NaN;
}

function timelineRules(rows) {
    const text=value=>String(value??"").trim();
    const headers=row=>(row??[]).map(value=>text(value).toLowerCase());
    const names=headers(rows[0]), labels=headers(rows[1]);
    const start=names.indexOf("start_date"), end=names.indexOf("end_date");
    let field=names.indexOf("user_text10"), value=names.indexOf("text 2"), firstTask=1;

    // Primavera exports technical field IDs in row one and user field names in row two.
    if(start>=0&&end>=0&&(field<0||value<0)){
        if(field<0)field=labels.indexOf("user_text10");
        if(value<0)value=labels.indexOf("text 2");
        firstTask=2;
    }
    if([start,end,field,value].includes(-1))
        throw new Error("El cronograma requiere start_date, end_date, user_text10 y Text 2.");

    const rules=[];
    for(let i=firstTask;i<rows.length;i++){
        const row=rows[i], column=text(row[field]), match=text(row[value]);
        if(!column||!match)continue;
        const from=dateValue(row[start]), to=dateValue(row[end]);
        if(Number.isFinite(from)&&from<=to)rules.push({field:column,value:match,start:from,end:to});
    }
    if(!rules.length)throw new Error("El libro no contiene fechas válidas.");
    return rules;
}

function timelineOrder(tasks,previous,date,geometry,eye){
    const changes=[], endpoints=new Map(), directions=new Map();
    const pointKey=point=>point.map(value=>Math.round(value/.04)).join("/");
    const distanceTo=point=>eye?point.reduce((sum,value,i)=>sum+(eye[i]-value)**2,0):Infinity;
    for(const [id,task] of tasks)if(timelineColor(task,previous)!==timelineColor(task,date)){
        const box=geometry?.get(id);
        const line=box?.[7]?.length===1?box[7][0][1]:null;
        const item={id,distance:box?distanceTo(box.slice(0,3).map((value,i)=>(value+box[i+3])*.5)):Infinity,line};
        changes.push(item);
        if(line)for(const reverse of [false,true]){
            const key=pointKey(reverse?line.end:line.first);
            if(!endpoints.has(key))endpoints.set(key,[]);
            endpoints.get(key).push({item,reverse});
        }
    }
    changes.sort((a,b)=>a.distance-b.distance||a.id-b.id);
    const result=new Map();
    for(const start of changes){
        if(result.has(start.id))continue;
        const queue=[{item:start,reverse:!!start.line&&distanceTo(start.line.end)<distanceTo(start.line.first)}];
        for(let i=0;i<queue.length;i++){
            const {item,reverse}=queue[i];
            if(result.has(item.id))continue;
            result.set(item.id,changes.length>1?.72*result.size/(changes.length-1):0);
            if(!item.line)continue;
            directions.set(item.id,reverse);
            const key=pointKey(reverse?item.line.first:item.line.end);
            const connected=endpoints.get(key);
            if(connected){endpoints.delete(key);queue.push(...connected);}
        }
    }
    result.directions=directions;
    return result;
}
function timelineSnapshot(tasks, options, date, previous=date, mix=1, order){
    const colors=new Map(), base=options.undated instanceof Set?options.undated:new Set(options.undated??[]);
    let hidden=base;
    for(const [id,task] of tasks){
        const before=timelineColor(task,previous), after=timelineColor(task,date);
        const start=options.future&&before===timelineColors.future?0:1, end=options.future&&after===timelineColors.future?0:1;
        const delay=order?.get(id)??0;
        const factor=mix>=1?1:Math.max(0,Math.min(1,(mix-delay)/(order?.size>1?.28:1)));
        const opacity=start+(end-start)*factor;
        if(!opacity){if(hidden===base)hidden=new Set(base);hidden.add(id);}
        else if(before===after||factor>=1)colors.set(id,after);
        else {
            const color=[...before.map((component,i)=>component+(after[i]-component)*factor),opacity];
            const box=start!==end&&options.geometry?.get(id);
            if(box?.[6]&&opacity>0&&opacity<1){
                const dimensions=box.slice(0,3).map((value,i)=>box[i+3]-value);
                const axis=dimensions.indexOf(Math.max(...dimensions));
                if(dimensions[axis]>0){
                    const forward=(options.eye?.[axis]??box[axis])<=.5*(box[axis]+box[axis+3]);
                    const cut=forward?box[axis]+dimensions[axis]*opacity:box[axis+3]-dimensions[axis]*opacity;
                    color[4]=1;color[5]=1;color[6]=[axis,cut,forward?1:-1];
                    if(box[7]?.length){
                        const distance=point=>options.eye?point.reduce((sum,value,i)=>sum+(value-options.eye[i])**2,0):0;
                        color[7]=new Map(box[7].map(([part,line])=>[part,{...line,t:opacity,
                            reverse:order?.directions?.get(id)??distance(line.end)<distance(line.first)}]));
                    }
                }
            }
            colors.set(id,color);
        }
    }
    return {colors,hidden};
}

function createReviewTools(host) {
    const get = id => document.getElementById(id);
    const dialog=get("reviewDialog"), body=get("reviewBody"), note=get("reviewStatus"), overlay=get("reviewOverlay");
    const colorValue = (value, pattern=0) => [...[1,3,5].map(i=>Number.parseInt(value.slice(i,i+2),16)/255),pattern];
    const patterns = stylePatterns;
    const norm = v => String(v??"").trim().toLowerCase();
    const plain = v => norm(v).normalize("NFD").replace(/[\u0300-\u036f]/g,"");
    let neutralCustom=false, tourWindows=null, tourLines=null, clipEditing=false, dragFace, profile=null, persistQueue=Promise.resolve(), profileRevision=0;
    let key, data, mode, measureStart, clip=null, measures=[], paints=new Map(), styling=new Map(), temporal=new Map(),
        timelineHide=new Set(), selectionBox, lineCache, transition=0, timelineTimer=0, recording, busy=false, playSerial=0, customRequest;

    function initialize(modelKey) {
        stop();
        if (recording) recording.abort();
        customRequest?.abort();
        if (dialog.open) dialog.close();
        key=modelKey; clipEditing=false;dragFace=null;profile=host.profile?.(key);const revision=++profileRevision; mode=measureStart=selectionBox=null; clip=null; measures=[]; paints=new Map(); styling=new Map(); temporal=new Map(); timelineHide=new Set();
        neutralCustom=false;
        data={labels:[],views:[],tours:[],activeTour:null,format:{size:13,color:"#273444",background:"#fff8de",leader:true,length:.6}};
        if (key) try {
            const saved=JSON.parse(localStorage.getItem("planta-minima-review:"+key));
            if (saved) data={...data,...saved,format:{...data.format,...saved.format}};
        } catch { }
        if(profile)profile("GET").then(saved=>{if(profileRevision===revision&&Array.isArray(saved.labels)&&Array.isArray(saved.views)&&Array.isArray(saved.tours)){data={...data,...saved,format:{...data.format,...saved.format}};changed();}}).catch(()=>{});
        lineCache=null;
        host.target(false);
    }
    function persist(){
        if(!key)return;
        profileRevision++;
        const value=JSON.stringify(data), local=profile;
        try { localStorage.setItem("planta-minima-review:"+key,value); }
        catch(error){if(!local)throw error;}
        if(local)persistQueue=persistQueue.then(()=>local("PUT",value)).catch(()=>message("No se pudo guardar en la carpeta de usuario."));
    }
    const workingViews = () => data.tours.find(tour=>tour.name===data.activeTour)?.views ?? data.views;
    function changed() { lineCache=null; host.redraw(); }
    function styles() { host.appearance(new Map([...styling,...paints,...temporal]),timelineHide,neutralCustom); changed(); }
    const message=text=>{note.textContent=text;};
    const clipEditorTitle="Cubo de recorte";
    function screen(title, modeless=false) {
        if(title!==clipEditorTitle)finishClipEditing();
        if(title!=="Avance temporal"&&get("reviewTitle").textContent==="Avance temporal") clearTimeline();
        if(title!=="Atributos personalizados"&&get("reviewTitle").textContent==="Atributos personalizados")customRequest?.abort();
        get("reviewTitle").textContent=title; body.replaceChildren(); message("");
        if (!dialog.open) { if(modeless)dialog.show();else dialog.showModal(); }
    }
    function finishClipEditing(){
        if(!clipEditing)return;
        clipEditing=false;
        dragFace=null;
        for(const handle of overlay.querySelectorAll(".cut-face"))handle.remove();
        host.clip(clip);
        changed();
    }
    function button(label, action) {
        const node=document.createElement("button"); node.type="button"; node.textContent=label;
        node.addEventListener("click",async()=>{try { await action(); } catch(error) { message(error.message); }});
        return node;
    }
    function field(label,type,value, change) {
        const wrapper=document.createElement("label"), node=document.createElement(type==="textarea" ? "textarea" : "input");
        if (type!=="textarea") node.type=type;
        if(type==="checkbox") node.checked=!!value; else node.value=value??"";
        wrapper.append(label,node);
        if (change) node.addEventListener("change",()=>change(type==="checkbox" ? node.checked : node.value));
        body.append(wrapper);
        return node;
    }
    function arm(next) { mode=next; measureStart=null; host.target(true); if(dialog.open) dialog.close(); }
    function consume(point, id) {
        if (!mode || !point) return !!mode;
        if(mode==="measure" || mode==="vertex") {
            if (!measureStart) { measureStart=point; changed(); return true; }
            measures.push({a:measureStart,b:point});
        } else if (mode==="label") {
            screen("Nueva etiqueta");
            const text=field("Texto","textarea","");
            body.append(button("Guardar",async()=>{
                if(!text.value.trim()) return;
                const [uid]=id==null ? [] : await host.identity([id],false);
                data.labels.push({text:text.value,point,uid,visible:true}); persist(); dialog.close(); changed();
            })); text.focus();
        } else if (mode.kind==="paint" && id!=null) {
            if(mode.value) paints.set(id,mode.value); else paints.delete(id);
            styles();
        }
        mode=measureStart=null; host.target(false); changed();
        return true;
    }
    function measurement() {
        screen("Medir distancias");
        body.append(button("Medir sobre superficies",()=>arm("measure")),button("Medir desde vértices",()=>arm("vertex")),
            button("Borrar mediciones",()=>{measures=[];changed();dialog.close();}));
    }
    function cutting() {
        screen(clipEditorTitle,true);
        const extent=host.bounds();
        if(!extent) return;
        clipEditing=true;
        if(!clip) clip=extent.slice();
        host.clip(clip); changed();
        for (const [i,label] of ["X mínima","Y mínima","Z mínima","X máxima","Y máxima","Z máxima"].entries()) {
            const edge=field(label,"range",clip[i]);
            const axis=i%3;
            edge.min=extent[axis]; edge.max=extent[axis+3]; edge.step=Math.max(.001,(edge.max-edge.min)/1500); edge.value=clip[i];
            edge.addEventListener("input",()=>{
                clip=clip.slice();
                clip[i]=i<3?Math.min(+edge.value,clip[axis+3]):Math.max(+edge.value,clip[axis]);
                edge.value=clip[i];host.clip(clip,false);changed();
            });
            edge.addEventListener("change",()=>host.clip(clip));
        }
        body.append(button("Desactivar recorte",()=>{clip=null;host.clip(null);changed();dialog.close();}));
    }
    function classify(result,palette,custom=false) {
        neutralCustom=custom;
        const assigned=new Map(), automatic=["#3276de","#d54b5c","#2c9275","#a05bc5","#f1a443","#2898ac","#b47742","#6577aa"].map(value=>colorValue(value));
        styling=new Map(result.matches.map(([id,value])=>{
            if(!assigned.has(value)){
                let hash=0;
                for(const letter of value)hash=(Math.imul(hash,31)+letter.codePointAt(0))>>>0;
                assigned.set(value,palette?.has(value)?colorValue(palette.get(value)):automatic[hash%automatic.length]);
            }
            return [id,assigned.get(value)];
        }));
        styles();message(`${styling.size} objetos con estilo${result.errors?` · ${result.errors} errores de lectura`:""}`);
    }
    async function nativeStyles() {
        screen("Atributos personalizados");
        customRequest?.abort();
        const controller=customRequest=new AbortController(), {signal}=controller;
        message("Leyendo definiciones del modelo…");
        const definitions=await readModelStyleCatalog(await host.customFile("attributes.xlsx",signal));
        signal.throwIfAborted();
        if(!definitions.length)throw new Error("La maqueta no tiene definiciones de atributos personalizados.");
        const selector=document.createElement("select");
        selector.setAttribute("aria-label","Atributo personalizado");
        definitions.forEach((entry,index)=>selector.add(new Option(entry.name,index)));
        body.append(selector,button("Aplicar atributo",async()=>{
            customRequest?.abort();
            const request=customRequest=new AbortController(), live=request.signal;
            const entry=definitions[Number(selector.value)], filter=modelStyleFilter(entry.expression);
            message("Leyendo valores personalizados…");
            const values=await readModelStyleValues(await host.customFile("attributedata.xlsx",live),entry.id,live);
            live.throwIfAborted();
            const result=await host.query({classify:entry.field,profile:{values,filter,fallback:norm(entry.fallback),
                palette:entry.palette ? new Set(entry.palette.keys()) : null}},message);
            live.throwIfAborted();
            classify(result,entry.palette,true);
        }),button("Quitar atributo",()=>{customRequest?.abort();host.cancelQuery();styling=new Map();neutralCustom=false;styles();message("");}));
        message("");
    }
    function painting() {
        screen("Pintar y aplicar estilos");
        const picker=field("Color","color","#e76339");
        function paint(value) {
            const ids=host.selected();
            if (!ids.length) { arm({kind:"paint",value}); return; }
            for (const id of ids) if(value) paints.set(id,value); else paints.delete(id);
            styles(); dialog.close();
        }
        body.append(button("Pintar",()=>paint(colorValue(picker.value))),button("Borrar pintado",()=>paint(null)));
        const pattern=document.createElement("select");
        for (const name of patterns.keys()) pattern.add(new Option(name,name));
        const chooser=document.createElement("label"); chooser.append("Patrón de material",pattern); body.append(chooser);
        body.append(button("Aplicar patrón",()=>paint(colorValue(...patterns.get(pattern.value)))));
        const byValue=field("Atributo del modelo","text","");
        body.append(button("Colorear por valor",async()=>{
            const attribute=byValue.value.trim();
            if(!attribute)throw new Error("Indicá el nombre del atributo.");
            classify(await host.query({classify:attribute},message));
        }));
        body.append(button("Atributos personalizados",nativeStyles));
        const file=field("Estilos de Excel","file",""); file.accept=".xlsx,.xml,.csv,.tsv";
        body.append(button("Aplicar estilos por atributo",async()=>{
            if(!file.files[0]) throw new Error("Elegí el archivo de estilos de Excel.");
            const {rules,first}=await readSpreadsheetStyles(file.files[0]);
            const result=await host.query({styleRules:rules.map(({style,...rule})=>({...rule,aspect:styleText(rule.aspect)})),first},message);
            const variants=new Map(), next=new Map();
            for(const [id,indexes] of result.matches){
                const key=indexes.join(",");
                let material=variants.get(key);
                if(!material){
                    material=aspectStyleRows(indexes.map(index=>[styleText(rules[index].aspect),rules[index].style]));
                    variants.set(key,material);
                }
                next.set(id,material);
            }
            styling=next;neutralCustom=false;styles();
            message(`${styling.size} objetos con estilo${result.errors?` · ${result.errors} errores de lectura`:""}`);
        }),button("Apagar estilos",()=>{styling=new Map();neutralCustom=false;styles();}));
    }
    function labels() {
        screen("Etiquetas");
        for(const entry of data.labels) {
            const line=document.createElement("div"), text=document.createElement("textarea"), show=document.createElement("input");
            text.value=entry.text; text.setAttribute("aria-label","Texto"); show.type="checkbox"; show.checked=entry.visible; show.setAttribute("aria-label","Mostrar etiqueta");
            show.onchange=()=>{entry.visible=show.checked;persist();changed();};
            text.onchange=()=>{entry.text=text.value;persist();changed();};
            line.className="review-actions"; line.append(show,text,button("Eliminar",()=>{data.labels.splice(data.labels.indexOf(entry),1);persist();changed();labels();}));
            body.append(line);
        }
        body.append(button("Mostrar todo",()=>{for(const item of data.labels)item.visible=true;persist();changed();labels();}),
            button("Ocultar todo",()=>{for(const item of data.labels)item.visible=false;persist();changed();labels();}));
    }
    function labelStyle() {
        screen("Formato de etiquetas");
        for(const [label,type,key] of [["Tamaño","number","size"],["Texto","color","color"],["Fondo","color","background"],["Línea al elemento","checkbox","leader"],["Longitud (m)","number","length"]]) {
            field(label,type,data.format[key],value=>{
                data.format[key]=type === "number" ? Math.max(key==="size"?8:0,Math.min(key==="size"?48:30,Number(value))) : value;
                persist();changed();
            });
        }
    }
    const stableStyles = async map => {
        const ids=[...map.keys()], uids=await host.identity(ids,false);
        return ids.map((id,i)=>[uids[i],map.get(id)]).filter(([uid])=>uid);
    };
    async function capture(name, hold, transition) {
        const view=host.capture();
        const selection=await host.identity(view.selection,false);
        const selectionParts=(view.selectionParts??[]).map(([id,parts])=>[selection[view.selection.indexOf(id)],parts]).filter(([uid])=>uid);
        const hidden=await host.identity(view.hidden,false), isolated=view.isolated?await host.identity(view.isolated,false):null;
        let partVisibility=null;
        if(view.partVisibility){
            const {defaultVisible,exceptions}=view.partVisibility, ids=await host.identity(exceptions.map(([id])=>id),false);
            partVisibility={defaultVisible,exceptions:exceptions.flatMap(([,parts],i)=>ids[i]?[[ids[i],parts]]:[])};
        }
        return {...view,name,hold,transition,selection,selectionParts,hidden,isolated,partVisibility,clip:clip?.slice()??null,selectionBounds:selectionBox?.slice()??null,
            paints:await stableStyles(paints),styling:await stableStyles(styling),neutralCustom, labels:structuredClone(data.labels), labelFormat:{...data.format}, measures:structuredClone(measures)};
    }
    async function hydrate(view){
        if(!view.nativeRef)return view;
        return {...portableNativeFile(await host.nativeView(view.nativeRef)),name:view.name,hold:view.hold,transition:view.transition};
    }
    async function prepare(view,identity=host.identity) {
        view=await hydrate(view);
        const resolve=async ids=>(await identity(ids,true)).filter(id=>id!=null);
        const map=async pairs=>{
            const ids=await identity(pairs.map(([uid])=>uid),true);
            return new Map(pairs.flatMap(([,color],i)=>ids[i]==null?[]:[[ids[i],color]]));
        };
        const [paints,styling,selection,hidden,isolated]=await Promise.all([
            map(view.paints??[]),map(view.styling??[]),resolve(view.selection??[]),resolve(view.hidden??[]),view.isolated?resolve(view.isolated):null
        ]);
        const partsMap=async entries=>{
            const rows=entries??[], ids=await identity(rows.map(([uid])=>uid),true);
            return new Map(rows.flatMap(([,parts],i)=>ids[i]==null?[]:[[ids[i],new Set(parts)]]));
        };
        const parts=await partsMap(view.selectionParts), partVisibility=view.partVisibility?
            {defaultVisible:view.partVisibility.defaultVisible,exceptions:await partsMap(view.partVisibility.exceptions)}:null;
        return {...view,paints,styling,selection,parts,partVisibility,hidden,isolated};
    }
    function adopt(view) {
        paints=view.paints;styling=view.styling;neutralCustom=!!view.neutralCustom;
        clip=view.clip;data.labels=structuredClone(view.labels??[]);data.format={...data.format,...view.labelFormat};measures=structuredClone(view.measures??[]);
        host.clip(clip,false);styles();
    }
    function showPrepared(view) {adopt(view);host.restore(view);}
    async function restore(view) { showPrepared(await prepare(view)); }
    function saveView() {
        screen("Guardar vista");
        const list=workingViews();
        const name=field("Nombre","text",`Vista ${list.length+1}`), hold=field("Tiempo detenido (s)","number",2), duration=field("Transición (s)","number",3);
        name.maxLength=100;
        body.append(button("Guardar",async()=>{
            const label=name.value.trim(); if(!label) throw new Error("Ingresá un nombre.");
            if(list.length>=maxTourViews)throw new Error("El recorrido admite hasta 128 vistas.");
            if(list.some(view=>norm(view.name)===norm(label))) throw new Error("Ya existe una vista con ese nombre.");
            list.push(await capture(label,Math.min(120,Math.max(0,+hold.value)),Math.min(120,Math.max(0,+duration.value))));
            try { persist(); } catch(error) { list.pop(); throw error; }
            views();
        }));
    }
    function views() {
        screen("Vistas del recorrido");
        const current=workingViews();
        message(data.activeTour??"Vistas sin recorrido");
        current.forEach((view,i)=>{
            const line=document.createElement("div");line.className="review-actions";line.append(view.name,
                button("Ver en pantalla",async()=>{await restore(view);dialog.close();}),button("↑",()=>{if(i){[current[i-1],current[i]]=[view,current[i-1]];persist();views();}}),
                button("↓",()=>{if(i+1<current.length){[current[i+1],current[i]]=[view,current[i+1]];persist();views();}}),
                button("Eliminar",()=>{current.splice(i,1);persist();views();}));body.append(line);
        });
        body.append(button("Agregar vista",saveView),button("Administrar recorridos",tours));
    }
    function addTour(name,views) {
        const title=name.trim();
        if(!title||title.length>100)throw new Error("Ingresá un nombre de recorrido de hasta 100 caracteres.");
        if(data.tours.some(tour=>norm(tour.name)===norm(title)))throw new Error("Ya existe un recorrido con ese nombre.");
        const before=data.activeTour;
        data.tours.push({name:title,views});data.activeTour=title;
        try { persist(); } catch(error) { data.tours.pop();data.activeTour=before;throw error; }
        stop();tours();
    }
    function importNative(plan,commit) {
        const unique=(base,key,items)=>{
            const title=(base?.trim()||"Importado").slice(0,90), names=new Set(items.map(item=>norm(item[key])));
            let name=title, suffix=2;
            while(names.has(norm(name))){
                name=title+" ("+suffix+")";
                suffix++;
            }
            return name;
        };
        const next={...data,labels:data.labels.slice(),views:data.views.slice(),tours:data.tours.slice()};
        for(const view of plan.views)next.views.push({...view,name:unique(view.name,"name",next.views)});
        for(const tour of plan.tours)next.tours.push({...tour,name:unique(tour.name,"name",next.tours)});
        const noteKey=({uid,part,point,text})=>JSON.stringify([uid,part,point,text]);
        const notes=new Set(next.labels.map(noteKey));
        for(const label of plan.notes){
            const id=noteKey(label);
            if(!notes.has(id)){next.labels.push(label);notes.add(id);}
        }
        if(plan.format)next.format={...next.format,...plan.format};
        if(next.views.length>maxTourViews||next.tours.length>128||next.labels.length>500||
            new TextEncoder().encode(JSON.stringify(next)).length>16*1024*1024){
            throw new Error("La revisión combinada supera el límite de vistas, recorridos, etiquetas o tamaño.");
        }
        if(commit){data=next;stop();persist();changed();}
    }
    function tours() {
        screen("Administrar recorridos");
        const select=document.createElement("select");select.setAttribute("aria-label","Recorrido");
        select.add(new Option("Vistas sin recorrido",""));
        for(const tour of data.tours)select.add(new Option(tour.name,tour.name));
        select.value=data.activeTour??"";
        body.append(select,button("Activar recorrido",()=>{
            data.activeTour=select.value||null;persist();stop();views();
        }),button("Exportar a Excel",async()=>{
            const tour=data.tours.find(tour=>tour.name===select.value);
            const list=tour?.views??data.views;
            if(!list.length)throw new Error("Agregá al menos una vista antes de exportar.");
            exportReviewTour(tour?.name??"Recorrido",await Promise.all(list.map(hydrate)));
        }),button("Exportar para Planta Mínima original",async()=>{
            const tour=data.tours.find(item=>item.name===select.value), list=tour?.views??data.views;
            if(!list.length)throw new Error("Agregá al menos una vista antes de exportar.");
            await exportNativeReviewTour(tour?.name??"Recorrido",await Promise.all(list.map(hydrate)),host.nativeParts,host.aspectNames(),key,host.aspectEntries());
        }));
        const title=field("Nombre","text","");title.maxLength=100;
        body.append(button("Guardar vistas como recorrido",()=>{
            if(!workingViews().length)throw new Error("Guardá al menos una vista.");
            addTour(title.value,structuredClone(workingViews()));
        }),button("Crear recorrido vacío",()=>addTour(title.value,[])));
        const file=field("Importar recorrido","file","");file.accept=".xml,.xlsx";
        let imported, ticket=0;
        file.addEventListener("change",async()=>{
            const sequence=++ticket;imported=null;
            if(!file.files.length)return;
            try{
                const tour=await importReviewTour(file.files[0]);
                if(sequence!==ticket||!body.contains(file))return;
                imported=tour;title.value=tour.name;
                const limited=tour.views.some(view=>view.nativePattern||view.nativePartColors);
                message(`${tour.views.length} vistas listas para importar${limited?" · Las vistas originales pueden usar patrones o colores por aspecto que se aproximan en la web.":""}`);
            }catch(error){if(sequence===ticket&&body.contains(file))message(error.message);}
        });
        body.append(button("Guardar recorrido importado",()=>{
            if(!imported)throw new Error("Elegí primero el archivo del recorrido.");
            addTour(title.value,imported.views);
        }));
    }
    function play() {
        const current=workingViews();
        if(!current.length)return;
        if(dialog.open)dialog.close();
        stop();
        const ticket=playSerial;
        Promise.all(current.map(prepare)).then(list=>{
            if(ticket!==playSerial)return;
            let i=0, colors, visibility, lineTransition;
            showPrepared(list[0]);
            let since=performance.now();
            function draw(time){
                if(ticket!==playSerial)return;
                const from=list[i], to=list[i+1], elapsed=(time-since)/1000;
                tourWindows=tourLabelWindows(list,i,elapsed);lineCache=null;
                if(to&&elapsed>=from.hold+from.transition){i++;colors=visibility=lineTransition=undefined;tourLines=null;showPrepared(to);since=performance.now();}
                else if(to&&elapsed>from.hold){
                    const t=from.transition?Math.min(1,(elapsed-from.hold)/from.transition):1;
                    const view=interpolateReview(from,to,t);
                    if(colors===undefined){
                        colors=reviewStyleTransition(new Map([...from.styling,...from.paints]),new Map([...to.styling,...to.paints]));
                        visibility=reviewVisibilityChanges(from,to);
                        lineTransition=reviewLineTransition(from,to);
                    }
                    if(visibility)host.visibilityTransition?.(visibility,view.transitionMix);
                    tourLines=lineTransition(view.transitionMix);
                    host.preview(view);
                    if(colors)host.appearance(colors.at(t),colors.hidden,from.neutralCustom);
                }else host.redraw();
                if(i<list.length-1 || elapsed<from.hold)transition=requestAnimationFrame(draw);
                else{transition=0;tourWindows=null;changed();}
            }
            transition=requestAnimationFrame(draw);
        }).catch(error=>host.notify(error.message));
    }
    let lastVideo;
    function videoSettings(title, timelineOptions) {
        screen(title);
        const sizes=document.createElement("select");
        for(const [w,h] of [[320,240],[480,360],[640,480],[800,600],[854,480],[960,540],[1280,720],[1920,1080]])sizes.add(new Option(`${w} × ${h}`,`${w},${h}`));
        sizes.value="800,600";
        const sizeLabel=document.createElement("label");sizeLabel.append("Tamaño de salida",sizes);body.append(sizeLabel);
        const fpsInput=field("Tasa (fotogramas/s)","number",24), width=field("Ancho","number",800), height=field("Alto","number",600);
        sizes.onchange=()=>{[width.value,height.value]=sizes.value.split(",");};
        const format=document.createElement("select"), quality=document.createElement("select");
        format.add(new Option("MP4 · H.264","mp4"));format.add(new Option("WebM · VP9/VP8","webm"));format.value="webm";
        format.add(new Option("AVI · Sin compresión","avi"));
        format.onchange=()=>{quality.disabled=format.value==="avi"||format.value==="hevc-slow";};
        mp4Configuration({width:800,height:600,fps:24,quality:"high",hevc:true}).then(config=>{
            if(config)format.add(new Option("MP4 · HEVC","hevc"));
        }).catch(()=>{});
        host.hevcSlow?.().then(available=>{
            if(available)format.add(new Option("MP4 · HEVC CRF 18 · Lento","hevc-slow"));
        }).catch(()=>{});
        for(const [label,key] of [["Muy alta calidad","maximum"],["Alta calidad","high"],["Baja calidad","low"],["Muy baja calidad","fast"]])quality.add(new Option(label,key));
        for(const [text,input] of [["Formato",format],["Calidad / Compresión",quality]]){
            const label=document.createElement("label");label.append(text,input);body.append(label);
        }
        quality.value="high";
        let start,end,duration,stamp,future,undated,smooth;
        if(timelineOptions){
            start=field("Fecha inicio","date","");end=field("Fecha fin","date","");
            start.valueAsNumber=timelineOptions.start;end.valueAsNumber=timelineOptions.end;
            duration=field("Duración (s)","number",30);
            future=field("Ocultar elementos futuros","checkbox",timelineOptions.future);
            undated=field("Ocultar items sin fechas","checkbox",timelineOptions.hideUndated);
            smooth=field("Transiciones Suaves","checkbox",timelineOptions.smooth);
            stamp=field("Incluir etiqueta de Fecha","checkbox",true);
        }
        const compass=field("Incluir brújula","checkbox",true), annotations=field("Incluir etiquetas","checkbox",true);
        const direct=typeof window.showSaveFilePicker==="function"?field("Guardar directamente en un archivo","checkbox",false):null;
        const meters=document.createElement("progress"), summary=document.createElement("p");
        meters.hidden=summary.hidden=true;
        meters.setAttribute("aria-label","Progreso de generación del video");
        summary.className="hint";
        body.append(meters,summary);
        const generate=button("Generar video",async()=>{
            if(busy)return;
            const current=timelineOptions?null:workingViews();
            if(current&&!current.length)throw new Error("Guardá al menos una vista.");
            if(timelineOptions&&(!Number.isFinite(start.valueAsNumber)||!(end.valueAsNumber>=start.valueAsNumber)))throw new Error("Revisá el intervalo de fechas.");
            const fps=Math.round(Math.max(10,Math.min(60,+fpsInput.value||24))),
                w=2*Math.round(Math.max(320,Math.min(1920,+width.value||800))/2), h=2*Math.round(Math.max(240,Math.min(1080,+height.value||600))/2);
            recording=new AbortController();lastVideo=null;busy=true;generate.disabled=true;cancel.hidden=false;
            let started=performance.now();
            let latest, timer;
            const formatTime=seconds=>seconds<60?`0 min y ${Math.floor(seconds)} seg`:
                `${Math.floor(seconds/3600)} hs y ${Math.floor(seconds/60)%60} min`;
            const updateProgress=(finished=false)=>{
                const elapsed=Math.max(.01,(performance.now()-started)/1000), frame=latest?.frame??0;
                if(latest){meters.max=latest.total;meters.value=frame;}
                const rate=new Intl.NumberFormat("es-AR",{maximumFractionDigits:2}).format(frame*60/elapsed);
                const remaining=frame&&latest?.total?formatTime(elapsed*(latest.total/frame-1)):"Calculando";
                summary.textContent=`${frame}${latest?` / ${latest.total}`:""} fotogramas · ${formatTime(elapsed)} transcurridos · ${rate} fotogramas/min${finished?"":` · Tiempo restante ${remaining}`}`;
                if(finished&&latest?.sceneOmissions)summary.textContent+=" · El modelo contiene referencias de geometría que no se pudieron reconstruir.";
            };
            const progress=info=>{
                if(typeof info==="string"){message(info);return;}
                latest=info;
                if(info.encodeMs!=null)lastVideo={...info,elapsedMs:performance.now()-started};
            };
            try {
                const extension=format.value.startsWith("hevc")?"mp4":format.value;
                const fileName=`PlantaMinima-${timelineOptions?"avance":"recorrido"}.${extension}`;
                const destination=direct?.checked?await window.showSaveFilePicker({suggestedName:fileName,
                    types:[{description:"Video",accept:{[extension==="avi"?"video/x-msvideo":`video/${extension}`]:[`.${extension}`]}}]}):null;
                recording.signal.throwIfAborted();
                started=performance.now();
                meters.hidden=summary.hidden=false;meters.removeAttribute("value");
                message("Preparando video…");updateProgress();
                timer=setInterval(updateProgress,1000);
                const view=timelineOptions?await capture("Avance temporal",Math.max(1,Math.min(3600,+duration.value||30)),0):null;
                const time=timelineOptions?{...timelineOptions,start:start.valueAsNumber,end:end.valueAsNumber,
                    stamp:stamp.checked,future:future.checked,undated:undated.checked?timelineOptions.undatedIds():null,smooth:smooth.checked}:null;
                const result=await host.video(view?[view]:await Promise.all(current.map(hydrate)),
                    {fps,w,h,format:format.value,quality:quality.value,compass:compass.checked,labels:annotations.checked,timeline:time,destination},recording.signal,progress);
                if(result)downloadReview(result,fileName);
                updateProgress(true);generate.hidden=true;accept.hidden=false;message("Video generado.");
            } catch(error){
                if(error.name!=="AbortError")throw error;
                updateProgress(true);message("Exportación cancelada.");
            } finally {clearInterval(timer);busy=false;recording=null;generate.disabled=false;cancel.hidden=true;}
        });
        const cancel=button("Cancelar",()=>recording?.abort());cancel.hidden=true;
        const accept=button("Aceptar",()=>dialog.close());accept.hidden=true;
        body.append(generate,cancel,accept);
    }

    function video(){videoSettings("Guardar video del recorrido");}
    let timelineOptions=null, timelineFrame=0, temporalDate;
    function timeline() {
        if(get("reviewTitle").textContent==="Avance temporal")clearTimeline();
        screen("Avance temporal",true);
        const file=field("Cronograma de Excel","file","");file.accept=".xlsx,.xml,.csv,.tsv";
        const controls=document.createElement("div"), slider=document.createElement("input"), date=document.createElement("output"), speed=document.createElement("select");
        const scale=document.createElement("div");scale.className="timeline-scale";
        controls.className="timeline-controls";slider.type="range";slider.disabled=true;slider.setAttribute("aria-label","Fecha de avance");
        date.setAttribute("aria-live","off");speed.setAttribute("aria-label","Velocidad de reproducción");
        for(let n=1;n<=128;n*=2)speed.add(new Option(n+"×",n));
        const playButton=button("Reproducir",()=>{
            if(timelineTimer){stopTimeline();return;}
            if(!timelineOptions)return;
            if(+slider.value>=+slider.max){slider.value=slider.min;applyDate(false);}
            timelineTimer=setInterval(()=>{
                slider.value=Math.min(+slider.max,+slider.value+Number(speed.value)*reviewDay);
                applyDate(true);if(+slider.value>=+slider.max)stopTimeline();
            },300);
            labelIcon(playButton,"stop","Detener");
        });
        playButton.disabled=true;labelIcon(playButton,"play","Reproducir");
        const stopTimeline=()=>{clearInterval(timelineTimer);timelineTimer=0;labelIcon(playButton,"play","Reproducir");};
        controls.append(playButton,speed,slider,date,scale);body.append(controls);
        const future=field("Ocultar elementos futuros","checkbox",false), undated=field("Ocultar items sin fechas","checkbox",false), smooth=field("Transiciones Suaves","checkbox",false);
        const state=()=>{
            if(timelineOptions){
                timelineOptions.future=future.checked;timelineOptions.hideUndated=undated.checked;timelineOptions.smooth=smooth.checked;
            }
        };
        function applyDate(animate){
            if(!timelineOptions)return;
            state();
            const flags={...timelineOptions,undated:undated.checked?timelineOptions.undatedIds():null,eye:host.eye()};
            const at=+slider.value, previous=temporalDate??at, begin=performance.now();
            date.textContent=reviewDateText(at);temporalDate=at;
            if(animate&&timelineOptions.rendered&&timelineOptions.events.epoch(at)===timelineOptions.events.epoch(previous))return;
            const pass=timelinePass(timelineOptions.tasks,flags,timelineOptions.events,previous,at,animate&&smooth.checked);
            timelineOptions.rendered=true;
            cancelAnimationFrame(timelineFrame);timelineFrame=0;
            const render=now=>{
                if(!timelineOptions)return;
                const mix=pass.animated?Math.min(1,(now-begin)/(timelineFadeSeconds*1000)):1;
                const snapshot=pass.at(mix);
                temporal=snapshot.colors;timelineHide=snapshot.hidden;styles();
                if(mix<1)timelineFrame=requestAnimationFrame(render);
            };
            render(begin);
        }
        slider.addEventListener("input",()=>applyDate(true));for(const input of [future,undated,smooth])input.onchange=()=>applyDate(false);
        let serial=0;
        file.onchange=async()=>{
            if(!file.files.length)return;
            const ticket=++serial;stopTimeline();
            try {
                const rules=timelineRules(await workbookRows(file.files[0]));
                const result=await host.query({rules},message), tasks=new Map();
                if(ticket!==serial||!dialog.open||!body.contains(file))return;
                for(const [id,rule] of result.matches) {
                    const task=rules[rule], before=tasks.get(id);
                    tasks.set(id,before?{start:Math.min(before.start,task.start),end:Math.max(before.end,task.end)}:task);
                }
                if(!tasks.size)throw new Error("Ninguna fila coincide con los atributos de la maqueta.");
                const geometry=await host.timelineGeometry([...tasks.keys()].slice(0,timelineGeometryLimit));
                if(ticket!==serial||!dialog.open||!body.contains(file))return;
                let start=Infinity,end=-Infinity;
                for(const rule of rules){start=Math.min(start,rule.start);end=Math.max(end,rule.end);}
                let missing;
                timelineOptions={tasks,start,end,geometry,events:createTimelineEvents(tasks),undatedIds(){
                    if(missing)return missing;
                    missing=new Set();const objects=host.objectCount();
                    for(let i=0;i<objects;i++)if(!tasks.has(i))missing.add(i);
                    return missing;
                }};
                slider.min=start;slider.max=end;slider.step=reviewDay;slider.value=start;slider.disabled=false;playButton.disabled=false;
                scale.replaceChildren(...Array.from({length:5},(_,i)=>{
                    const mark=document.createElement("span");mark.textContent=reviewDateText(start+(end-start)*i/4,true);return mark;
                }).filter((mark,i,all)=>!i||mark.textContent!==all[i-1].textContent));
                temporalDate=null;applyDate(false);
                message(result.errors?`${result.errors} grupos de atributos con errores de lectura`:"");
            }catch(error){if(ticket===serial&&body.contains(file))message(error.message);}
        };
    }
    function timelineVideo(){
        if(!timelineOptions){timeline();message("Cargá el cronograma antes de generar el video.");return;}
        videoSettings("Guardar video del avance temporal",timelineOptions);
    }
    function quantities() {
        screen("Listados y cantidades");
        const groups=host.attributeFields(), selectionOptions=[...new Set(groups.flatMap(([,names])=>names))];
        const filter=document.createElement("select"), filterRow=document.createElement("label"), query=document.createElement("input");
        filter.setAttribute("aria-label","Atributo requerido");query.type="search";query.placeholder="Texto que contiene";query.setAttribute("aria-label",query.placeholder);
        filter.add(new Option("Cualquier atributo",""));for(const name of selectionOptions)filter.add(new Option(name,name));
        filterRow.append("Debe tener el atributo",filter,query);body.append(filterRow);
        query.disabled=true;filter.onchange=()=>{query.disabled=!filter.value;};
        const intro=document.createElement("p"), list=document.createElement("div"), checks=new Map();
        intro.textContent="Marque los atributos que desee mostrar como resultado";list.className="quantity-columns";
        for(const [group,names] of groups){
            if(group==="Otros")continue;
            const category=document.createElement("details"), heading=document.createElement("summary");
            category.open=group==="Favoritos";heading.textContent=group;category.append(heading);
            for(const name of names){
                const row=document.createElement("label"), check=document.createElement("input");
                check.type="checkbox";checks.set(name,check);row.append(check,name);category.append(row);
            }
            list.append(category);
        }
        body.append(intro,list);
        const selection=field("Aplicar sobre selección actual","checkbox",false);
        body.append(button("Calcular",async()=>{
            const fields=[...checks].filter(([,check])=>check.checked).map(([name])=>name);
            if(!fields.length)throw new Error("Marcá al menos un atributo.");
            if(selection.checked&&!host.selected().length)throw new Error("Seleccioná al menos un objeto.");
            const result=await host.query({fields,selected:selection.checked?host.selected():null,filter:filter.value?{field:filter.value,value:query.value}:null},message);
            if(!body.contains(list))return;
            const header=[...fields,"Cantidad"], rows=result.rows.sort((a,b)=>String(a[0]).localeCompare(String(b[0]),"es"));
            screen("Resultado de cantidades");message(`${rows.length} filas${rows.length>1000?" · Se muestran las primeras 1000":""}${result.errors?` · ${result.errors} errores de lectura`:""}`);
            const scroll=document.createElement("div"), table=document.createElement("table"), actions=document.createElement("div");
            scroll.className="review-list";scroll.append(table);
            for (const [i,row] of [header,...rows.slice(0,1000)].entries()) {
                const tr=table.insertRow();for(const value of row){const cell=document.createElement(i?"td":"th");cell.textContent=value;tr.append(cell);}
            }
            const data=[header,...rows], copy=async()=>{
                const tsv=data.map(row=>row.map(value=>/["\t\r\n]/.test(String(value))?'"'+String(value).replaceAll('"','""')+'"':value).join("\t")).join("\r\n");
                const markup="<table>"+data.map(row=>"<tr>"+row.map(value=>"<td>"+String(value).replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"})[c])+"</td>").join("")+"</tr>").join("")+"</table>";
                await navigator.clipboard.write([new ClipboardItem({"text/plain":new Blob([tsv],{type:"text/plain"}),"text/html":new Blob([markup],{type:"text/html"})})]);
            };
            const save=()=>downloadReview(makeQuantityWorkbook(data),"PlantaMinima-cantidades.xlsx");
            actions.append(button("Copiar Tabla",copy),button("Exportar a Excel",save));
            actions.hidden=true;actions.className="attribute-menu";actions.setAttribute("aria-label","Acciones de la tabla");
            table.addEventListener("contextmenu",event=>{
                event.preventDefault();actions.hidden=false;
                actions.style.left=Math.max(4,Math.min(event.clientX,innerWidth-actions.offsetWidth-4))+"px";
                actions.style.top=Math.max(4,Math.min(event.clientY,innerHeight-actions.offsetHeight-4))+"px";
                actions.firstElementChild.focus();
            });
            actions.addEventListener("click",()=>{actions.hidden=true;});
            actions.addEventListener("focusout",event=>{if(!actions.contains(event.relatedTarget))actions.hidden=true;});
            actions.addEventListener("keydown",event=>{if(event.key==="Escape"){actions.hidden=true;event.stopPropagation();}});
            body.append(scroll,actions,button("Copiar Tabla",copy),button("Exportar a Excel",save));
        }));
    }
    function points() {
        if(lineCache)return lineCache;
        lineCache=tourLines?.slice()??measures.flatMap(({a,b})=>measurementSegments(a,b));
        if(clip&&clipEditing&&dialog.open)lineCache.push(...boxSegments(clip,[81,164,235]));
        if(selectionBox&&!tourLines)lineCache.push(...boxSegments(selectionBox,[240,33,40],4));
        if(!tourWindows)for(const label of data.labels)if(label.visible&&(label.leader??data.format.leader))lineCache.push({a:label.point,b:label.point.map((value,i)=>value+(i===2?data.format.length:0)),color:[238,184,95]});
        return lineCache;
    }
    function overlays(project) {
        const editingClip=clip&&clipEditing&&dialog.open;
        if(!editingClip&&!measures.length&&!data.labels.length&&!measureStart&&!overlay.hasChildNodes())return;
        if(dragFace)return;
        overlay.replaceChildren();
        if(editingClip)for(let side=0;side<6;side++){
            const axis=side%3, center=[0,1,2].map(i=>(clip[i]+clip[i+3])*.5);
            center[axis]=clip[side];
            const pos=project(center,true);
            if(!pos)continue;
            const element=document.createElement("button");
            element.type="button";element.className="cut-face";element.title=`${["X","Y","Z"][axis]} ${side<3?"mínima":"máxima"}`;
            element.setAttribute("aria-label",element.title);element.style.left=pos[0]+"px";element.style.top=pos[1]+"px";
            element.onpointerdown=event=>{
                event.preventDefault();element.setPointerCapture(event.pointerId);
                const reference=center.slice();reference[axis]+=1;
                const probe=project(reference,true), baseline=clip[side];
                let dx=probe?probe[0]-pos[0]:0,dy=probe?probe[1]-pos[1]:-10;
                if(dx*dx+dy*dy<1){dx=0;dy=-10;}
                dragFace={element,x:event.clientX,y:event.clientY};
                element.onpointermove=move=>{
                    if(!dragFace)return;
                    const delta=((move.clientX-dragFace.x)*dx+(move.clientY-dragFace.y)*dy)/(dx*dx+dy*dy);
                    const value=baseline+delta;clip=clip.slice();clip[side]=side<3?Math.min(value,clip[axis+3]):Math.max(value,clip[axis]);
                    host.clip(clip,false);lineCache=null;host.redraw();
                };
                element.onpointerup=element.onpointercancel=element.onlostpointercapture=()=>{
                    if(dragFace?.element!==element)return;
                    dragFace=null;host.clip(clip);changed();
                };
            };
            overlay.append(element);
        }
        const occupied=[];
        const put=(point,text,format=data.format,throughGeometry=false,alpha=1,measurement=false)=>{
            const position=project(point,throughGeometry);if(!position)return;
            const label=document.createElement("span");label.className="model-label";label.textContent=text;
            Object.assign(label.style,{left:position[0]+"px",top:position[1]+"px",fontSize:format.size+"px",color:format.color,background:format.background,opacity:alpha});overlay.append(label);
            if(measurement){
                const half=text.length*3.8+6,height=22,left=position[0]-half,right=position[0]+half;
                let bottom=position[1];
                for(const previous of occupied){
                    if(left<previous.right&&right>previous.left&&bottom-height<previous.bottom&&bottom>previous.top)bottom=previous.top-3;
                }
                if(bottom!==position[1])label.style.top=Math.max(height,bottom)+"px";
                occupied.push({left,right,top:bottom-height,bottom});
            }
        };
        for(const {a,b} of measures)for(const label of measurementLabels(a,b,host.settings()))put(label.point,label.text,label.format,true,1,true);
        if(tourWindows){
            const item=closestTourLabel(tourWindows,host.eye(),project);
            if(item){
                put(item.point,item.label.text,item.format,true,item.alpha);
                if(item.format.leader){
                    const line=document.createElement("span"), dx=item.caption[0]-item.anchor[0],dy=item.caption[1]-item.anchor[1];
                    line.className="tour-leader";Object.assign(line.style,{left:item.anchor[0]+"px",top:item.anchor[1]+"px",
                        width:Math.hypot(dx,dy)+"px",transform:"rotate("+Math.atan2(dy,dx)+"rad)",opacity:item.alpha});overlay.prepend(line);
                }
            }
        }else for(const item of data.labels)if(item.visible&&project(item.point))put(item.point.map((v,i)=>v+((item.leader??data.format.leader)&&i===2?data.format.length:0)),item.text);
        if(measureStart)put(measureStart,"Primer punto");
    }
    function stop(){
        const playing=!!tourWindows;
        tourWindows=tourLines=null;lineCache=null;playSerial++;
        if(transition)cancelAnimationFrame(transition);
        transition=0;recording?.abort();
        if(playing){host.endPreview?.();host.redraw();}
    }
    labelIcon(get("reviewClose"),"x","Cerrar");get("reviewClose").onclick=()=>dialog.close();
    function clearTimeline(){
        clearInterval(timelineTimer);timelineTimer=0;cancelAnimationFrame(timelineFrame);timelineFrame=0;timelineOptions=null;temporalDate=null;host.cancelQuery();temporal=new Map();timelineHide=new Set();styles();
    }
    dialog.addEventListener("close",()=>{
        if(dialog.open)return;
        finishClipEditing();
        if(get("reviewTitle").textContent==="Avance temporal")clearTimeline();
    });
    initialize(null);
    return {initialize,capture,prepare,adopt,importNative,mode:()=>mode,consume,points,overlays,
        setSelectionBox: value=>{selectionBox=value;lineCache=null;}, cancel:()=>{mode=measureStart=null;host.target(false);changed();},
        clipUI:cutting,measure:measurement,paint:painting,labelAdd:()=>arm("label"),labelList:labels,labelStyle,saveView,views,tours,play,video,stop,
        timeline,timelineVideo,quantities,neutral:()=>neutralCustom,format:()=>data.format, status:()=>({clip,measures:measures.length,labels:data.labels.length,views:workingViews().length,tours:data.tours.length,activeTour:data.activeTour,playing:!!transition,
            painted:paints.size,styled:styling.size,temporal:temporal.size,recording:busy,lastVideo}) };
}

function reviewStyleTransition(from,to){
    const changed=[],styles=new Map(from),hidden=new Set();
    function fade(a,b){
        const next=[...(a??b)];
        next[4]=1;next[5]=a?1:0;changed.push({a,b,next});
        return next;
    }
    for(const id of new Set([...from.keys(),...to.keys()])){
        const a=from.get(id),b=to.get(id);
        if(a&&b&&a.every((value,i)=>value===b[i]))continue;
        if(a?.[9]||b?.[9]){
            const aspects=new Set([...(a?.[9]??[[""]]).map(row=>row[0]),...(b?.[9]??[[""]]).map(row=>row[0])]);
            const materials=[];
            for(const aspect of aspects){
                const before=materialForAspect(a,aspect,aspect), after=materialForAspect(b,aspect,aspect);
                if(before||after)materials.push([aspect,fade(before,after)]);
            }
            materials.sort((a,b)=>Number(a[0]==="")-Number(b[0]===""));
            styles.set(id,aspectStyleRows(materials));
        }else styles.set(id,fade(a,b));
    }
    if(!changed.length)return null;
    return {hidden,at(t){
        const x=t*t*(3-2*t);
        for(const {a,b,next} of changed){
            if(a&&b){
                for(let i=0;i<3;i++)next[i]=a[i]+(b[i]-a[i])*x;
                next[3]=x<.5?a[3]:b[3];
                next[8]=x<.5?a[8]:b[8];
                next[4]=(a[4]??1)+((b[4]??1)-(a[4]??1))*x;
            }else next[5]=a?1-x:x;
        }
        return styles;
    }};
}

function reviewClipEnvelope(a,b){
    if(!a||!b)return null;
    return a.map((value,i)=>i<3?Math.min(value,b[i]):Math.max(value,b[i]));
}
function equalReviewClip(a,b){
    return a===b||!!(a&&b&&a.every((value,i)=>value===b[i]));
}
function savedReviewLines(view){
    const lines=(view.measures??[]).flatMap(({a,b})=>measurementSegments(a,b));
    if(view.selectionBounds&&(!view.appearance?.selectionMode||view.appearance.selectionMode==="box")){
        lines.push(...boxSegments(view.selectionBounds,[240,33,40],4));
    }
    return lines;
}
function reviewLineTransition(from,to){
    const a=from.lines??savedReviewLines(from), b=to.lines??savedReviewLines(to);
    const common=[],outgoing=[],key=line=>JSON.stringify([line.a,line.b,line.color,line.width]);
    const incoming=new Map(b.map(line=>[key(line),line]));
    for(const line of a)(incoming.delete(key(line))?common:outgoing).push(line);
    if(!outgoing.length&&!incoming.size)return ()=>common;
    const next=[...incoming.values()];
    return mix=>common.concat(outgoing.map(line=>({...line,alpha:1-mix})),next.map(line=>({...line,alpha:mix})));
}
function reviewVisibilityChanges(from,to){
    const state=view=>({
        hidden:view.hide??new Set(view.hidden??[]),
        only:view.only??(view.isolated?new Set(view.isolated):null),
        parts:view.partMask??view.partVisibility??null
    });
    const a=state(from), b=state(to);
    const sameSet=(x,y)=>x===y||!!(x&&y&&x.size===y.size&&[...x].every(id=>y.has(id)));
    const sameParts=(x,y)=>x===y||!!(x&&y&&x.defaultVisible===y.defaultVisible&&x.exceptions.size===y.exceptions.size&&
        [...x.exceptions].every(([id,parts])=>sameSet(parts,y.exceptions.get(id))));
    if(sameSet(a.hidden,b.hidden)&&sameSet(a.only,b.only)&&sameParts(a.parts,b.parts))return null;
    return {from:a,to:b,hidden:new Set([...a.hidden].filter(id=>b.hidden.has(id))),
        only:a.only&&b.only?new Set([...a.only,...b.only]):null};
}
function interpolateReview(a,b,t,eased=true) {
    const x=eased?t*t*t*(10+t*(-15+t*6)):t, yawDelta=normalizeYaw(b.angles.yaw-a.angles.yaw);
    const angles={yaw:normalizeYaw(a.angles.yaw+yawDelta*x),pitch:a.angles.pitch+(b.angles.pitch-a.angles.pitch)*x};
    const af=a.appearance?.fov??60,bf=b.appearance?.fov??af;
    const distance=view=>cameraDistance(view.camera,view===a?af:bf,view.camera.width,view.camera.height);
    const eye=view=>{const direction=cameraAxes(view.angles).eye, range=distance(view);return viewTarget(view.camera).map((v,i)=>v+direction[i]*range);};
    const ae=eye(a), be=eye(b), d=Math.exp((1-x)*Math.log(distance(a))+x*Math.log(distance(b))), direction=cameraAxes(angles).eye;
    const at=ae.map((v,i)=>v+(be[i]-v)*x-direction[i]*d);
    const fov=af+(bf-af)*x;
    const camera={...withViewTarget(a.camera,at),span:d*2*a.camera.width/a.camera.height*Math.tan(fov*Math.PI/360)};
    const aLight=a.appearance?.ambient??60,bLight=b.appearance?.ambient??aLight;
    const clip=a.clip&&b.clip?a.clip.map((value,i)=>value+(b.clip[i]-value)*x):x<.5?a.clip:b.clip;
    const transitionCoverage=equalReviewClip(a.clip,b.clip)?a.clip??null:reviewClipEnvelope(a.clip,b.clip);
    return {...a,camera,angles,clip,transitionCoverage,transitionMix:x,appearance:{...a.appearance,fov,ambient:aLight+(bLight-aLight)*x}};
}
