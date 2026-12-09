const nativeSearchFields = ["Name", "Description", "Tag", "Pipeline", "Suppot_Assembly", "Task", "ComodityCode", "PipeRun", "Spool"];

const lightModes = ["natural","fixed","camera"];
const ambientLevels = [40,60,80,100];

const selectionColors = {
    red: [1, .15, .15],
    yellow: [1, .9, .06],
    fuchsia: [1, .04, .77]
};

function createPreferences(defaults, onChange, onStatus, shared) {
    const storageKey = "planta-minima-web.v1";
    const backgrounds = new Set(["original", "dark", "light", "sky", "clouds"]);
    const lenses = new Set([30, 45, 60, 75]);
    const compasses = new Set(["cube", "needle", "ring", "arrow"]);
    const tabs = new Set(["Search", "Attributes", "Options"]);
    const hexColor = value => typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
    const baseNavigation = defaults.navigation || { orbit: .25, pan: .5, look: .75, zoom: 1 };
    function validate(raw) {
        if (!raw || raw.version !== 1 || !Array.isArray(raw.routes) || raw.routes.length > 1000 ||
            !backgrounds.has(raw.background) || !lenses.has(raw.fov) || !hexColor(raw.groundColor) ||
            typeof raw.ground !== "boolean" || typeof raw.transparency !== "boolean") throw new Error("Configuración de Planta Mínima no válida.");
        const routes = raw.routes.map(route => {
            if (typeof route?.name !== "string" || typeof route.path !== "string" || !route.name.trim() || !route.path.trim() ||
                route.name.length > 100 || route.path.length > 2048 || /[\x00-\x1f]/.test(route.name + route.path)) {
                throw new Error("Hay una ruta guardada con datos no válidos.");
            }
            return { name: route.name.trim(), path: route.path.trim() };
        });
        const navigation = {};
        for (const key of ["orbit", "pan", "look", "zoom"]) {
            const value = raw.navigation?.[key] ?? baseNavigation[key];
            if (!Number.isFinite(value) || value < .25 || value > 3) throw new Error("Sensibilidad de navegación no válida.");
            navigation[key] = value;
        }
        const minimum=typeof raw.minimumPixels==="string"&&raw.minimumPixels.trim()?Number(raw.minimumPixels):raw.minimumPixels;
        return { version: 1, background: raw.background, fov: raw.fov, ground: raw.ground,
            groundColor: raw.groundColor, transparency: raw.transparency, routes, navigation,
            compass: compasses.has(raw.compass) ? raw.compass : "cube", selectionMode: Object.hasOwn(selectionColors, raw.selectionMode) ? raw.selectionMode : "box",
            searchFields: Array.isArray(raw.searchFields) ? [...new Set(raw.searchFields.filter(x => typeof x === "string" && x.trim() && x.length <= 100).map(x => x.trim()))].slice(0,64) : [...nativeSearchFields],
            measureUnit: ["m","mm","in","ft"].includes(raw.measureUnit) ? raw.measureUnit : "m",
            measurePrecision: [2,3,6].includes(raw.measurePrecision) ? raw.measurePrecision : 3,
            textureMode:["normal","height","blueprint","gray"].includes(raw.textureMode)?raw.textureMode:"normal",
            lighting:lightModes.includes(raw.lighting)?raw.lighting:"camera",
            ambient:raw.lighting==="flat"?100:ambientLevels.includes(raw.ambient)?raw.ambient:60,
            contours:!!raw.contours, minimumPixels:Number.isFinite(minimum)?Math.max(0,Math.min(64,Math.round(minimum))):20,
            selectByPart:!!raw.selectByPart, avoidCollisions:raw.avoidCollisions===true, openView:raw.openView==="last"?"last":"home",
            aspectMode:["all","named","physical"].includes(raw.aspectMode)?raw.aspectMode:"physical",
            aspects:raw.aspects&&typeof raw.aspects==="object"&&!Array.isArray(raw.aspects)?raw.aspects:{},
            attributeCategories:raw.attributeCategories&&typeof raw.attributeCategories==="object"&&!Array.isArray(raw.attributeCategories)?raw.attributeCategories:{},
            attributeGroups:Object.fromEntries(Object.entries(raw.attributeGroups??{}).filter(([id,name])=>
                /^\d{1,6}$/.test(id)&&name&&typeof name==="string"&&name.length<=256&&!/[\x00-\x1f]/.test(name)).slice(0,64)),
            controlsVisible: raw.controlsVisible !== false, controlTab: tabs.has(raw.controlTab) ? raw.controlTab : "Search" };
    }

    let current = validate(defaults), linked = null, writes = Promise.resolve();
    let localAvailable = true, savedRevision=0;
    try {
        const local = localStorage.getItem(storageKey);
        if (local) current = validate(JSON.parse(local));
    } catch { /* Recover the packaged preferences. */ }

    let database;
    function openDatabase() {
        if (database) return database;
        database = new Promise((resolve, reject) => {
            const request = indexedDB.open("PlantaMinimaWeb", 1);
            request.onupgradeneeded = () => request.result.createObjectStore("handles");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        return database;
    }

    async function handle(key, value = undefined) {
        try {
            const db = await openDatabase();
            return await new Promise((resolve, reject) => {
                const write = value !== undefined;
                const transaction = db.transaction("handles", write ? "readwrite" : "readonly");
                const box = transaction.objectStore("handles");
                const request = write ? box.put(value, key) : box.get(key);
                transaction.oncomplete = () => resolve(request.result);
                transaction.onabort = () => reject(transaction.error);
            });
        } catch { return null; }
    }

    function sync(value) {
        current = value;
        try { localStorage.setItem(storageKey, JSON.stringify(value)); }
        catch { localAvailable = false; }
        onChange(value);
    }

    function serialized() { return JSON.stringify(current, null, 2) + "\n"; }

    function save(patch) {
        sync(validate({ ...current, ...patch }));
        savedRevision++;
        const file = linked, data = serialized();
        if (!file) {
            if(shared){writes=writes.then(()=>shared("PUT",data)).catch(()=>onStatus("Guardado en este navegador. La carpeta local no está disponible."));return;}
            onStatus(localAvailable ? "Preferencias guardadas en este navegador." : "Guardá una copia para conservar las preferencias.");
            return;
        }
        writes = writes.then(async () => {
            if (linked !== file) return;
            if (await file.queryPermission({ mode: "readwrite" }) !== "granted") {
                onStatus("Volvé a vincular el archivo para permitir su actualización.");
                return;
            }
            const stream = await file.createWritable();
            try { await stream.write(data); await stream.close(); }
            catch (error) { await stream.abort().catch(() => {}); throw error; }
            onStatus(`Guardado en ${file.name}.`);
        }).catch(error => onStatus(`No se pudo guardar el archivo. ${error.message}`));
    }

    async function read(file) {
        if (file.size > 2 * 1024 * 1024) throw new Error("El archivo de configuración supera 2 MiB.");
        return validate(JSON.parse((await file.text()).replace(/^\uFEFF/, "")));
    }

    async function restore() {
        const revision=savedRevision;
        linked = await handle("config");
        if (!linked){
            if(shared)try{const saved=await shared("GET");if(revision===savedRevision)sync(validate(saved));}catch{}
            return;
        }
        try {
            if (await linked.queryPermission({ mode: "read" }) === "granted") {
                sync(await read(await linked.getFile()));
                onStatus(`Configuración vinculada a ${linked.name}.`);
            }
        } catch (error) { onStatus(`No se pudo recuperar el archivo. ${error.message}`); }
    }

    async function link() {
        try {
            const [file] = await window.showOpenFilePicker({ id: "planta-minima-web-config", multiple: false,
                types: [{ description: "Configuración JSON", accept: { "application/json": [".json"] } }] });
            const permission = await file.requestPermission({ mode: "readwrite" });
            const imported = await read(await file.getFile());
            linked = permission === "granted" ? file : null;
            sync(imported);
            await handle("config", linked);
            onStatus(linked ? `Configuración vinculada a ${file.name}.` : "Se importaron las preferencias en el navegador.");
        } catch (error) { if (error.name !== "AbortError") onStatus(error.message); }
    }

    async function importFile(file) {
        try {
            const next = await read(file);
            linked = null;
            await handle("config", null);
            sync(next);
            if(shared)await shared("PUT",serialized());
            onStatus("Preferencias importadas.");
        } catch (error) { onStatus(error.message); }
    }

    function download() {
        const url = URL.createObjectURL(new Blob([serialized()], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "configuracion.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    return { get current() { return current; }, save, restore, link, importFile, download,
        routeHandle: route => handle("route:" + route.path.toLowerCase()) };
}
