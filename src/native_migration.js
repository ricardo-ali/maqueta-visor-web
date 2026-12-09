const nativeQuotedField=String.raw`"((?:[^"\\]|\\.)*)"`;
const unquoteNative=value=>value.replace(/\\(.)/g,"$1");

function nativeBookmarkRows(text) {
    const [header,...lines]=text.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
    if(header!=="MVMODELS1"||lines.length>1000)throw new Error("Lista original de maquetas no válida.");
    const row=new RegExp("^"+nativeQuotedField+" "+nativeQuotedField+"$");
    return lines.map(line=>{
        const match=row.exec(line);
        if(!match)throw new Error("Hay una ruta original mal formada.");
        const [name,path]=match.slice(1).map(unquoteNative);
        if(!name.trim()||name.length>100||path.length>2048||! /^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+)/i.test(path)||
            /[\x00-\x1f]/.test(name+path))throw new Error("Hay una ruta original no admitida.");
        return {name:name.trim(),path};
    });
}

function nativeCategoryRows(text) {
    const raw=text.replace(/^\uFEFF/,"").trimEnd();
    const [header,...lines]=raw.split(/\r?\n/);
    if(!/^MVATTRPREF[12]$/.test(header)||lines.length>40100)throw new Error("Configuración original de atributos no válida.");
    const groups=new Map(), assignments=new Map(), search=new Map(nativeSearchFields.map(name=>[name.toLowerCase(),name]));
    const row=new RegExp("^([CGNS]) (\\d{1,7}) "+nativeQuotedField+"$");
    for(const line of lines){
        const match=row.exec(line);
        if(!match)throw new Error("Hay una fila de atributos original mal formada.");
        const [,kind,id,value]=match, name=unquoteNative(value), normalized=name.toLowerCase();
        if(!name.trim()||/[\x00-\x1f]/.test(name))throw new Error("Nombre de atributo o categoría no válido.");
        if(kind==="G")groups.set(+id,name);
        if(kind==="C")assignments.set(normalized,+id);
        if(kind==="S"){if(id==="1")search.set(normalized,name);else if(id==="0")search.delete(normalized);}
    }
    if(groups.size>64||search.size>64)throw new Error("La configuración de atributos supera los límites del visor.");
    return {attributeGroups:Object.fromEntries(groups),attributeCategories:Object.fromEntries(assignments),searchFields:[...search.values()]};
}

function nativeTourReferences(bytes){
    const reader=nativeTourReader(bytes);
    if(reader.text(16)!=="PMTOURS1")throw new Error("Formato original de recorridos no reconocido.");
    const model=reader.text(16384);
    reader.text(128);
    const tours=Array.from({length:reader.count(128,12)},()=>{
        reader.text(128);
        const name=reader.text(1024);
        const views=Array.from({length:reader.count(128,4)},()=>reader.text(256).toLowerCase());
        return {name,views};
    });
    if(!reader.done())throw new Error("Datos adicionales en el catálogo de recorridos.");
    return {model,tours};
}

async function prepareNativeMigration(files,modelOpen,modelPath,storeBinary=false){
    const plan={routes:[],settings:null,views:[],tours:[],notes:[],format:null,exclusions:[],blobs:new Map()};
    const nativeModels=new Set(), viewByFile=new Map();
    const sourceKey=path=>path.replace(/[/\\]+$/,"").replaceAll("/","\\").toLowerCase();
    let tourCatalog;
    const limit=storeBinary?128:24;
    if(!files.length||files.length>260||files.some(file=>file.size>24*1024*1024)||files.reduce((bytes,file)=>bytes+file.size,0)>limit*1024*1024){
        throw new Error("Elegí hasta 260 archivos, con un máximo de 24 MiB por archivo y "+limit+" MiB en total.");
    }
    for(const file of files){
        const name=file.name.toLowerCase();
        if(name==="models.txt"){plan.routes.push(...nativeBookmarkRows(await file.text()));continue;}
        if(name==="attributes.txt"){plan.settings=nativeCategoryRows(await file.text());continue;}
        if(!modelOpen)throw new Error("Abrí la maqueta a la que pertenecen las vistas y los datos de revisión.");
        if(/\.xlsx?$|\.xml$/.test(name)){plan.tours.push(await importReviewTour(file));continue;}
        if(name==="excluded.txt"){
            const [magic,quoted,count,...uids]=(await file.text()).trimEnd().split(/\r?\n/);
            const model=new RegExp("^"+nativeQuotedField+"$").exec(quoted);
            if(magic!=="MVEXCLUDE1"||!model||!Number.isInteger(+count)||+count!==uids.length||uids.some(uid=>!tourUid.test(uid))){
                throw new Error("Lista original de exclusiones no válida.");
            }
            if(!modelPath)throw new Error("Abrí la maqueta por su ruta para comprobar el origen de las exclusiones.");
            nativeModels.add(unquoteNative(model[1]));plan.exclusions.push(...uids);continue;
        }
        const bytes=new Uint8Array(await file.arrayBuffer());
        if(name.endsWith(".pmview")){
            if(viewByFile.has(name))throw new Error("Hay dos archivos de vista con el mismo nombre.");
            const state=readNativeState(bytes);
            nativeModels.add(state.model);
            if(storeBinary){
                const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
                const nativeRef=Array.from(digest,byte=>byte.toString(16).padStart(2,"0")).join("");
                plan.blobs.set(nativeRef,file);
                viewByFile.set(name,{name:state.name,nativeRef,hold:2,transition:3});
            }else viewByFile.set(name,portableNativeFile(bytes,state));
        }else if(name.endsWith(".pmnotes")){
            const notes=readNativeNotes(bytes);
            nativeModels.add(notes.model);plan.notes.push(...notes.labels);plan.format=notes.format;
        }else if(name.endsWith(".pmtours")){
            if(tourCatalog)throw new Error("Elegí un solo catálogo original de recorridos.");
            tourCatalog=nativeTourReferences(bytes);
            nativeModels.add(tourCatalog.model);
        }else throw new Error("Archivo original no reconocido: "+file.name);
    }
    if(nativeModels.size>1)throw new Error("Los archivos originales pertenecen a distintas maquetas.");
    for(const model of nativeModels){
        if(modelPath&&model.startsWith("source:")){
            const from=sourceKey(model.slice(7)), to=sourceKey(modelPath);
            if(from!==to&&from!==to+"\\data"&&from+"\\data"!==to)throw new Error("La ruta original de revisión difiere de la maqueta abierta.");
        }
    }
    const used=new Set();
    for(const tour of tourCatalog?.tours??[]){
        const views=tour.views.map(name=>{
            const view=viewByFile.get(name);
            if(!view)throw new Error("Agregá la vista "+name+" que usa el recorrido "+tour.name+".");
            used.add(name);
            return view;
        });
        plan.tours.push({name:tour.name,views});
    }
    plan.views=[...viewByFile].filter(([name])=>!used.has(name)).map(([,view])=>view);
    return plan;
}

function portableNativeFile(bytes,state=readNativeState(bytes)){
    const chunks=[];
    for(let at=0;at<bytes.length;at+=9000)chunks.push(btoa(String.fromCharCode(...bytes.subarray(at,at+9000))));
    return portableNativeView(state,[null,null,state.name,...nativeAxes(state.point),state.yaw,state.pitch,
        state.distance,state.focus,state.half,state.projection],chunks);
}
