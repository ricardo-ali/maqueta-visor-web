param(
    [string]$Model,
    [string]$ModelFolder,
    [uri]$ViewerUrl,
    [string]$Uid,
    [switch]$RequireProcedural,
    [switch]$RequireRefinement,
    [switch]$RequireBackground,
    [switch]$RequireNavigationReuse,
    [switch]$RequireCloseDetail,
    [switch]$SkipGestureTests,
    [switch]$RequireMigration,
    [switch]$RequireReview,
    [switch]$RequireNativeStyles,
    [string]$StyleWorkbook,
    [switch]$RequireAttributeMenu,
    [switch]$RequireMigrationParity,
    [switch]$RequireCompassAlignment,
    [switch]$RequireWalkRifle,
    [switch]$RequireViewportControls,
    [switch]$RequireContextRecovery,
    [switch]$RequireSessionLifetime,
    [switch]$OpeningBenchmark,
    [switch]$BenchmarkAttributes,
    [switch]$BenchmarkDetail,
    [string]$NavigationRoute,
    [switch]$RequireCatalogCache,
    [switch]$WaitCatalogPublication,
    [switch]$RequirePreparedVideo,
    [switch]$BenchmarkHevc,
    [string]$RefreshFixtureIndex,
    [string]$RefreshFixtureNode,
    [string[]]$EquipmentUid,
    [int]$AttributeTimeout = 420,
    [string]$Screenshot,
    [string]$Chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
)
$ErrorActionPreference = 'Stop'
$page = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../PlantaMinima.html')).Path
$pageUrl = ([Uri]::new($page)).AbsoluteUri
if ($ViewerUrl) {
    if ($ViewerUrl.Scheme -ne 'http' -or $ViewerUrl.Host -cne '127.0.0.1' -or $ViewerUrl.Fragment -cnotmatch '^#[a-f0-9]{32}$') {
        throw 'La prueba necesita la dirección de una sesión local del visor.'
    }
    $pageUrl = $ViewerUrl.AbsoluteUri
}
$profile = Join-Path ([IO.Path]::GetTempPath()) ('PlantaMinima-Web-' + [Guid]::NewGuid().ToString('N'))
$process = Start-Process -FilePath $Chrome -ArgumentList @(
    '--headless=new', "--user-data-dir=`"$profile`"", '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', 'about:blank'
) -WindowStyle Hidden -PassThru
$socket = [Net.WebSockets.ClientWebSocket]::new()
$commandId = 0

function Invoke-Cdp([string]$Method, [hashtable]$Parameters = @{}, [int]$TimeoutMs = 20000) {
    $script:commandId++
    $id = $script:commandId
    $body = @{ id = $id; method = $Method; params = $Parameters } | ConvertTo-Json -Depth 8 -Compress
    $data = [Text.Encoding]::UTF8.GetBytes($body)
    $buffer = [byte[]]::new(65536)
    $timeout = [Threading.CancellationTokenSource]::new($TimeoutMs)
    try {
        $socket.SendAsync([ArraySegment[byte]]::new($data), [Net.WebSockets.WebSocketMessageType]::Text,
            $true, $timeout.Token).GetAwaiter().GetResult() | Out-Null
        for (;;) {
            $message = [IO.MemoryStream]::new()
            try {
                do {
                    $receive = $socket.ReceiveAsync([ArraySegment[byte]]::new($buffer), $timeout.Token).GetAwaiter().GetResult()
                    if ($receive.MessageType -eq 'Close') { throw 'Chrome cerró el canal de prueba.' }
                    $message.Write($buffer, 0, $receive.Count)
                } until ($receive.EndOfMessage)
                $answer = [Text.Encoding]::UTF8.GetString($message.ToArray()) | ConvertFrom-Json
            } finally { $message.Dispose() }
            if ($answer.id -ne $id) { continue }
            if ($answer.error) { throw $answer.error.message }
            return $answer.result
        }
    } catch { throw "$Method falló: $($_.Exception.Message)" }
    finally { $timeout.Dispose() }
}

function Read-Js([string]$Expression) {
    $answer = Invoke-Cdp 'Runtime.evaluate' @{ expression=$Expression; returnByValue=$true; awaitPromise=$true }
    if ($answer.exceptionDetails) {
        $errorText = if ($answer.result.description) { $answer.result.description } else { $answer.exceptionDetails.text }
        throw $errorText
    }
    return $answer.result.value
}

function Wait-Viewer([int]$Seconds, [string]$Condition) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        $state = Read-Js 'window.plantaMinimaStatus'
        if ($state.error) { throw $state.error }
        $routeError = Read-Js 'document.querySelector("#modelsDialog")?.open && document.querySelector("#routeHint")?.textContent.startsWith("No se pudo abrir") && document.querySelector("#routeHint").textContent'
        if ($routeError) { throw $routeError }
        if ((Read-Js $Condition) -eq $true) { return (Read-Js 'window.plantaMinimaStatus') }
        Start-Sleep -Milliseconds 250
    } while ($watch.Elapsed.TotalSeconds -lt $Seconds)
    $review = Read-Js '({ title: document.querySelector("#reviewTitle")?.textContent, status: document.querySelector("#reviewStatus")?.textContent })'
    throw ('Estado de visor inesperado. Condición: ' + $Condition + '. Revisión: ' + ($review | ConvertTo-Json -Compress) + '. Visor: ' + ($state | ConvertTo-Json -Compress -Depth 5))
}

function Set-Input([string]$Selector, [string]$Path) {
    $document = Invoke-Cdp 'DOM.getDocument'
    $control = Invoke-Cdp 'DOM.querySelector' @{nodeId=$document.root.nodeId;selector=$Selector}
    if (!$control.nodeId) { throw "Falta el selector $Selector" }
    $timeout = if ($Selector -eq '#folder') { 180000 } else { 20000 }
    Invoke-Cdp 'DOM.setFileInputFiles' @{nodeId=$control.nodeId;files=@($Path)} $timeout | Out-Null
}

function Move-ModelPointer([string]$Button, [int]$Mask, [int]$Modifiers) {
    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=876;y=450;button=$Button;buttons=$Mask;clickCount=1;modifiers=$Modifiers} | Out-Null
    $hold = Read-Js 'document.querySelector("#meshView").classList.contains("dragging")'
    if (!$hold) { throw 'El visor no recibió el inicio del arrastre de prueba.' }
    $before = Read-Js 'JSON.stringify(window.plantaMinimaStatus.camera)'
    $targetX = 926
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        $targetX = 926 + $attempt
        Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseMoved';x=$targetX;y=468;buttons=$Mask;modifiers=$Modifiers} | Out-Null
        Start-Sleep -Milliseconds 100
        if ((Read-Js 'JSON.stringify(window.plantaMinimaStatus.camera)') -ne $before) { break }
    }
    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=$targetX;y=468;button=$Button;buttons=0;clickCount=1;modifiers=$Modifiers} | Out-Null
}

function Open-ModelList {
    Read-Js 'document.querySelector("#toolbar [data-action=model]").click(); document.querySelector("#toolPopup [data-action=models]").click()' | Out-Null
}

try {
    $portFile = Join-Path $profile 'DevToolsActivePort'
    $port = ''
    for ($i = 0; $i -lt 100; $i++) {
        if ($process.HasExited) { throw 'Chrome terminó antes de iniciar la prueba.' }
        $port = [string](Get-Content -LiteralPath $portFile -TotalCount 1 -ErrorAction SilentlyContinue)
        if ($port -match '^\d{1,5}$') { break }
        Start-Sleep -Milliseconds 100
    }
    if ($port -notmatch '^\d{1,5}$') { throw 'Puerto local de Chrome inválido.' }
    $reply = Invoke-WebRequest "http://127.0.0.1:$port/json/list" -TimeoutSec 10 -UseBasicParsing
    $tabs = $reply.Content | ConvertFrom-Json
    $tab = $tabs | Where-Object { $_.type -ceq 'page' } | Select-Object -First 1
    if (!$tab.webSocketDebuggerUrl) { throw 'Chrome no anunció una pestaña de pruebas.' }
    $endpoint = [uri]$tab.webSocketDebuggerUrl
    if (!$endpoint.IsLoopback -or $endpoint.Scheme -ne 'ws') { throw 'Canal de prueba fuera del equipo local.' }
    $socket.ConnectAsync($endpoint, [Threading.CancellationToken]::None).GetAwaiter().GetResult() | Out-Null
    Invoke-Cdp 'Emulation.setDeviceMetricsOverride' @{width=1440;height=900;deviceScaleFactor=1;mobile=$false} | Out-Null
    Invoke-Cdp 'Page.navigate' @{url=$pageUrl} | Out-Null
    Wait-Viewer 12 'window.plantaMinimaStatus?.viewport.width > 500 && window.plantaMinimaStatus?.logo !== null' | Out-Null
    if (!(Read-Js '/^Planta Minima - Versi.n: \d+\.\d+\.\d+/.test(document.querySelector("#startupTitle").textContent) && !document.querySelector("#startupTitle").hidden')) {
        throw 'Falta la version en la pantalla inicial.'
    }
    $logoAngle = Read-Js 'window.plantaMinimaStatus.logo'
    Start-Sleep -Milliseconds 300
    if ($logoAngle -eq (Read-Js 'window.plantaMinimaStatus.logo')) { throw 'El logo inicial no giró.' }
    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=420;y=440;button='left';buttons=1;clickCount=1} | Out-Null
    $beforeDrag=Read-Js 'plantaMinimaStatus.logo'
    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseMoved';x=515;y=475;buttons=1} | Out-Null
    $dragged=Read-Js 'plantaMinimaStatus.logo'
    Start-Sleep -Milliseconds 110
    if([Math]::Abs($dragged-$beforeDrag) -lt .4 -or (Read-Js 'plantaMinimaStatus.logo') -ne $dragged){throw 'El logo no responde al arrastre.'}
    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=515;y=475;button='left';buttons=0;clickCount=1} | Out-Null
    Start-Sleep -Milliseconds 140
    $resume=Read-Js 'plantaMinimaStatus.logo'
    if($resume -eq $dragged -or [Math]::Abs($resume-$dragged) -gt .35){throw 'El logo no retoma el giro desde la orientación dejada.'}
    'PASS giro manual del logo y reanudación desde esa orientación'
    $layout = Read-Js @'
(() => {
    const rail = document.querySelector("#toolbar");
    const list = [...rail.querySelectorAll("button")].map(b => b.dataset.action);
    const rect = document.querySelector("#mapSpace").getBoundingClientRect();
    const panel = document.querySelector("#controlPanel");
    const toggle = rail.querySelector('[data-action="panel"]');
    const tabs = [...panel.querySelectorAll('[role="tab"]')].map(b=>b.textContent);
    const aligned = Math.abs(rail.getBoundingClientRect().right - panel.getBoundingClientRect().left) < .5;
    const visibleIcon = toggle.querySelector("path").getAttribute("d");
    toggle.click();
    const toggles = panel.hidden && document.querySelector("#mapSpace").getBoundingClientRect().width === rect.width &&
        visibleIcon === "M15 4v16m-7-11 3 3-3 3" && toggle.querySelector("path").getAttribute("d") === "M15 4v16m-4-11-3 3 3 3";
    toggle.click();
    const guide = document.querySelector("#openGuide").getBoundingClientRect(), openButton = rail.querySelector('[data-action="model"]');
    const button = openButton.getBoundingClientRect();
    const arrowAligned = guide.width >= 48 && guide.right <= button.left && Math.abs((guide.top + guide.bottom - button.top - button.bottom) / 2) < 2;
    openButton.click();
    document.querySelector('#toolPopup [data-action=models]').click();
    const routes = document.querySelectorAll("#bookmarks tr").length;
    const listed = document.querySelector("#modelsDialog").open;
    const rowsAligned = [...document.querySelectorAll("#bookmarks tr")].every(row => {
        const actions = [...row.querySelectorAll("button")];
        return !row.cells[0].querySelector("button") && actions.length === 3 && actions[0].dataset.action === "openRoute" &&
            actions.every(button => button.getBoundingClientRect().top === actions[0].getBoundingClientRect().top);
    });
    const footer = [...document.querySelectorAll("#modelsDialog > .dialog-actions button:not([hidden])")].map(b => b.id).join(",");
    document.querySelector("#closeModels").click();
    rail.querySelector('[data-action="zoom"]').click();
    return { list, routes, listed, rowsAligned, footer, tabs, aligned, toggles, arrowAligned, zoom: document.querySelectorAll("#toolPopup button").length,
        width:rect.width, height:rect.height, right:rail.getBoundingClientRect().right,
        hasOldUi:/Simulador de carga|Cobertura simulada|Geometría 3D de la zona/.test(document.body.innerText) };
})()
'@
    $expectedFooter = if($ViewerUrl){ 'addModel' }else{ 'openModelFolder,addModel' }
    if (!$layout.listed -or !$layout.rowsAligned -or $layout.footer -cne $expectedFooter -or
        $layout.list[0] -ne 'panel' -or $layout.list[1] -ne 'model' -or $layout.list -contains 'models' -or
        !$layout.aligned -or !$layout.arrowAligned -or !$layout.toggles -or ($layout.tabs -join ',') -cne 'Buscar,Atributos,Opciones' -or
        $layout.zoom -ne 6 -or $layout.width -le 500 -or $layout.height -ne 900 -or $layout.right -ge 1440 -or $layout.hasOldUi) {
        throw 'La vista o la barra de iconos no coincide con la interfaz pedida.'
    }
    'PASS logo giratorio, barra, panel acoplado, tabs y listado de maquetas'
    if(!$ViewerUrl){
        Open-ModelList
        $manual=Read-Js @'
(async()=>{
    const open=document.querySelector("#openModelFolder"), input=document.querySelector("#folder");
    const dialog=document.querySelector("#modelsDialog"), picker=window.showDirectoryPicker;
    try{
        let readOnly=false, fallback=false;
        window.showDirectoryPicker=async options=>{readOnly=options.mode==="read";throw new DOMException("","AbortError");};
        open.click();
        await Promise.resolve();
        if(!readOnly||!dialog.open||!document.querySelector("#routeHint").hidden)return false;
        window.showDirectoryPicker=undefined;
        input.addEventListener("click",event=>{event.preventDefault();fallback=true;},{once:true});
        open.click();
        return fallback;
    }finally{window.showDirectoryPicker=picker;dialog.close();}
})()
'@
        if(!$manual){throw 'La apertura manual no solicita acceso de lectura a una carpeta.'}
        'PASS apertura manual de carpeta sin lector local'
    }
    $order=Read-Js @'
(() => {
    const groups=[...document.querySelectorAll("#panelOptions .options > fieldset")];
    const controls=group=>[...group.querySelectorAll("select,input")].map(node=>node.id).join();
    const general=groups[4], update=document.querySelector("#checkUpdate");
    return groups.map(group=>group.querySelector("legend").textContent).join()==="Geometría visible,Vista,Selección,Medición,General"&&
        controls(groups[1])==="openView,transparency,contours,compass,background,ground,groundColor,textureMode,lighting,ambient,minimumPixels,fov"&&
        controls(groups[2])==="selectionMode,selectByPart,wheelGain"&&controls(groups[3])==="measureUnit,measurePrecision"&&
        document.querySelector("#selectionMode").parentElement.firstChild.textContent==="Seleccionado"&&
        document.querySelector("#fov").parentElement.firstChild.textContent==="Perspectiva"&&document.querySelector("#linkConfig").textContent==="Abrir Configuración"&&
        [...general.querySelectorAll("button")].at(-1)===update&&update.textContent==="Buscar Actualización"&&
        !general.hidden&&document.querySelector("#modelMaintenance").hidden;
})()
'@
    if(!$order){throw 'El orden o los nombres de Opciones cambiaron.'}
    'PASS orden y nombres de Opciones'
    $appearance = Read-Js @'
(() => {
    const mode=document.querySelector("#selectionMode");
    const initial=mode.value==="box" && [...mode.options].map(o=>o.value).join() === "box,red,yellow,fuchsia";
    const optionalUid=!document.querySelector("#searchField")&&document.querySelector("#searchConfig")&&[...document.querySelector("#filterFields").options].find(o=>o.value==="UID").disabled;
    const canvas=document.createElement("canvas"), sample=document.createElement("canvas");sample.width=sample.height=160;
    const draw=createMeshRenderer(canvas,()=>{},()=>{}), ctx=sample.getContext("2d");
    const viewport={width:160,height:160,ratio:1};
    const camera={x:0,y:0,z:0,span:8,width:160,height:160}, angles={yaw:0,pitch:0};
    const settings={fov:60,background:"dark",ground:false,transparency:false};
    draw.begin([0,0,0]);
    const surface={vertices:Float32Array.of(-2,0,-2,2,0,-2,2,0,2,-2,0,2),
        colors:Uint8Array.of(70,100,120,255,70,100,120,255,70,100,120,255,70,100,120,255),
        indices:Uint32Array.of(0,1,2,0,2,3),opaque:6,partEnds:Uint32Array.of(6),objectIds:Uint32Array.of(1),partIds:Uint32Array.of(1)};
    draw.add(surface,false,false,101);
    draw.publish();
    draw.select(new Set([1]));
    const center=style=>{draw.selectionStyle(style);draw.draw(camera,angles,viewport,settings,0,Infinity,100,[],true);
        ctx.drawImage(canvas,0,0);return Array.from(ctx.getImageData(80,80,1,1).data);};
    const red=center("red"),yellow=center("yellow"),fuchsia=center("fuchsia");
    const another={...surface,vertices:surface.vertices.map((v,i)=>i%3===0?v+4.2:v),objectIds:Uint32Array.of(2)};
    draw.add(another,false,false,103);
    const pixel=x=>Array.from(ctx.getImageData(x,80,1,1).data);
    const pixels=()=>{center("fuchsia");return [pixel(80),pixel(15)];};
    const before=pixels();
    draw.select(new Set([2]));
    const afterPick=pixels();
    draw.select(new Set());
    const afterClear=pixels();
    const tint=point=>point[0]>180&&point[2]>115;
    const selectionChanges=tint(before[0])&&!tint(before[1])&&!tint(afterPick[0])&&tint(afterPick[1])&&
        JSON.stringify(afterClear)===JSON.stringify([afterPick[0],before[1]]);
    draw.clear();
    draw.add(surface,false,false,101);
    const wire={a:[-2,1,0],b:[2,1,0],color:[240,33,40],width:4};
    const rows=()=>{ctx.drawImage(canvas,0,0);let count=0;for(let y=73;y<=87;y++){const [r,g,b]=ctx.getImageData(80,y,1,1).data;if(r>210&&g<55&&b<60)count++;}return count;};
    draw.selectionStyle("box");draw.draw(camera,angles,viewport,settings,0,Infinity,100,[wire],true);
    const thick=rows();
    draw.draw(camera,angles,viewport,settings,0,Infinity,100,[{...wire,a:[-2,-1,0],b:[2,-1,0]}],true);
    const hidden=rows();
    draw.begin([0,0,0]);
    const upgrade={...surface,colors:Uint8Array.of(5,245,5,255,5,245,5,255,5,245,5,255,5,245,5,255)};
    const early=draw.add(upgrade,true,true,102) && center("box")[1] > 175;
    draw.publish();
    const after=centre=>centre[1]>175&&centre[0]<25;
    const retained=after(center("box"));
    draw.begin([0,0,0],true);
    const reused=draw.residency().batches.join()==="102" && after(center("box"));
    draw.clear();
    return {initial,optionalUid,red,yellow,fuchsia,thick,hidden,early,retained,reused,selectionChanges,
        selectionPixels:selectionChanges?undefined:[before,afterPick,afterClear]};
})()
'@
    if (!$appearance.initial -or !$appearance.optionalUid -or !$appearance.early -or !$appearance.retained -or !$appearance.reused -or !$appearance.selectionChanges -or $appearance.thick -lt 3 -or $appearance.hidden -ne 0 -or
        $appearance.red[0] -lt 130 -or $appearance.red[1] -gt 45 -or $appearance.yellow[1] -lt 120 -or $appearance.fuchsia[2] -lt 115) {
        throw ('Resaltado inesperado. ' + ($appearance | ConvertTo-Json -Compress))
    }
    'PASS modos de color, recuadro de 4 px con profundidad y UID optativo'
    if ($Screenshot -and !$ModelFolder) {
        Read-Js 'document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}))' | Out-Null
        $capture = Invoke-Cdp 'Page.captureScreenshot' @{format='png'}
        [IO.File]::WriteAllBytes([IO.Path]::GetFullPath($Screenshot), [Convert]::FromBase64String($capture.data))
    }
    Read-Js 'window.beforeReload=true; document.querySelector("#background").value="sky"; document.querySelector("#background").dispatchEvent(new Event("change"))' | Out-Null
    Invoke-Cdp 'Page.reload' | Out-Null
    Wait-Viewer 12 '!window.beforeReload && window.plantaMinimaStatus?.viewport.width > 500 && document.querySelector("#background").value === "sky"' | Out-Null
    Read-Js 'document.querySelector("#background").value="clouds"; document.querySelector("#background").dispatchEvent(new Event("change"))' | Out-Null
    'PASS preferencias conservadas al reabrir el HTML'
    $downloads = Join-Path $profile 'settings-test'
    New-Item -ItemType Directory -Path $downloads | Out-Null
    Invoke-Cdp 'Browser.setDownloadBehavior' @{behavior='allow';downloadPath=$downloads} | Out-Null
    Read-Js 'document.querySelector("#tabOptions").click(); document.querySelector("#saveConfig").click()' | Out-Null
    $export = Join-Path $downloads 'configuracion.json'
    for ($i = 0; $i -lt 40 -and !(Test-Path -LiteralPath $export); $i++) { Start-Sleep -Milliseconds 100 }
    $config = Get-Content -LiteralPath $export -Encoding UTF8 -Raw | ConvertFrom-Json
    if ($config.version -ne 1 -or $config.background -ne 'clouds' -or $config.routes.Count -ne $layout.routes) {
        throw 'El archivo exportado no conservó las preferencias y rutas.'
    }
    $config.fov = 45
    $edited=Join-Path $downloads 'preferencias-editadas.json'
    [IO.File]::WriteAllText($edited, ($config | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
    Set-Input '#configFile' $edited
    Wait-Viewer 12 'document.querySelector("#fov").value === "45"' | Out-Null
    Read-Js 'const fov = document.querySelector("#fov"); fov.value = "60"; fov.dispatchEvent(new Event("change")); document.querySelector("#tabSearch").click()' | Out-Null
    'PASS exportación e importación de configuracion.json'

    $weather = Read-Js @'
(async () => {
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:fixed;left:-500px;top:0;width:320px;height:180px";
    document.body.append(canvas);
    const renderer = createMeshRenderer(canvas, () => {}, () => {});
    const gl = canvas.getContext("webgl2");
    const viewport = {width:320,height:180,ratio:1};
    const camera = {x:100,y:200,z:10,span:900};
    const options = {...defaultWebPreferences,ground:false,background:"sky"};
    async function pixels(cam, pitch, look = options) {
        renderer.draw(cam, {yaw:.55,pitch}, viewport, look, 0);
        await new Promise(requestAnimationFrame);
        const bytes = new Uint8Array(320*180*4);
        gl.readPixels(0, 0, 320, 180, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
    }
    const solid = await pixels(camera, -.2);
    const ground = await pixels(camera, .82, {...options,ground:true});
    const cloudy = {...options,background:"clouds"};
    let cloudyMoved = 0;
    for (let i=0; i<8 && cloudyMoved<100; i++) {
        const a = await pixels(camera, -.2, cloudy);
        const b = await pixels({...camera,x:camera.x+1500,y:camera.y-700}, -.2, cloudy);
        cloudyMoved = a.reduce((sum,v,index)=>sum+Number(v!==b[index]),0);
        if (cloudyMoved<100) await new Promise(resolve => setTimeout(resolve, 300));
    }
    canvas.remove();
    return {sky:[...solid.slice(0,3)], ground:[...ground.slice(0,3)], cloudyMoved, error:gl.getError()};
})()
'@
    if (($weather.sky -join ',') -ne '135,206,235' -or ($weather.ground -join ',') -ne '165,139,88' -or
        $weather.cloudyMoved -lt 100 -or $weather.error -ne 0) {
        throw ('El cielo o el suelo no respondió a la cámara. ' + ($weather | ConvertTo-Json -Compress))
    }
    'PASS celeste, color del suelo y paralaje del cielo nuboso'
    if($StyleWorkbook){
        Read-Js 'window.styleProbe=document.createElement("input");styleProbe.type="file";styleProbe.id="styleProbe";document.body.append(styleProbe)' | Out-Null
        Set-Input '#styleProbe' $StyleWorkbook
        $profile=Read-Js @'
(async()=>{
    const {rules,first}=await readSpreadsheetStyles(styleProbe.files[0]);
    styleProbe.remove();
    return {rules:rules.length,native:first,patterns:rules.filter(rule=>rule.style[3]>0).length,
        hasWildcard:rules.some(rule=>rule.clauses.some(([,value])=>value.includes("*")))};
})()
'@
        if(!$profile.native -or $profile.rules -lt 1 -or $profile.patterns -lt 1 -or !$profile.hasWildcard){throw 'No se leyeron los estilos y patrones originales.'}
        "PASS workbook original · $($profile.rules) reglas, $($profile.patterns) patrones"
    }
    if($RequireMigrationParity){
        $parity=Invoke-Cdp 'Runtime.evaluate' @{awaitPromise=$true;returnByValue=$true;expression=@'
(async()=>{
    const verify=(ok,text)=>{if(!ok)throw Error(text);};
    const labels=measurementLabels([0,0,0],[3,4,12],{measureUnit:"m",measurePrecision:2});
    verify(labels.map(l=>l.text).join("|")==="Distancia 13.00 m|X 3.00 m|Y 4.00 m|Z 12.00 m","Rótulos por componente");
    verify(new Set(labels.map(l=>l.format.background)).size===4&&labels[0].format.color==="#000000","Contraste");
    verify(timelineSnapshot(new Map([[3,{start:0,end:reviewDay}]]),{future:true},0,-reviewDay,.5).colors.get(3)[4]===.5,"Fundido temporal");
    verify(reviewDateText(Date.UTC(2026,11,5))==="05-dic-26"&&Number.isNaN(dateValue("31/02/2026")),"Fechas");
    const work=makeQuantityWorkbook([["Tag","Cantidad"],["=UT-01",2],["Línea\nB",3]]);
    verify(JSON.stringify(await workbookRows(work))===JSON.stringify([["Tag","Cantidad"],["=UT-01","2"],["Línea\nB","3"]]),"XLSX");
    const uid="00000001-0000-4000-8000-000000000007", filter={join:"AND",children:[{field:"Tag",op:"Igual",value:"A"}]};
    const view={name:"Vista",selection:[uid],selectionParts:[[uid,[7]]],labels:[{visible:true,point:[1,2,3],uid,text:"A\nB"}],clip:[0,1,2,3,4,5],appearance:{textureMode:"height",fov:60},filter};
    const native=packNativeView(view,"test",{camera:{x:10,y:20,z:30},angles:{yaw:.13,pitch:.24},distance:42,half:24},[[uid,7,20,2]],[]);
    const saved=readNativeState(native);
    verify(saved.point.join()==="10,20,30"&&saved.clip.join()==="0,1,2,3,4,5"&&saved.picks[0].join()===uid+",7,20,2"&&saved.labels[0].text==="A\nB"&&saved.filter.children[0].value==="A","Vista nativa");
    const imported=readNativeTour([nativeTourColumns,["Ruta",1,"Vista",10,30,20,.13,.24,42,42,24,0,"v1"]],[["ID","Bloque","Datos"],["v1",1,btoa(String.fromCharCode(...native))]]);
    verify(imported.views[0].camera.z===30&&imported.views[0].selectionParts[0][1][0]===7,"Recorrido original");
    const original=imported.views[0], edited=structuredClone(original);
    edited.camera.x+=3;edited.name="Vista modificada";edited.hold=4.25;edited.transition=.75;
    const round=await importReviewTour(await buildNativeReviewTour("Ruta revisada",[edited],async()=>[],[]));
    const recovered=round.views[0];
    verify(round.name==="Ruta revisada"&&recovered.name===edited.name&&recovered.camera.x===edited.camera.x&&
        recovered.selectionParts[0][1][0]===7&&recovered.labels[0].text==="A\nB"&&recovered.clip.join()===edited.clip.join()&&
        JSON.stringify(recovered.appearance)===JSON.stringify(edited.appearance)&&recovered.filter.children[0].value==="A"&&
        recovered.hold===4.25&&recovered.transition===.75,"Ida y vuelta con Excel XML nativo");
    const nativeStyles=spreadsheetStyleRules([
        ["Color","Condition","Aspect","GroupName","Pattern","PatternSize"],
        ["#FFFFFF80","Task=Piping&Name=Vessel*","Physical","","patrones\\grava.png",2.5],
        ["#AA5500","Name=Vessel*","","","",""],["#006600","Name=Vessel*","","","",""]
    ]);
    const styleMatcher=compileSpreadsheetStyles(nativeStyles.rules,nativeStyles.first);
    verify(styleMatcher.match({task:"piping",name:"vessel-01"}).join()==="0,1"&&
        styleMatcher.match({task:"cableway",name:"vessel-01"}).join()==="1"&&styleMatcher.match({name:"other"})===null,
        "Perfil original con AND, comodines y primera coincidencia");
    const originalStyle=aspectStyleRows([["physical",nativeStyles.rules[0].style],["",nativeStyles.rules[1].style]]);
    const styledView={...view,styling:[[uid,originalStyle]]};
    const patternRound=packNativeView(styledView,"test",{camera:{x:10,y:20,z:30},angles:{yaw:.13,pitch:.24},distance:42,half:24},
        [[uid,7,20,2],[uid,8,20,5]],["Physical","Operation"],new Map([[2,"Physical"],[5,"Operation"]]));
    const material=readNativeState(patternRound).styling[0][1];
    const fg=materialForAspect(material,"physical",2), bg=materialForAspect(material,"operation",5);
    verify(fg[3]===1&&fg[8]===2.5&&fg[4]===128/255&&bg[3]===0&&bg[0]===170/255,"Patrón original por aspecto y opacidad");
    const tasks=new Map([[1,{start:0,end:reviewDay}],[2,{start:0,end:reviewDay}]]),
        geometry=new Map([[1,[0,0,0,4,1,1,true]],[2,[10,0,0,11,1,1,false]]]);
    const flags={future:true,geometry,eye:[-2,0,0]}, order=timelineOrder(tasks,-reviewDay,0,geometry,flags.eye);
    const staggered=timelineSnapshot(tasks,flags,0,-reviewDay,.14,order);
    verify(staggered.hidden.has(2)&&staggered.colors.get(1)?.[6]?.join()==="0,2,1","Aparición escalonada y frente sobre la tubería");
    geometry.get(1)[7]=[[7,{first:[0,0,0],end:[4,0,0],u:[1,0,0],length:4}]];
    geometry.get(2)[6]=true;
    geometry.get(2)[7]=[[8,{first:[5,1,0],end:[4,0,0],center:[4,1,0],angle:Math.PI/2,u:[1,0,0],v:[0,1,0]}]];
    const linked=timelineOrder(tasks,-reviewDay,0,geometry,flags.eye);
    const revealed=timelineSnapshot(tasks,flags,0,-reviewDay,.85,linked);
    verify(linked.directions.get(2)===true&&revealed.colors.get(2)[7].get(8).reverse===true,"El avance sigue el codo conectado en el sentido de la línea");
    const events=createTimelineEvents(tasks);
    verify(events.epoch(100)===events.epoch(1000)&&events.between(1000,-reviewDay).size===2,"Fechas indexadas y búsqueda hacia atrás");
    const progressive=timelinePass(tasks,flags,events,-reviewDay,0,true).at(.85);
    verify(progressive.colors.get(2)[7].get(8).reverse===true,"Vista temporal incremental con el mismo trazado");
    const scene=document.createElement("canvas"), probe=createMeshRenderer(scene,()=>{},()=>{}), blit=document.createElement("canvas");
    blit.width=96;blit.height=72;const context=blit.getContext("2d");
    probe.begin([0,0,0]);probe.add({vertices:new Float32Array([-2,0,-2,2,0,-2,0,0,2]),colors:new Uint8Array([200,20,20,255,200,20,20,255,200,20,20,255]),indices:new Uint32Array([0,1,2]),opaque:3,partBounds:new Float32Array([-2,0,-2,2,0,2]),partEnds:new Uint32Array([3]),objectIds:new Uint32Array([0]),partIds:new Uint32Array([7]),aspects:new Uint32Array([2]),parts:1});probe.publish();
    const render=(textureMode="blueprint",extra={},lines)=>{
        probe.draw({x:0,y:0,z:0,width:96,height:72,span:6},{yaw:0,pitch:0},{width:96,height:72,ratio:1},{...defaultWebPreferences,textureMode,ground:textureMode==="height",elevationRange:10,...extra},0,Infinity,100,lines,true);
        context.drawImage(scene,0,0);return context.getImageData(0,0,96,72).data;
    };
    const px=render(), white=(v,i)=>i%4===0&&v>240;
    verify(px[0]<15&&px[2]>70&&px.some(white),"Blueprint con fondo azul y aristas blancas");
    const elevation=render("height"), offset=(x,y)=>(y*96+x)*4;
    verify(elevation[offset(48,36)+1]>240&&elevation[offset(2,69)+1]>240&&
        elevation[offset(48,20)]>elevation[offset(48,54)],"Altura con escala fija y suelo en cero");

    const light=(lighting,ambient,contours=false,lines)=>render("normal",{lighting,ambient,contours},lines);
    const middle=offset(48,36),dark=light("camera",40),bright=light("camera",80),flat=light("flat",40),fixed=light("fixed",40);
    verify(dark[middle]<bright[middle]&&bright[middle]<flat[middle]&&flat[middle]===200&&fixed[middle]!==dark[middle],"Luz fija, de cámara, ambiente y sin sombreado");
    const edges=light("flat",40,true,[{a:[-1,.2,0],b:[1,.2,0],color:[0,255,0],width:3}]);
    const hasOutline=(pixels,color)=>pixels.some((v,i)=>i%4===0&&v===color[0]&&pixels[i+1]===color[1]&&pixels[i+2]===color[2]);
    verify(hasOutline(edges,[136,14,14]),"Contorno rojo en el tono de la superficie");
    for(const [surface,outline] of [[[20,200,20],[14,136,14]],[[20,20,200],[14,14,136]]]){
        probe.setStyles(new Map([[0,[...surface.map(value=>value/255),0]]]));
        verify(hasOutline(light("flat",40,true),outline),"El contorno conserva el tono del estilo");
    }
    probe.setStyles(new Map());
    probe.setStyles(new Map([[0,[200/255,20/255,20/255,0,1,1,[0,0,1]]]]));
    const reveal=light("flat",40);
    verify(reveal[offset(37,36)]!==200&&reveal[offset(59,36)]===200,"El frente revela solo la mitad de la superficie");
    probe.setStyles(new Map([[0,[200/255,20/255,20/255,0,1,1,[0,0,1],
        new Map([[7,{center:[0,0,0],angle:Math.PI,u:[1,0,0],v:[0,0,1],t:.5,reverse:false}]])]]]));
    const angular=light("flat",40);
    verify(angular[offset(43,49)]===200&&angular[offset(43,23)]!==200,"El codo usa un frente angular");
    probe.setStyles(new Map());
    verify(edges.some((v,i)=>i%4===1&&v===255&&edges[i-1]===0&&edges[i+1]===0),"La medición conserva su color sobre el contorno");
    const widget=document.createElement("canvas"), hits=[];
    widget.width=compassWidth;widget.height=compassHeight;
    document.body.append(widget);
    const compass=createCompass(widget,direction=>hits.push(direction)), diagonal=compassViewAngles([1,1,1]), axes=cameraAxes(diagonal);
    const click=([x,y])=>{const rect=widget.getBoundingClientRect();widget.dispatchEvent(new MouseEvent("click",{clientX:rect.left+x*rect.width/compassWidth,clientY:rect.top+y*rect.height/compassHeight}));};
    compass.draw("cube",diagonal,true);
    for(const direction of [[1,1,1],[1,1,0],[0,1,0]])click(compassCubeProject(direction,axes));
    click([2,2]);
    verify(hits.map(d=>d.join(",")).join("|")==="1,1,1|1,1,0|0,1,0","Cara, arista y vértice de la brújula "+JSON.stringify(hits));
    const faceOn=cameraAxes({yaw:0,pitch:0});
    verify(compassCubeHit(...compassCubeProject([1,-1,1],faceOn),faceOn).join(",")==="1,1,1","El control delantero gana en una superposición");
    for(const style of ["needle","ring","arrow"]){compass.draw(style,diagonal,true);click([68,62]);}
    verify(hits.length===6&&hits.slice(3).every(d=>d===null),"Aguja, Anillo y Flecha orientan desde el centro");
    compass.draw("needle",{yaw:0,pitch:Math.PI/2},true);
    const needle=widget.getContext("2d"), red=needle.getImageData(68,92,1,1).data, black=needle.getImageData(68,36,1,1).data;
    verify(red[0]>150&&red[1]<80&&Math.max(...black.slice(0,3))<60&&black[3]===255,"Aguja roja y negra");
    widget.remove();
    probe.aspects(new Set([2]));verify(!render().some(white),"Ocultar aspecto");

    verify(defaultWebPreferences.minimumPixels===20&&document.querySelector("#minimumPixels").value==="20","Umbral inicial de 20 px");
    probe.aspects(null);
    probe.add({vertices:new Float32Array([-.12,1,-.12,.12,1,-.12,0,1,.12]),colors:new Uint8Array([24,240,70,128,24,240,70,128,24,240,70,128]),indices:new Uint32Array([0,1,2]),opaque:0,
        partBounds:new Float32Array([-.12,1,-.12,.12,1,.12]),partEnds:new Uint32Array([3]),objectIds:new Uint32Array([9]),parts:1});
    const ray=viewRay({x:0,y:0,z:0,span:6},{yaw:0,pitch:0},60,{width:96,height:72},48,36);
    const hiddenSmall=render("normal",{lighting:"flat",transparency:true,minimumPixels:20});
    verify(probe.trace(ray,false).id===0&&hiddenSmall[middle]===200,"La pieza pequeña queda fuera del dibujo y del clic");
    const visibleSmall=render("normal",{lighting:"flat",transparency:true,minimumPixels:0});
    const front=probe.trace(ray,false), behind=probe.trace(ray,true);
    verify(front.id===9&&visibleSmall[middle]<200&&Math.abs(ray.origin[1]+front.distance*ray.direction[1]-1)<1e-6,"Punto exacto sobre la superficie visible");
    verify(behind.id===0&&Math.abs(ray.origin[1]+behind.distance*ray.direction[1])<1e-6,"La superficie transparente oculta se ignora");
    const glass=document.createElement("canvas"), layered=createMeshRenderer(glass,()=>{},()=>{});
    layered.begin([0,0,0]);
    layered.add({vertices:Float32Array.of(-2,1,-2,2,1,-2,0,1,2,-2,0,-2,2,0,-2,0,0,2),
        colors:Uint8Array.of(240,0,0,128,240,0,0,128,240,0,0,128,0,0,240,128,0,0,240,128,0,0,240,128),
        indices:Uint32Array.of(0,1,2,3,4,5),opaque:0,partEnds:Uint32Array.of(3,6),
        partBounds:Float32Array.of(-2,1,-2,2,1,2,-2,0,-2,2,0,2),objectIds:Uint32Array.of(0,1),parts:2});
    layered.publish();
    layered.draw({x:0,y:0,z:0,span:6}, {yaw:0,pitch:0},{width:96,height:72,ratio:1},
        {...defaultWebPreferences,textureMode:"normal",lighting:"flat",ground:false,transparency:true,minimumPixels:0},0,Infinity,100,null,true);
    context.drawImage(glass,0,0);
    const pixel=context.getImageData(48,36,1,1).data;
    verify(pixel[0]>pixel[2],"Transparencias intercaladas en un mismo lote");
    layered.clear();
    const testsCanvas=document.createElement("canvas"), occlusion=createMeshRenderer(testsCanvas,()=>{},()=>{});
    occlusion.begin([0,0,0]);
    const opaqueBatches=new Uint32Array(18_000);
    for(let i=0;i<opaqueBatches.length;i++)opaqueBatches[i]=i%3;
    for(const [y,span,color] of [[1,2,200],[0,.3,100],[-1,.3,50]]){
        const bounds=Float32Array.of(-span,y,-span,span,y,span);
        occlusion.add({vertices:Float32Array.of(-span,y,-span,span,y,-span,0,y,span),colors:Uint8Array.of(color,30,30,255,color,30,30,255,color,30,30,255),
            bounds,partBounds:bounds,indices:opaqueBatches,opaque:opaqueBatches.length,partEnds:Uint32Array.of(opaqueBatches.length),objectIds:Uint32Array.of(color),parts:1});
    }
    occlusion.publish();
    const place={x:0,y:0,z:0,span:6}, sizeProbe={width:96,height:72,ratio:1},
        probeOptions={...defaultWebPreferences,ground:false,lighting:"flat",minimumPixels:0,probeOcclusion:true};
    occlusion.draw(place,{yaw:0,pitch:0},sizeProbe,probeOptions,0,Infinity,100,null,true);
    for(let i=0;i<12&&!occlusion.coverage().occludedBatches;i++)await new Promise(resolve=>setTimeout(resolve,35));
    verify(occlusion.coverage().occludedBatches>=2,"Oclusión conservadora de dos lotes detrás de una superficie opaca");
    occlusion.draw(place,{yaw:Math.PI,pitch:0},sizeProbe,probeOptions,0,Infinity,100,null,true);
    verify(occlusion.coverage().occludedBatches===0,"Girar la cámara invalida la oclusión anterior");
    occlusion.clear();
    const input=document.querySelector("#minimumPixels");input.value="37";input.dispatchEvent(new Event("change"));
    verify(JSON.parse(localStorage.getItem("planta-minima-web.v1")).minimumPixels===37,"Guardar el umbral editable");
    input.value="20";input.dispatchEvent(new Event("change"));

    probe.select(new Set([0]));
    probe.emphasize(true);
    const highlighted=render("normal",{lighting:"flat",minimumPixels:0,transparency:false});
    verify(highlighted[middle]===200,"Resaltar conserva opaca la selección");
    probe.select(new Set([99]));
    const ghosted=render("normal",{lighting:"flat",background:"light",minimumPixels:0,transparency:false});
    verify(ghosted[middle]>=207&&ghosted[middle]<=212,"El gris de Resaltar se mezcla al 40% de opacidad");
    probe.emphasize(false);
    verify(render("normal",{lighting:"flat",minimumPixels:0,transparency:false})[middle]===200,"Resaltar restaura la opacidad normal");
    const ortho={x:0,y:0,z:0,span:6,parallel:true}, direction={yaw:0,pitch:0}, size={width:96,height:72};
    const left=viewRay(ortho,direction,60,size,12,36), right=viewRay(ortho,direction,60,size,84,36);
    verify(left.direction.every((v,i)=>v===right.direction[i])&&left.origin[0]!==right.origin[0],"Los rayos ortográficos son paralelos");
    const positions=[0,1].map(y=>projectModelPoint([1,y,0],ortho,direction,size,60));
    verify(positions[0][0]===positions[1][0],"El tamaño ortográfico es independiente de la profundidad");
    const a=new Map([[1,[1,0,0,0]]]),b=new Map([[2,[0,1,0,0]]]), transition=reviewStyleTransition(a,b);
    const half=transition.at(.5);
    verify(half.get(1)[5]===.5&&half.get(2)[5]===.5&&transition.at(.9)===half,"Los colores aparecen y desaparecen sin reconstruir el mapa");
    const history=createMeshRenderer(document.createElement("canvas"),()=>{},()=>{});
    const triangle={vertices:new Float32Array([0,0,0,1,0,0,0,1,0]),colors:Uint8Array.of(1,2,3,255,1,2,3,255,1,2,3,255),
        indices:Uint32Array.of(0,1,2),opaque:3,partBounds:Float32Array.of(0,0,0,1,1,0),
        partEnds:Uint32Array.of(3),objectIds:Uint32Array.of(1),partIds:Uint32Array.of(1),parts:1};
    history.begin([0,0,0]);history.add(triangle,false,false,41);history.publish();
    history.begin([5000,0,0]);history.add(triangle,false,false,42);history.publish();
    verify(history.residency().archived.includes(41),"Se conservan los buffers de la zona anterior");
    verify(history.resumeZone({x:0,y:0,z:0})&&history.residency().batches[0]===41,"Se recuperan los buffers sin volver a subirlos");
    history.clear();
    const cache=createPreparedMeshCache(), database=await cache.open();
    if(database){
        const group={parts:new Map([["x",{id:"x",count:4096,objectId:3,partId:1,color:0xffffffff,aspect:0}]])};
        const content={...triangle,aspects:Uint32Array.of(0),omitted:0}, space={axis:1,origin:[0,0,0]};
        const key=cache.key("test", "lod0nodes/1.bytes","1-a",group,space);
        cache.store(database,key,content);
        group.parts.get("x").objectId=111;
        const reused=await cache.get(cache.key("test","lod0nodes/1.bytes","1-a",group,space),group);
        verify(reused?.indices.join()===content.indices.join()&&reused.objectIds[0]===111&&!await cache.get(cache.key("test","lod0nodes/1.bytes","1-b",group,space)),
            "Geometría preparada por nodo, revisión y origen");
        await cache.clear("test");
    }
    const template={name:"Prueba",camera:{x:0,y:0,z:0,width:96,height:72,span:6},angles:{yaw:0,pitch:0},hold:.1,transition:.1};
    const sequence=Array.from({length:6},(_,i)=>({...template,camera:{...template.camera,x:i/4}}));
    const segments=[], videoWorker=`self.onmessage=({data})=>{
        if(data.type==="open"){postMessage({type:"ready",frame:[-3,-3,3,3],ground:0});return;}
        if(data.type!=="scene")return;
        postMessage({type:"scene-start",origin:[0,0,0]});
        postMessage({type:"scene-batch",batch:{vertices:Float32Array.of(-2,0,-2,2,0,-2,0,0,2),
            colors:Uint8Array.of(230,18,20,255,230,18,20,255,230,18,20,255),indices:Uint32Array.of(0,1,2),
            opaque:3,partBounds:Float32Array.of(-2,0,-2,2,0,2),partEnds:Uint32Array.of(3),objectIds:Uint32Array.of(1),partIds:Uint32Array.of(1)}});
        postMessage({type:"scene-end",parts:1,errors:0});
    }`;
    const longVideo=await recordReviewVideo({views:sequence,options:{w:96,h:72,fps:10,format:"webm",quality:"fast"},
        signal:new AbortController().signal,progress:value=>segments.push(value),file:{},source:{},workerSource:videoWorker});
    verify(longVideo.size>100&&segments.filter(value=>typeof value==="string"&&value.startsWith("Preparando vistas")).length===2&&
        segments.at(-1).frame===11&&segments.at(-1).preparationMs>0,"Exportación de seis vistas en dos tramos con tiempos por etapa");
    let mp4;
    const frameCount=18;
    try{mp4=await createMp4Encoder({width:96,height:72,fps:24,frameCount,quality:"fast"});}
    catch(error){return "PASS rótulos, avance, XLSX, recorrido original y Blueprint; H.264 no disponible: "+error.message;}
    try{
        for(let i=0;i<frameCount;i++){context.fillStyle=i%2?"red":"blue";context.fillRect(i*4,0,90,72);await mp4.encode(blit,i);}
        const file=await mp4.finish(), video=document.createElement("video");
        video.muted=true;video.preload="auto";video.src=URL.createObjectURL(file);
        await new Promise((resolve,reject)=>{video.onloadeddata=resolve;video.onerror=()=>reject(Error("MP4 no legible"));});
        verify(video.videoWidth===96&&Math.abs(video.duration-frameCount/24)<.01,"Decodificación MP4");URL.revokeObjectURL(video.src);
    }finally{mp4.close();}
    return "PASS rótulos, avance, XLSX, recorrido original, Height Map, contorno, iluminación, brújulas, umbral y selección de superficies, y MP4/H.264";
})()
'@}
        if ($parity.exceptionDetails) { throw ($parity.exceptionDetails | ConvertTo-Json -Depth 6 -Compress) }
        $parity.result.value
    }
    if($BenchmarkHevc){
        $codecs=Read-Js @'
(async()=>{
    const result={};
    for(const codec of ["avc1.420028","hvc1.1.6.L93.B0","hvc1.1.6.L120.B0"]){
        const test=await VideoEncoder.isConfigSupported({codec,width:800,height:600,framerate:24,bitrate:3000000})
            .catch(()=>null);
        result[codec]=!!test?.supported;
    }
    const videoCanvas=document.createElement("canvas"), width=800,height=600,fps=24,frameCount=24;
    videoCanvas.width=width;videoCanvas.height=height;
    const draw=videoCanvas.getContext("2d");
    for(const hevc of [false,true]){
        const kind=hevc?"hevc":"h264";
        if(!await mp4Configuration({width,height,fps,quality:"high",hevc}))continue;
        const start=performance.now(), encoder=await createMp4Encoder({width,height,fps,frameCount,quality:"high",hevc});
        try{
            for(let frame=0;frame<frameCount;frame++){
                draw.fillStyle="#80b0d0";draw.fillRect(0,0,width,height);
                draw.fillStyle="#cb422e";draw.fillRect(frame*12,152,175,220);
                await encoder.encode(videoCanvas,frame);
            }
            const file=await encoder.finish(), source=URL.createObjectURL(file), player=document.createElement("video");
            const elapsed=performance.now()-start;
            try{
                const decoded=await new Promise(resolve=>{
                    const alarm=setTimeout(()=>resolve(false),3000);
                    player.onloadeddata=()=>{clearTimeout(alarm);resolve(player.videoWidth===width&&Math.abs(player.duration-1)<.03);};
                    player.onerror=()=>{clearTimeout(alarm);resolve(false);};
                    player.preload="auto";player.src=source;
                });
                result[kind]={bytes:file.size,elapsed,decoded};
            }finally{URL.revokeObjectURL(source);}
        }catch(error){result[kind]={error:error.message};}
        finally{encoder.close();}
    }
    return result;
})()
'@
        $codecs|ConvertTo-Json -Compress
    }

    if ($Model) {
        Set-Input '#file' (Get-Item -LiteralPath $Model).FullName
        $plan = Wait-Viewer 90 'window.plantaMinimaStatus?.visible > 0 && window.plantaMinimaStatus?.state === "ready"'
        'PASS lectura y vista en planta de índice real'
        $plan.index | Format-List
    }
    if ($ModelFolder) {
        $directory = (Get-Item -LiteralPath $ModelFolder).FullName
        if ($ViewerUrl) {
            $directoryJson = ConvertTo-Json -InputObject $directory -Compress
            Invoke-Cdp 'Page.setInterceptFileChooserDialog' @{enabled=$true} | Out-Null
            $openRoute = @"
(() => {
    window.showDirectoryPicker = () => { throw new Error('Unexpected folder picker'); };
    const route = [...document.querySelectorAll('#bookmarks tr')].find(row => row.cells[1].textContent === $directoryJson);
    if (!route) return false;
    window.openingSamples=[];
    const start=performance.now(), limits=[2000,5000,10000,15000];
    const monitor=setInterval(()=>{
        const state=window.plantaMinimaStatus, ms=performance.now()-start;
        if(window.openingVisibleMs==null && state.coverage?.parts>0 && state.logo===null)window.openingVisibleMs=ms;
        if(ms>=limits[0])openingSamples.push({ms:limits.shift(),parts:state.coverage?.parts??state.scene?.parts??0,triangles:state.coverage?.triangles??null});
        if(!limits.length)clearInterval(monitor);
    }, 50);
    route.querySelector('[data-action=openRoute]').click();
    return true;
})()
"@
            Open-ModelList
            if (!(Read-Js $openRoute)) {
                Read-Js "document.querySelector('#addModel').click();document.querySelector('#routeName').value='Banco local';document.querySelector('#routePath').value=$directoryJson;document.querySelector('#editRoute').requestSubmit();" | Out-Null
                if(!(Read-Js $openRoute)){throw 'El listado no contiene la ruta de prueba.'}
            }
        } else { Set-Input '#folder' $directory }
        $first = Wait-Viewer 180 'window.plantaMinimaStatus?.state === "ready" && window.plantaMinimaStatus.phase === "done"'
        if ($first.mode -ne '3d' -or $first.scene.triangles -lt 1 -or $null -ne $first.logo -or $first.camera.pitch -ne .60) { throw 'La maqueta no sustituyó el logo inicial.' }
        if($RequireMigrationParity){
            $groundTest=Read-Js @'
(() => {
    const button=document.querySelector("#sampleGround"), input=document.querySelector("#groundColor");
    if(!button||button.disabled)return null;
    const previous=input.value, selected=plantaMinimaStatus.selected;
    input.value="#f810d5";input.dispatchEvent(new Event("change"));
    button.click();
    const canvas=document.querySelector("#meshView"), rect=canvas.getBoundingClientRect();
    let id=1;
    for(const [x,y] of [[.5,.5],[.47,.54],[.38,.6],[.4,.52],[.46,.42],[.55,.53],[.54,.62]]){
        const position={pointerId:id++,pointerType:"mouse",button:0,clientX:rect.x+rect.width*x,clientY:rect.y+rect.height*y};
        try{
            Object.defineProperty(canvas,"setPointerCapture",{value:()=>{},configurable:true});
            canvas.dispatchEvent(new PointerEvent("pointerdown",position));
            canvas.dispatchEvent(new PointerEvent("pointerup",position));
        }finally{delete canvas.setPointerCapture;}
        if(button.getAttribute("aria-pressed")==="false")break;
    }
    const passed=button.getAttribute("aria-pressed")==="false"&&input.value!=="#f810d5"&&plantaMinimaStatus.selected===selected;
    if(button.getAttribute("aria-pressed")==="true")button.click();
    input.value=previous;input.dispatchEvent(new Event("change"));
    return passed;
})()
'@
            if($null -ne $groundTest){
                if(!$groundTest){throw 'El gotero no tomó el color de una superficie real.'}
                'PASS el gotero toma el color dibujado y conserva la selección'
            }
        }
        if($RequireContextRecovery){
            $cameraBefore=Read-Js 'JSON.stringify(plantaMinimaStatus.camera)'
            $restoration=Read-Js @'
(() => new Promise((resolve,reject) => {
    const canvas=document.querySelector("#meshView"), extension=canvas.getContext("webgl2").getExtension("WEBGL_lose_context");
    if(!extension){reject(Error("WEBGL_lose_context no disponible."));return;}
    const timer=setTimeout(()=>reject(Error("WebGL no se restableció.")),10000);
    canvas.addEventListener("webglcontextlost",()=>setTimeout(()=>extension.restoreContext(),250),{once:true});
    canvas.addEventListener("webglcontextrestored",()=>{clearTimeout(timer);resolve(true);},{once:true});
    extension.loseContext();
}))()
'@
            if(!$restoration){throw 'La recuperación de WebGL no se confirmó.'}
            Wait-Viewer 90 'plantaMinimaStatus.mode==="3d" && plantaMinimaStatus.phase==="done" && plantaMinimaStatus.coverage.parts>0' | Out-Null
            if((Read-Js 'JSON.stringify(plantaMinimaStatus.camera)') -cne $cameraBefore){throw 'Cambió la cámara al recuperar WebGL.'}
            'PASS recuperación automática de WebGL con la misma cámara'
        }
        if (!(Read-Js 'document.querySelector("#startupTitle").hidden && document.querySelector("#detailLoading").hidden !== !!plantaMinimaStatus.scene?.backgroundPending && document.querySelector("#openGuide").hidden')) { throw 'La interfaz de carga quedo visible.' }
        if ($RequireProcedural -and $first.scene.proceduralParts -lt 1) { throw 'Faltan las superficies procedurales.' }
        if ($RequireRefinement -and ($first.scene.parts -le $first.scene.base.parts -or $first.scene.additionalParts -lt 1)) {
            throw 'La carga de detalle no incorporo partes de nodos adicionales.'
        }
        if ($ViewerUrl) { 'PASS apertura directa desde la fila, sin selector de carpetas' }
        else { 'PASS apertura y carga por zona en la maqueta real' }
        if($StyleWorkbook){
            Read-Js 'document.querySelector("#toolbar [data-action=paint]").click()' | Out-Null
            Set-Input '#reviewBody input[type=file]' $StyleWorkbook
            Read-Js '[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Aplicar estilos por atributo").click()' | Out-Null
            $styled=Wait-Viewer $AttributeTimeout 'plantaMinimaStatus.review.styled>0 && document.querySelector("#reviewStatus").textContent.includes("objetos con estilo")'
            "PASS perfil original aplicado a $($styled.review.styled) objetos"
            Read-Js 'document.querySelector("#reviewClose").click()' | Out-Null
        }
        $first.scene | Format-List
        if($RequireCatalogCache -and !$first.index.indexCache){throw 'La reapertura no reutilizó el catálogo espacial.'}
        if($RefreshFixtureNode){
            $fixture=(Resolve-Path -LiteralPath $RefreshFixtureNode).Path
            if([IO.Directory]::Exists($fixture)){
                if($first.scene.firstNode -cnotmatch '^(?:lod[0-9]+nodes|proceduralnodes)/[0-9]+\.bytes$'){throw 'La escena no informó el nodo inicial.'}
                $fixture=(Resolve-Path -LiteralPath (Join-Path $fixture $first.scene.firstNode)).Path
            }
            $temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')+'\'
            if(!$fixture.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase)-or
                !$fixture.StartsWith($directory.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)-or
                $fixture -cnotmatch '\\(?:lod[0-9]+nodes|proceduralnodes)\\[0-9]+\.bytes$'){
                throw 'La prueba de nodo necesita una maqueta temporal.'
            }
            $camera=Read-Js 'JSON.stringify(plantaMinimaStatus.camera)'
            $stamp=[IO.File]::GetLastWriteTimeUtc($fixture)
            try{
                [IO.File]::SetLastWriteTimeUtc($fixture,$stamp.AddSeconds(5))
                $changed=Wait-Viewer 75 "plantaMinimaStatus.request>$($first.request) && plantaMinimaStatus.scene?.refreshNodes>0 && plantaMinimaStatus.phase==='done'"
                if($changed.index.stamp -cne $first.index.stamp -or $changed.scene.reusedParts -lt 1 -or $changed.scene.refreshErrors -or
                    (Read-Js 'JSON.stringify(plantaMinimaStatus.camera)') -cne $camera){throw 'El nodo actualizado invalidó la escena completa.'}
                "PASS nodo actualizado sin cambiar el índice ni el encuadre · $($changed.scene.reusedParts) partes reutilizadas"
            }finally{[IO.File]::SetLastWriteTimeUtc($fixture,$stamp)}
        }
        if($RefreshFixtureIndex){
            $fixture=(Resolve-Path -LiteralPath $RefreshFixtureIndex).Path
            $temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')+'\'
            if(!$fixture.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase)-or
                !$fixture.StartsWith($directory.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)-or
                [IO.Path]::GetFileName($fixture) -cne 'octree.bytes'){throw 'La prueba de actualización requiere una maqueta temporal.'}
            if($Uid){
                if($Uid -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'){throw 'UID de prueba no válido.'}
                Read-Js @"
(() => {
    document.querySelector("#tabSearch").click();
    document.querySelector("#searchConfig").click();
    const node=[...document.querySelectorAll("#reviewBody label")].find(label=>label.textContent==="UID").querySelector("input");
    if(!node.checked)node.click();
    [...document.querySelectorAll("#reviewBody button")].find(button=>button.textContent==="Guardar").click();
    document.querySelector("#searchUid").value="$Uid";
    document.querySelector("#searchForm").requestSubmit();
})()
"@ | Out-Null
                Wait-Viewer 20 "document.querySelector('#searchResults button')?.dataset.uid==='$Uid'" | Out-Null
                Read-Js 'document.querySelector("#searchResults button").click();document.querySelector("#toolbar [data-action=paint]").click();[...document.querySelectorAll("#reviewBody button")].find(button=>button.textContent==="Pintar").click()' | Out-Null
                Wait-Viewer 10 'plantaMinimaStatus.selected===1&&plantaMinimaStatus.review.painted===1' | Out-Null
            }
            $control=Read-Js 'JSON.stringify(plantaMinimaStatus.camera)'
            $stamp=(Get-Item -LiteralPath $fixture).LastWriteTimeUtc
            $save=$fixture+'.verification'
            if([IO.File]::Exists($save)){throw 'Ya existe una copia de verificación.'}
            Read-Js @'
(() => {
    const status=document.querySelector("#detailLoading");
    window.changedLabel=false;
    new MutationObserver(()=>{if(status.textContent.startsWith("Actualizando"))changedLabel=true;}).observe(status,{childList:true,subtree:true});
})()
'@ | Out-Null
            [IO.File]::Move($fixture,$save)
            try {
                [IO.File]::WriteAllBytes($fixture,[byte[]](4,34,77,24,116,64,0))
                Wait-Viewer 25 'changedLabel && plantaMinimaStatus.state==="ready" && plantaMinimaStatus.coverage.parts>0' | Out-Null
                if((Read-Js 'JSON.stringify(plantaMinimaStatus.camera)') -cne $control){throw 'La revisión incompleta cambió el encuadre.'}
                [IO.File]::Replace($save,$fixture,[NullString]::Value)
                [IO.File]::SetLastWriteTimeUtc($fixture,$stamp.AddSeconds(5))
                $stampText= (Get-Item -LiteralPath $fixture).Length.ToString()+'-'+(Get-Item -LiteralPath $fixture).LastWriteTimeUtc.Ticks.ToString()
                Wait-Viewer 80 "plantaMinimaStatus.index.stamp==='$stampText' && plantaMinimaStatus.phase==='done'" | Out-Null
                if((Read-Js 'JSON.stringify(plantaMinimaStatus.camera)') -cne $control){throw 'La actualización cambió el encuadre.'}
                if($Uid){
                    if(!(Read-Js 'plantaMinimaStatus.selected===1&&plantaMinimaStatus.review.painted===1')){throw 'La actualización perdió la selección o el pintado.'}
                    'PASS actualización con selección y pintado conservados por UID'
                }
                'PASS actualización de fuente con conservación del encuadre y de la vista válida'
            }finally{
                if([IO.File]::Exists($save)){[IO.File]::Replace($save,$fixture,[NullString]::Value)}
                [IO.File]::SetLastWriteTimeUtc($fixture,$stamp)
            }
        }
        if ($RequireMigration) { "Primer lote de geometria: $($first.firstDrawing.ms) ms. Antes de completar indice: $($first.firstDrawing.beforeIndex)" }
        if($RequireViewportControls){
            $tested=Read-Js @'
(async ()=>{
    const canvas=document.querySelector("#meshView"), pose=()=>plantaMinimaStatus.camera;
    const emit=(type,key,mod={})=>canvas.dispatchEvent(new KeyboardEvent(type,{key,bubbles:true,cancelable:true,...mod}));
    const hold=async (key,mod)=>{
        emit("keydown",key,mod);
        for(let i=0;i<7;i++)await new Promise(requestAnimationFrame);
        emit("keyup",key,mod);
    };
    const eye=c=>viewRay(c,c,+document.querySelector("#fov").value,plantaMinimaStatus.viewport,720,450).origin;
    const first=pose();
    await hold("ArrowUp");
    const travel=pose();
    if(!(travel.z<first.z)||travel.yaw!==first.yaw)throw Error("La flecha no avanza en la dirección de cámara");
    await hold("ArrowRight",{ctrlKey:true});
    const look=pose();
    if(!(look.yaw>travel.yaw)||Math.hypot(...eye(look).map((v,i)=>v-eye(travel)[i]))>1e-7)throw Error("Ctrl no conserva el ojo");
    await hold("ArrowUp",{shiftKey:true});
    const pan=pose();
    if(!(pan.z>look.z)||pan.yaw!==look.yaw||pan.pitch!==look.pitch)throw Error("Mayús no desplaza sobre el plano de vista");
    return true;
})()
'@
            if(!$tested){throw 'Falló la navegación por teclado.'}
            foreach($point in @(@{x=720;y=450},@{x=710;y=490},@{x=650;y=530},@{x=770;y=510})){
                Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=$point.x;y=$point.y;button='left';buttons=1;clickCount=1} | Out-Null
                Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=$point.x;y=$point.y;button='left';buttons=0;clickCount=1} | Out-Null
                if((Read-Js 'plantaMinimaStatus.selected') -eq 1){break}
            }
            Wait-Viewer 8 'plantaMinimaStatus.selected===1' | Out-Null
            Wait-Viewer 8 '!![...document.querySelectorAll("#attributes tr")].find(row=>row.cells[0]?.textContent==="UID")?.cells[1]?.textContent' | Out-Null
            Read-Js 'window.searchTestUid=[...document.querySelectorAll("#attributes tr")].find(row=>row.cells[0]?.textContent==="UID").cells[1].textContent' | Out-Null
            Read-Js 'document.querySelector("#meshView").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))' | Out-Null
            Wait-Viewer 8 'plantaMinimaStatus.selected===0' | Out-Null
            Read-Js @'
(() => {
    const post=Worker.prototype.postMessage;
    let searchWorker, ticket;
    Worker.prototype.postMessage=function(command,...args){
        if(command.type!=="search-attributes")return post.call(this,command,...args);
        Worker.prototype.postMessage=post;
        searchWorker=this;ticket=command.ticket;
        const {x,y,z}=plantaMinimaStatus.camera;
        window.searchFocusX=x+31;
        const items=[
            {id:1,uid:"uno",axis:1,bounds:[x+30,y+12,z+4,x+32,y+14,z+6],matching:[["Name","Bomba grande"],["Material","Acero"]]},
            {id:2,uid:"dos",axis:1,bounds:[x+85,y+20,z+4,x+91,y+26,z+10],matching:[["Name","Bomba chica"]]}
        ];
        this.dispatchEvent(new MessageEvent("message",{data:{type:"search-results",ticket:command.ticket,batch:items,matches:2,done:true}}));
    };
    document.querySelector("#tabSearch").click();
    document.querySelector("#searchUid").value="bomba";
    document.querySelector("#searchForm").requestSubmit();
    const groups=[...document.querySelectorAll("#searchResults details")];
    if(groups.length!==2||groups[0].querySelector("summary").textContent!=="Name")throw Error("Faltan grupos de búsqueda");
    const [large,small]=groups[0].querySelectorAll("button"),material=groups[1].querySelector("button");
    if(large.textContent!=="Bomba grande"||small.textContent!=="Bomba chica"||material.textContent!=="Acero")
        throw Error("El listado perdió el valor del atributo");
    const pressed=b=>b.getAttribute("aria-pressed")==="true";
    large.click();
    if(plantaMinimaStatus.selected!==1||!pressed(large)||!pressed(material)||pressed(small)||
        document.querySelector("#panelSearch").hidden||Math.abs(plantaMinimaStatus.camera.x-searchFocusX)>1e-8)
        throw Error("El clic no enfocó el objeto exacto o cerró el listado");
    const camera=JSON.stringify(plantaMinimaStatus.camera);
    searchWorker.dispatchEvent(new MessageEvent("message",{data:{type:"search-selection",ticket,ids:[1,2]}}));
    if(plantaMinimaStatus.selected!==1)throw Error("Una respuesta tardía reemplazó la selección");
    small.dispatchEvent(new MouseEvent("click",{bubbles:true,ctrlKey:true}));
    if(plantaMinimaStatus.selected!==2||!pressed(large)||!pressed(small)||JSON.stringify(plantaMinimaStatus.camera)!==camera)
        throw Error("Ctrl no agregó el resultado conservando la cámara");
    small.click();
    if(plantaMinimaStatus.selected!==1||pressed(large)||pressed(material)||!pressed(small))throw Error("No se reemplazó la selección");
    small.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
    return plantaMinimaStatus.selected===0&&!pressed(small);
})()
'@ | ForEach-Object { if(!$_){throw 'Falló Escape para la selección desde los resultados.'} }
            'PASS flechas, Ctrl, Mayús, Escape, listado agrupado y selección por resultado'
            Read-Js @'
(() => {
    document.querySelector("#searchConfig").click();
    const field=[...document.querySelectorAll("#reviewBody label")].find(label=>label.textContent==="UID").querySelector("input");
    window.searchHadUid=field.checked;
    if(!searchHadUid)field.click();
    [...document.querySelectorAll("#reviewBody button")].find(button=>button.textContent==="Guardar").click();
    document.querySelector("#searchUid").value=searchTestUid;
    document.querySelector("#searchForm").requestSubmit();
})()
'@ | Out-Null
            Wait-Viewer 12 'document.querySelector("#searchResults button")?.dataset.uid===searchTestUid' | Out-Null
            $actualSelected=Read-Js @'
(() => {
    const result=document.querySelector("#searchResults button"), camera=JSON.stringify(plantaMinimaStatus.camera);
    result.click();
    const uid=[...document.querySelectorAll("#attributes tr")].find(row=>row.cells[0]?.textContent==="UID")?.cells[1]?.textContent;
    return uid===searchTestUid&&plantaMinimaStatus.selected===1&&result.getAttribute("aria-pressed")==="true"&&
        !document.querySelector("#panelSearch").hidden&&JSON.stringify(plantaMinimaStatus.camera)!==camera;
})()
'@
            if(!$actualSelected){throw 'El resultado del catálogo no seleccionó el UID mostrado.'}
            Read-Js @'
(() => {
    if(searchHadUid)return;
    document.querySelector("#searchConfig").click();
    [...document.querySelectorAll("#reviewBody label")].find(label=>label.textContent==="UID").querySelector("input").click();
    [...document.querySelectorAll("#reviewBody button")].find(button=>button.textContent==="Guardar").click();
})()
'@ | Out-Null
            'PASS un clic selecciona y enfoca el UID exacto devuelto por el catálogo real'
        }
        if($RequireWalkRifle){
            $shortcut='document.querySelector("#meshView").dispatchEvent(new KeyboardEvent("keydown",{key:"F12",ctrlKey:true,bubbles:true,cancelable:true}));'
            Read-Js $shortcut | Out-Null
            if(!(Read-Js 'document.querySelector("#walkRifle").hidden')){throw 'El fusil se mostró fuera de Caminata.'}
            Read-Js 'document.querySelector("#toolbar [data-action=walk]").click()' | Out-Null
            Read-Js $shortcut | Out-Null
            if(!(Read-Js 'document.querySelector("#walkRifle").hidden')){throw 'El fusil se mostró antes de elegir una superficie.'}
            foreach($candidate in @(@{x=720;y=510},@{x=690;y=555},@{x=565;y=580},@{x=770;y=440})){
                Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=$candidate.x;y=$candidate.y;button='left';buttons=1;clickCount=1} | Out-Null
                Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=$candidate.x;y=$candidate.y;button='left';buttons=0;clickCount=1} | Out-Null
                if((Read-Js 'plantaMinimaStatus.walk') -eq 'walking'){break}
            }
            Wait-Viewer 10 'plantaMinimaStatus.walk==="walking"' | Out-Null
            $nativeLock=Read-Js 'new Promise(done=>setTimeout(()=>done(document.pointerLockElement===document.querySelector("#meshView")),300))'
            Read-Js 'window.initialWalkYaw=plantaMinimaStatus.camera.yaw' | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseMoved';x=($candidate.x+12);y=($candidate.y+5);buttons=0} | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseMoved';x=($candidate.x+38);y=($candidate.y+18);buttons=0} | Out-Null
            $angleChanged=Read-Js 'new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(plantaMinimaStatus.camera.yaw!==initialWalkYaw))))'
            if(!$angleChanged){throw 'Mover el mouse sin botones no giró la cámara.'}
            $travel=Read-Js @'
(async ()=>{
    const canvas=document.querySelector("#meshView"), pose=()=>plantaMinimaStatus.camera;
    const eye=c=>viewRay(c,c,+document.querySelector("#fov").value,plantaMinimaStatus.viewport,720,450).origin;
    const emit=(type,key)=>canvas.dispatchEvent(new KeyboardEvent(type,{key,bubbles:true,cancelable:true}));
    const turn=(x,y)=>canvas.dispatchEvent(new MouseEvent("mousemove",{movementX:x,movementY:y,bubbles:true}));
    const frames=async count=>{for(let i=0;i<count;i++)await new Promise(requestAnimationFrame);};
    const start=pose();
    turn(30,-21);
    await frames(3);
    const looking=pose();
    if(looking.yaw===start.yaw||looking.pitch>=start.pitch||Math.hypot(...eye(looking).map((v,i)=>v-eye(start)[i]))>1e-6)
        throw Error("La mirada no giró sobre el mismo punto");
    const travel=async (key,sign,mouseX)=>{
        const before=pose();
        emit("keydown",key);
        turn(mouseX,0);
        await frames(8);
        emit("keyup",key);
        const after=pose(), p=eye(before), q=eye(after), dx=q[0]-p[0], dy=q[1]-p[1];
        const fx=-Math.sin(after.yaw)*sign, fy=-Math.cos(after.yaw)*sign;
        return after.yaw!==before.yaw&&dx*fx+dy*fy>.05&&Math.abs(dx*fy-dy*fx)<.005;
    };
    return await travel("w",1,80)&&await travel("ArrowDown",-1,-65);
})()
'@
            if(!$travel){throw 'El avance y retroceso no siguieron la dirección del mouse.'}
            Read-Js $shortcut | Out-Null
            $overlayFits=@'
(() => {
    const rifle=document.querySelector("#walkRifle"), svg=rifle.querySelector("svg"), size=svg.getBoundingClientRect(), canvas=document.querySelector("#meshView");
    const width=svg.viewBox.baseVal.width*svg.getScreenCTM().a;
    const crosshair=document.pointerLockElement===canvas?getComputedStyle(document.querySelector("#walkReticle")).display==="block":getComputedStyle(canvas).cursor==="crosshair";
    const loading=document.querySelector("#detailLoading"), indicatorVisible=loading.hidden||loading.getBoundingClientRect().bottom<size.top;
    return !rifle.hidden&&Math.abs(size.width-width)<1&&size.height>innerHeight*.28&&size.height<innerHeight*.55&&
        crosshair&&indicatorVisible;
})()
'@
            if(!(Read-Js $overlayFits)){throw 'El dibujo del fusil o la mira no tiene el tamaño esperado.'}
            Invoke-Cdp 'Emulation.setDeviceMetricsOverride' @{width=1083;height=687;deviceScaleFactor=1;mobile=$false} | Out-Null
            Wait-Viewer 5 'plantaMinimaStatus.viewport.width===1083 && plantaMinimaStatus.viewport.height===687' | Out-Null
            if(!(Read-Js $overlayFits)){throw 'El fusil perdió la escala en 1083 × 687.'}
            if($Screenshot){
                $capture=Invoke-Cdp 'Page.captureScreenshot' @{format='png'}
                [IO.File]::WriteAllBytes([IO.Path]::GetFullPath($Screenshot),[Convert]::FromBase64String($capture.data))
            }
            Invoke-Cdp 'Emulation.setDeviceMetricsOverride' @{width=1440;height=900;deviceScaleFactor=1;mobile=$false} | Out-Null
            $shot=Read-Js @'
(() => {
    const rifle=document.querySelector("#walkRifle"),viewport=document.querySelector("#meshView");
    const selected=plantaMinimaStatus.selected;
    viewport.dispatchEvent(new PointerEvent("pointerdown",{button:0,pointerId:99,bubbles:true,cancelable:true}));
    viewport.dispatchEvent(new PointerEvent("pointerup",{button:0,pointerId:99,bubbles:true}));
    return rifle.getAnimations().length===1&&document.querySelector("#walkFlash").getAnimations().length===1&&plantaMinimaStatus.selected===selected;
})()
'@
            if(!$shot){throw 'El clic no reprodujo el retroceso y destello del fusil.'}
            Read-Js $shortcut | Out-Null
            if(!(Read-Js 'document.querySelector("#walkRifle").hidden')){throw 'Ctrl+F12 no apagó el fusil.'}
            Read-Js $shortcut | Out-Null
            Read-Js 'document.querySelector("#meshView").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))' | Out-Null
            Wait-Viewer 5 'document.pointerLockElement===null && plantaMinimaStatus.walk==="walking"' | Out-Null
            $paused=Read-Js @'
(async()=>{
    const before=plantaMinimaStatus.camera.yaw, canvas=document.querySelector("#meshView");
    canvas.dispatchEvent(new MouseEvent("mousemove",{movementX:35,movementY:5,bubbles:true}));
    for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);
    return plantaMinimaStatus.camera.yaw===before;
})()
'@
            if(!$paused){throw 'La mirada siguió activa después de liberar el mouse.'}
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=720;y=510;button='left';buttons=1;clickCount=1} | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=720;y=510;button='left';buttons=0;clickCount=1} | Out-Null
            if($nativeLock){Wait-Viewer 5 'document.pointerLockElement===document.querySelector("#meshView")' | Out-Null}
            $restarted=Read-Js @'
(async()=>{
    const before=plantaMinimaStatus.camera.yaw, canvas=document.querySelector("#meshView");
    canvas.dispatchEvent(new MouseEvent("mousemove",{movementX:35,movementY:5,bubbles:true}));
    for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);
    return plantaMinimaStatus.camera.yaw!==before;
})()
'@
            if(!$restarted){throw 'El clic no reanudó la mirada.'}
            Read-Js 'document.querySelector("#toolbar [data-action=walk]").click()' | Out-Null
            Wait-Viewer 5 'document.querySelector("#walkRifle").hidden && !plantaMinimaStatus.walk && document.pointerLockElement===null' | Out-Null
            'PASS Caminata, mirada libre, avance y retroceso según la mirada, liberación del mouse y fusil a escala de juego'
        }

        if($OpeningBenchmark){
            if($ViewerUrl){Wait-Viewer 22 'window.openingSamples?.length===4' | Out-Null}
            $samples=Read-Js 'window.openingSamples??[]'
            [ordered]@{firstMs=$first.firstDrawing.ms;firstFrameMs=$first.firstFrame.ms;sceneFrameMs=$first.sceneFrame.ms;
                observedGeometryMs=(Read-Js 'window.openingVisibleMs??null');sourceStamp=$first.index.stamp;
                indexMs=$first.index.elapsed;indexCache=$first.index.indexCache;baseMs=$first.scene.base.elapsed;sceneMs=$first.scene.elapsed;
                parts=$first.scene.parts;curves=$first.scene.proceduralParts;triangles=$first.scene.triangles;phases=$first.index.phases;samples=$samples} | ConvertTo-Json -Depth 5 -Compress
            if($WaitCatalogPublication){
                $state=Wait-Viewer 60 'plantaMinimaStatus.index.indexSaved!==undefined'
                if(!$state.index.indexSaved){throw "No se publicó el catálogo espacial. HTTP $($state.index.indexSaveStatus)."}
                'PASS catálogo espacial publicado'
            }
            foreach($uid in $EquipmentUid){
                if($uid -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'){throw 'UID de prueba no válido.'}
                Read-Js @"
(() => {
    document.querySelector("#tabSearch").click();
    document.querySelector("#searchConfig").click();
    const field=[...document.querySelectorAll("#reviewBody label")].find(label=>label.textContent==="UID").querySelector("input");
    if(!field.checked)field.click();
    [...document.querySelectorAll("#reviewBody button")].find(button=>button.textContent==="Guardar").click();
    document.querySelector("#searchUid").value="$uid";
    document.querySelector("#searchForm").requestSubmit();
})()
"@ | Out-Null
                Wait-Viewer 10 "document.querySelector('#searchResults button')?.dataset.uid==='$uid'" | Out-Null
                $prior=Read-Js 'plantaMinimaStatus.request'
                $timer=[Diagnostics.Stopwatch]::StartNew()
                Read-Js 'document.querySelector("#searchResults button").click()' | Out-Null
                $near=Wait-Viewer 120 "plantaMinimaStatus.request>$prior && plantaMinimaStatus.phase==='done'"
                [ordered]@{uid=$uid;elapsedMs=$timer.ElapsedMilliseconds;firstDetailMs=$near.scene.firstDetail;focused=$near.scene.focusedParts;
                    focusExpected=$near.scene.focusExpected;focusMs=$near.scene.focusElapsed;
                    detail=$near.scene.detail;parts=$near.scene.parts;reused=$near.scene.reusedParts;errors=$near.scene.errors} | ConvertTo-Json -Compress
            }
            if($NavigationRoute){
                $positions = Get-Content -LiteralPath $NavigationRoute -Raw -Encoding UTF8 | ConvertFrom-Json
                if(!$positions.Count -or $positions.Count -gt 100){throw 'El banco necesita entre 1 y 100 encuadres.'}
                foreach($point in $positions){
                    if($point.name -isnot [string] -or $point.x -lt .1 -or $point.x -gt .9 -or $point.y -lt .1 -or $point.y -gt .9 -or
                        $point.steps -isnot [int] -or $point.steps -lt 1 -or $point.steps -gt 30 -or $point.turn -lt -3 -or $point.turn -gt 3){
                        throw 'Encuadre de banco fuera de rango.'
                    }
                    Read-Js 'document.querySelector("#toolbar [data-action=zoom]").click();document.querySelector("#toolPopup [data-action=home]").click()' | Out-Null
                    Read-Js 'new Promise(resolve=>setTimeout(()=>resolve(true),100))' | Out-Null
                    Wait-Viewer 120 '(plantaMinimaStatus.phase==="done" || plantaMinimaStatus.phase==="refining")' | Out-Null
                    $prior = Read-Js 'plantaMinimaStatus.request'
                    $rect = Read-Js 'document.querySelector("#meshView").getBoundingClientRect().toJSON()'
                    $x = [Math]::Round($rect.left + $rect.width * $point.x)
                    $y = [Math]::Round($rect.top + $rect.height * $point.y)
                    $timer = [Diagnostics.Stopwatch]::StartNew()
                    for($step=0;$step -lt $point.steps;$step++){
                        Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseWheel';x=$x;y=$y;deltaX=0;deltaY=-120} | Out-Null
                    }
                    if($point.turn){
                        $heading = if($point.turn -gt 0){'ArrowRight'}else{'ArrowLeft'}
                        Invoke-Cdp 'Input.dispatchKeyEvent' @{type='keyDown';key=$heading;code=$heading;modifiers=2} | Out-Null
                        Start-Sleep -Milliseconds (90*[Math]::Abs($point.turn))
                        Invoke-Cdp 'Input.dispatchKeyEvent' @{type='keyUp';key=$heading;code=$heading;modifiers=2} | Out-Null
                    }
                    $near=Wait-Viewer 120 "plantaMinimaStatus.request>$prior && plantaMinimaStatus.phase==='done'"
                    [ordered]@{view=$point.name;settledMs=$timer.ElapsedMilliseconds;sceneFrameMs=$near.sceneFrame.ms;
                        firstDetailMs=$near.scene.firstDetail;focusMs=$near.scene.focusElapsed;parts=$near.scene.parts;
                        triangles=$near.scene.triangles;detail=$near.scene.detail;focused=$near.scene.focusedParts;
                        errors=$near.scene.errors;camera=$near.camera} | ConvertTo-Json -Depth 4 -Compress
                }
            }
            if($RequirePreparedVideo){
                if((Read-Js 'plantaMinimaStatus.review.views') -ne 0){throw 'La prueba de video necesita un perfil de lector sin vistas guardadas.'}
                Read-Js 'document.querySelector("#toolbar [data-action=zoom]").click();document.querySelector("#toolPopup [data-action=home]").click()' | Out-Null
                Wait-Viewer 60 'plantaMinimaStatus.phase==="done"' | Out-Null
                $save=@'
(() => {
    document.querySelector("#toolbar [data-action=tour]").click();
    document.querySelector("#toolPopup [data-action=saveView]").click();
    const times=document.querySelectorAll("#reviewBody input[type=number]");
    times[0].value=".3";times[1].value="0";
    document.querySelector("#reviewBody button").click();
})()
'@
                foreach($count in 1,2){
                    Read-Js $save | Out-Null
                    Wait-Viewer 15 "plantaMinimaStatus.review.views===$count" | Out-Null
                    Read-Js 'document.querySelector("#reviewClose").click()' | Out-Null
                }
                $videoTimer=[Diagnostics.Stopwatch]::StartNew()
                Read-Js @'
(() => {
    document.querySelector("#toolbar [data-action=tour]").click();
    document.querySelector("#toolPopup [data-action=exportTour]").click();
    const body=document.querySelector("#reviewBody"), fields=body.querySelectorAll("input[type=number]");
    fields[0].value=10;fields[1].value=320;fields[2].value=240;
    [...body.querySelectorAll("select")].find(select=>[...select.options].some(option=>option.value==="mp4")).value="mp4";
    [...body.querySelectorAll("button")].find(button=>button.textContent==="Generar video").click();
})()
'@ | Out-Null
                Wait-Viewer 110 'document.querySelector("#reviewStatus").textContent==="Video generado."' | Out-Null
                $videoFile=Join-Path $downloads 'PlantaMinima-recorrido.mp4'
                for($i=0;$i -lt 8 -and !(Test-Path -LiteralPath $videoFile);$i++){Start-Sleep -Milliseconds 250}
                $raw=[Convert]::ToBase64String([IO.File]::ReadAllBytes($videoFile))
                Read-Js "window.preparedPlayer=document.createElement('video');preparedPlayer.src=URL.createObjectURL(new Blob([Uint8Array.from(atob('$raw'),c=>c.charCodeAt(0))],{type:'video/mp4'}));preparedPlayer.load();" | Out-Null
                Wait-Viewer 12 'preparedPlayer.readyState>=2&&preparedPlayer.videoWidth===320&&Math.abs(preparedPlayer.duration-.6)<.04' | Out-Null
                "PASS exportación de dos vistas reales con el mismo encuadre · $($videoTimer.ElapsedMilliseconds) ms"
                Read-Js 'plantaMinimaStatus.review.lastVideo??null' | ConvertTo-Json -Compress
                Read-Js 'document.querySelector("#reviewClose").click()' | Out-Null
            }
            if($BenchmarkDetail){
                foreach($point in @(@{x=708;y=460},@{x=875;y=506},@{x=708;y=460})){
                    Read-Js 'document.querySelector("#toolbar [data-action=zoom]").click();document.querySelector("#toolPopup [data-action=home]").click()' | Out-Null
                    Wait-Viewer 100 'plantaMinimaStatus.phase==="done"' | Out-Null
                    $prior=Read-Js 'plantaMinimaStatus.request'
                    $time=[Diagnostics.Stopwatch]::StartNew()
                    for($step=0;$step -lt 15;$step++){
                        Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseWheel';x=$point.x;y=$point.y;deltaX=0;deltaY=-120} | Out-Null
                    }
                    $near=Wait-Viewer 120 "plantaMinimaStatus.request>$prior && plantaMinimaStatus.phase==='done'"
                    if(!$near.scene.parts -or !$near.scene.detail){throw 'El acercamiento no generó una vista de detalle.'}
                    [ordered]@{x=$point.x;y=$point.y;elapsedMs=$time.ElapsedMilliseconds;sceneMs=$near.scene.elapsed;firstDetailMs=$near.scene.firstDetail;
                        parts=$near.scene.parts;reused=$near.scene.reusedParts;newParts=$near.scene.newParts;uploadedBytes=$near.scene.uploadedBytes;detail=$near.scene.detail;errors=$near.scene.errors} | ConvertTo-Json -Compress
                }
            }
            if($BenchmarkAttributes){
                Read-Js 'document.querySelector("#tabAttributes").click()' | Out-Null
                foreach($point in @(@{x=720;y=450},@{x=710;y=490},@{x=650;y=530},@{x=770;y=510})){
                    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=$point.x;y=$point.y;button='left';buttons=1;clickCount=1} | Out-Null
                    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=$point.x;y=$point.y;button='left';buttons=0;clickCount=1} | Out-Null
                    if((Read-Js 'plantaMinimaStatus.selected') -eq 1){break}
                }
                Wait-Viewer 20 '[...document.querySelectorAll("#attributes th[scope=row]")].some(cell=>cell.textContent==="Name")' | Out-Null
                $selectByName=@'
(() => {
    const name=[...document.querySelectorAll("#attributes th[scope=row]")].find(cell=>cell.textContent==="Name");
    if(!name)throw Error("Falta Name.");
    name.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:1200,clientY:140}));
    document.querySelector('#attributeMenu [data-action=select]').click();
})()
'@
                foreach($query in 1,2){
                    $start=[Diagnostics.Stopwatch]::StartNew()
                    Read-Js $selectByName | Out-Null
                    $done=Wait-Viewer $AttributeTimeout 'plantaMinimaStatus.selected>0 && /elementos? seleccionados?/.test(document.querySelector("#attributeActionStatus").textContent) && document.querySelector("#cancelAttributeSelection").hidden'
                    "Seleccionar Todo $query - $($done.selected) coincidencias, $([math]::Round($start.Elapsed.TotalSeconds,3)) s, motor $($done.attributeSelectionMs) ms"
                    Wait-Viewer 20 '[...document.querySelectorAll("#attributes th[scope=row]")].some(cell=>cell.textContent==="Name")' | Out-Null
                }
            }
            return
        }
        if ($RequireBackground) {
            $requestNumber=$first.request
            $background=Wait-Viewer 120 "window.plantaMinimaStatus.request === $requestNumber && window.plantaMinimaStatus.phase === 'done' && window.plantaMinimaStatus.scene.backgroundParts >= 5000"
            "PASS fondo en la misma vista: $($background.scene.backgroundParts) partes; $($background.scene.parts) acumuladas, $($background.scene.backgroundTriangles) triangulos adicionales"
        }
        $originalEye = Read-Js '(() => { const s = window.plantaMinimaStatus, c = s.camera; return viewRay(c,c,+document.querySelector("#fov").value,s.viewport,0,0).origin; })()'
        Read-Js 'document.querySelector("#toolbar [data-action=panel]").click()' | Out-Null
        Wait-Viewer 15 'document.querySelector("#controlPanel").hidden' | Out-Null
        $wideEye = Read-Js '(() => { const s = window.plantaMinimaStatus, c = s.camera; return viewRay(c,c,+document.querySelector("#fov").value,s.viewport,0,0).origin; })()'
        $wideAngles = Read-Js 'window.plantaMinimaStatus.camera'
        if ($wideAngles.yaw -ne $first.camera.yaw -or $wideAngles.pitch -ne $first.camera.pitch -or
            (0..2 | Where-Object { [Math]::Abs($originalEye[$_] - $wideEye[$_]) -gt 0.00001 })) { throw 'El panel cambio la posicion o direccion de la camara.' }
        Read-Js 'document.querySelector("#toolbar [data-action=panel]").click()' | Out-Null
        Wait-Viewer 12 '!document.querySelector("#controlPanel").hidden && window.plantaMinimaStatus.phase === "done"' | Out-Null
        if ((Read-Js 'window.plantaMinimaStatus.request') -ne $first.request) { throw 'Cambiar el panel volvió a cargar la escena.' }
        'PASS camara y zoom conservados al ocultar y mostrar Atributos'

        if($RequireCompassAlignment){
            $aligned=Read-Js @'
(() => {
    const canvas=document.querySelector("#compassView"), choice=document.querySelector("#compass");
    const set=style=>{choice.value=style;choice.dispatchEvent(new Event("change"));};
    const pose=()=>window.plantaMinimaStatus.camera;
    const click=([x,y])=>{const rect=canvas.getBoundingClientRect();canvas.dispatchEvent(new MouseEvent("click",{clientX:rect.left+x*rect.width/compassWidth,clientY:rect.top+y*rect.height/compassHeight}));};
    const same=(a,b,keys)=>keys.every(key=>Math.abs(a[key]-b[key])<1e-7);
    const near=(a,b)=>Math.hypot(...a.map((value,i)=>value-b[i]))<1e-7;
    const eye=c=>{const distance=cameraDistance(c,+document.querySelector("#fov").value,c.width,c.height);return viewTarget(c).map((value,i)=>value+cameraAxes(c).eye[i]*distance);};
    set("cube");
    const before=pose(), point=[Math.sign(Math.sin(before.yaw))||1,Math.sign(Math.cos(before.yaw))||1,Math.sign(before.pitch)||1];
    click(compassCubeProject(point,cameraAxes(before)));
    const vertex=pose(), expected=compassViewAngles(point);
    if(!same(vertex,expected,["yaw","pitch"])||!same(vertex,before,["x","y","z","span"]))throw Error("El vértice cambió el centro o el zoom.");
    for(const style of ["needle","ring","arrow"]){
        set("cube");click(compassCubeProject([1,-1,1],cameraAxes(pose())));
        set(style);
        const start=pose();click([68,62]);
        const result=pose();
        if(!near(eye(start),eye(result))||Math.abs(result.yaw-Math.PI)>1e-7||Math.abs(result.pitch)>1e-7)throw Error("La brújula "+style+" no replicó Norte.");
    }
    set("cube");
    return true;
})()
'@
            if(!$aligned){throw 'No se pudo orientar desde la brújula.'}
            'PASS clic de vértice del cubo y Norte desde Aguja, Anillo y Flecha en una maqueta abierta'
        }

        if ($Screenshot -and !$RequireWalkRifle) {
            Start-Sleep -Milliseconds 350
            $capture = Invoke-Cdp 'Page.captureScreenshot' @{format='png'}
            [IO.File]::WriteAllBytes([IO.Path]::GetFullPath($Screenshot), [Convert]::FromBase64String($capture.data))
        }
        if (!$SkipGestureTests) {
            Move-ModelPointer 'left' 1 0
            $orbited = Read-Js 'window.plantaMinimaStatus.camera'
            if ($orbited.yaw -le $first.camera.yaw -or $orbited.pitch -le $first.camera.pitch) { throw ('El giro izquierdo usa el sentido incorrecto. ' + ($orbited | ConvertTo-Json -Compress)) }
            Move-ModelPointer 'left' 1 8
            $panned = Read-Js 'window.plantaMinimaStatus.camera'
            $panSense = Read-Js ("(() => {const current=window.plantaMinimaStatus.camera; const original=" + ($orbited | ConvertTo-Json -Compress) + "; const basis=cameraAxes(original); const delta=[current.x-original.x,current.y-original.y,current.z-original.z]; return viewDot(delta,basis.right)>0 && viewDot(delta,basis.up)<0;})()")
            if ($panned.yaw -ne $orbited.yaw -or $panned.pitch -ne $orbited.pitch -or !$panSense) { throw 'El paneo con Mayus no coincide con el visor nativo.' }
            Move-ModelPointer 'middle' 4 0
            $middle = Read-Js 'window.plantaMinimaStatus.camera'
            if ($middle.yaw -ne $panned.yaw -or $middle.x -eq $panned.x) { throw 'El boton central no paneo la vista.' }
            $eyeExpression = '(() => { const v=window.plantaMinimaStatus; return viewRay(v.camera,v.camera,+document.querySelector("#fov").value,v.viewport,720,450).origin; })()'
            $eyeBefore = Read-Js $eyeExpression
            Move-ModelPointer 'right' 2 0
            $eyeAfter = Read-Js $eyeExpression
            $looked = Read-Js 'window.plantaMinimaStatus.camera'
            if ($looked.yaw -le $middle.yaw -or (0..2 | Where-Object { [Math]::Abs($eyeAfter[$_] - $eyeBefore[$_]) -gt 0.00001 })) {
                throw 'La mirada con boton derecho movio el ojo o uso el sentido incorrecto.'
            }
            Move-ModelPointer 'left' 1 2
            $eyeAfterCtrl = Read-Js $eyeExpression
            if (0..2 | Where-Object { [Math]::Abs($eyeAfterCtrl[$_] - $eyeBefore[$_]) -gt 0.00001 }) { throw 'Ctrl + izquierdo no conservo el ojo fijo.' }
            'PASS orbita, paneo, boton central y mirada con derecho o Ctrl'

            $beforeWheel = Read-Js 'window.plantaMinimaStatus.camera'
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseWheel';x=916;y=450;deltaX=0;deltaY=-120;modifiers=2} | Out-Null
            $wheelOrbit = Read-Js 'window.plantaMinimaStatus.camera'
            if ($wheelOrbit.yaw -eq $beforeWheel.yaw) { throw 'Ctrl + rueda no giro la vista.' }
            $priorWheelRequest = Read-Js 'window.plantaMinimaStatus.request'
            for ($i = 0; $i -lt 4; $i++) {
                Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseWheel';x=916;y=450;deltaX=0;deltaY=-120} | Out-Null
            }
            $near = Wait-Viewer 100 "window.plantaMinimaStatus?.phase === 'done' && window.plantaMinimaStatus.request > $priorWheelRequest"
            if ($near.request -le $first.request -or $near.camera.z -ge $wheelOrbit.z -or $near.camera.span -ne $wheelOrbit.span -or $near.scene.triangles -lt 1) {
                throw 'La rueda no avanzo la camara manteniendo el encuadre de perspectiva.'
            }
            'PASS zoom y carga de una segunda zona'
            $near.scene | Select-Object parts,triangles,proceduralParts,hits,elapsed,detail,additionalParts | Format-List
            $verifiedDetail = $false
            foreach ($column in 596,736,886) {
                $geometryRequest = $near.request
                for ($i = 0; $i -lt 3; $i++) {
                    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseWheel';x=$column;y=490;deltaX=0;deltaY=-120} | Out-Null
                }
                $near = Wait-Viewer 100 "window.plantaMinimaStatus?.request > $geometryRequest && window.plantaMinimaStatus?.phase === 'done'"
                if (!$near.scene.parts -or $near.scene.errors) { throw ('Geometria incompleta al acercarse por la columna ' + $column) }
                "PASS acercamiento en columna $column con $($near.scene.parts) partes y nivel $($near.scene.detail)"
                if (!$verifiedDetail -and $near.scene.detail -ge 1) {
                    $comparisonRequest = $near.request
                    Read-Js @'
(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (command, ...args) {
        if (command.type !== "scene") return original.call(this, command, ...args);
        Worker.prototype.postMessage = original;
        return original.call(this, {...command, detail: 0}, ...args);
    };
    document.querySelector("#fov").dispatchEvent(new Event("change"));
})()
'@ | Out-Null
                    $normal = Wait-Viewer 100 "window.plantaMinimaStatus?.request > $comparisonRequest && window.plantaMinimaStatus?.phase === 'done'"
                    if ($normal.scene.detail -ne 0 -or ($normal.scene.parts -ge $near.scene.parts -and $normal.scene.triangles -ge $near.scene.triangles)) {
                        throw 'El detalle adaptativo no agrego partes ni triangulos en el mismo encuadre.'
                    }
                    "PASS mismo encuadre con $($normal.scene.parts) partes y $($normal.scene.triangles) triangulos en nivel base, frente a $($near.scene.parts) partes y $($near.scene.triangles) triangulos en detalle cercano"
                    $verifiedDetail = $true
                }
            }
            if (!$verifiedDetail) { throw 'Ningun acercamiento activo el nivel de detalle cercano.' }
        }
        if ($Uid) { Read-Js 'document.querySelector("#tabSearch").click()' | Out-Null }
        if ($Uid) {
            $expected = ConvertTo-Json -InputObject $Uid.ToLowerInvariant() -Compress
            if (Read-Js '![...document.querySelector("#filterFields").options].find(o=>o.value==="UID").disabled') { throw 'UID está habilitado sin autorización en Campos de búsqueda.' }
            $scoped = Read-Js "document.querySelector('#searchUid').value = $expected; document.querySelector('#searchForm').requestSubmit();!document.querySelector('#searchResults button') && !document.querySelector('#cancelSearch').hidden"
            if (!$scoped) { throw 'La búsqueda consultó UID automáticamente.' }
            Read-Js @'
document.querySelector("#searchConfig").click();
const rows=[...document.querySelectorAll("#reviewBody label")], uid=rows.find(row=>row.textContent==="UID").querySelector("input");
if(uid.checked || rows.filter(row=>row.querySelector("input:checked")).length!==9)throw Error("Campos predeterminados incorrectos.");
uid.click();
[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Guardar").click();
document.querySelector("#searchForm").requestSubmit();
'@ | Out-Null
            Wait-Viewer 12 "[...document.querySelectorAll('#searchResults button')].some(button=>button.textContent===$expected && button.closest('details').querySelector('summary').textContent==='UID')" | Out-Null
            Read-Js 'document.querySelector("#searchResults button").click(); document.querySelector("#tabAttributes").click()' | Out-Null
            if (!(Read-Js "document.querySelector('#attributes').textContent.includes($expected) && !document.querySelector('#panelAttributes').hidden")) { throw 'El panel no presentó el resultado de UID.' }
            if ($ViewerUrl) {
                Wait-Viewer 20 '[...document.querySelectorAll("#attributes th[scope=row]")].some(cell => cell.textContent === "Name")' | Out-Null
                'PASS atributos tecnicos del origen disponibles para el UID'
            }
            'PASS búsqueda de UID y presentación de sus atributos del índice'
            $groups = Read-Js @'
(() => {
    const buttons = [...document.querySelectorAll("#attributes .attribute-group")];
    const others = buttons.find(button => button.textContent === "Otros");
    const favorite = buttons.find(button => button.textContent === "Favoritos");
    const firstRow = button => button.closest("tr").nextElementSibling;
    const collapsed = others.getAttribute("aria-expanded") === "false" && firstRow(others).hidden;
    others.click();
    const expanded = others.getAttribute("aria-expanded") === "true" && !firstRow(others).hidden;
    others.click();
    if (favorite) favorite.click();
    const favoritesFold = !favorite || (favorite.getAttribute("aria-expanded") === "false" && firstRow(favorite).hidden);
    if (favorite) favorite.click();
    return collapsed && expanded && favoritesFold;
})()
'@
            if (!$groups) { throw 'No se respetaron los grupos de atributos plegables.' }
            'PASS grupos plegables y Otros cerrado por defecto'
            if ($RequireAttributeMenu) {
                $attribute = Read-Js @'
(() => {
    const row=[...document.querySelectorAll("#attributes tr")].find(r=>r.querySelector('th[scope="row"]')?.textContent==="Name");
    if (!row) throw Error("Falta Name en la tabla.");
    if (row.hidden) {
        let previous=row.previousElementSibling;
        while(previous && !previous.querySelector(".attribute-group"))previous=previous.previousElementSibling;
        previous.querySelector(".attribute-group").click();
    }
    const value=row.cells[1];
    const rect=value.getBoundingClientRect();
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.copiedAttribute=text;}}});
    value.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:rect.x+2,clientY:rect.y+2}));
    const menu=document.querySelector("#attributeMenu");
    if(menu.hidden || [...menu.children].map(b=>b.textContent).join()!=="Copiar Valor,Seleccionar Todo")throw Error("Falta el contextual.");
    menu.querySelector('[data-action="copy"]').click();
    return value.textContent;
})()
'@
                $valueJson=ConvertTo-Json -InputObject $attribute -Compress
                Wait-Viewer 12 "window.copiedAttribute===$valueJson && document.querySelector('#attributeMenu').hidden" | Out-Null
                $startedAttribute = [Diagnostics.Stopwatch]::StartNew()
                Read-Js @'
const name=[...document.querySelectorAll("#attributes th[scope=row]")].find(n=>n.textContent==="Name");
name.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:1200,clientY:140}));
document.querySelector('#attributeMenu [data-action=select]').click();
'@ | Out-Null
                $context=Wait-Viewer $AttributeTimeout 'plantaMinimaStatus.selected > 0 && /elementos? seleccionados?/.test(document.querySelector("#attributeActionStatus").textContent) && document.querySelector("#cancelAttributeSelection").hidden && !document.querySelector("#panelAttributes").hidden'
                if (!(Read-Js 'document.querySelector("#toolbar [data-action=highlight]").getAttribute("aria-pressed")==="false"')) { throw 'El contextual activó Resaltar.' }
                Wait-Viewer 20 "[...document.querySelectorAll('#attributes tr')].some(r=>r.cells[0]?.textContent==='Name'&&r.cells[1]?.textContent===$valueJson)" | Out-Null
                "PASS contextual de atributos copia Name y selecciona $($context.selected) coincidencias literales en $([math]::Round($startedAttribute.Elapsed.TotalSeconds,2)) s, reutiliza $($context.indexedAttributeGroups) grupos"
            }
            $targetScene = Wait-Viewer 120 'window.plantaMinimaStatus.phase === "done"'
            if ($RequireCloseDetail) {
                $close = $targetScene.scene
                if (!$close.close -or $close.close.distance -gt 10 -or $close.focusedParts -lt 25 -or $close.focusedTriangles -lt 1000000) {
                    throw ('No se cargaron las mallas del objeto dentro de 10 m. ' + ($close | ConvertTo-Json -Compress))
                }
                "PASS objeto a $($close.close.distance) m con $($close.focusedParts) partes finas y $($close.focusedTriangles) triangulos"
                if ($RequireBackground) {
                    if ($close.firstDetail -le 0 -or $close.firstDetail -ge $close.base.elapsed -or $close.neighborParts -lt 1) { throw ('No se adelantó el detalle local. ' + ($close | ConvertTo-Json -Compress)) }
                    "PASS primer detalle a $($close.firstDetail) ms antes de completar base a $($close.base.elapsed) ms. Vecindad: $($close.neighborParts) partes finas"
                }
                if (!(Read-Js '(() => { const panel = document.querySelector("#panelAttributes"); const name = panel.querySelector("th[scope=row]"); return !!name && getComputedStyle(name).fontWeight >= 600 && getComputedStyle(panel).overflowY === "scroll" && [...panel.querySelectorAll("th[scope=rowgroup]")].some(node => node.textContent === "Otros"); })()')) { throw 'Falta la lista de atributos agrupada y desplazable.' }
                if ($RequireNavigationReuse) {
                    if (!$close.incremental -or $close.reusedParts -lt 3000) { throw ('Enfocar descartó los lotes anteriores. ' + ($close | ConvertTo-Json -Compress -Depth 3)) }
                    "PASS Enfocar reutiliza $($close.reusedParts) partes y carga $($close.newParts) partes nuevas o mejoradas"
                }
                $targetId = $close.close.id
                $moveMeters=@'
metres => {
    const canvas=document.querySelector("#meshView");
    const send=deltaY=>canvas.dispatchEvent(new WheelEvent("wheel",{deltaY,clientX:720,clientY:450,cancelable:true}));
    const before=plantaMinimaStatus.camera;
    send(10);
    const after=plantaMinimaStatus.camera;
    const step=Math.hypot(after.x-before.x,after.y-before.y,after.z-before.z);
    send((metres/step-1)*10);
}
'@
                if ($RequireBackground) { Read-Js "($moveMeters)(11)" | Out-Null }
                else { Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseWheel';x=720;y=450;deltaX=0;deltaY=2400} | Out-Null }
                $distant = Wait-Viewer 100 "window.plantaMinimaStatus.request > $($targetScene.request) && window.plantaMinimaStatus.phase === 'done'"
                if ($RequireBackground) {
                    if (!$distant.scene.close -or $distant.scene.close.id -ne $targetId -or $distant.scene.close.distance -le 10 -or $distant.scene.close.distance -gt 30 -or $distant.scene.focusedParts -lt 25) {
                        throw ('El UID no conservó el detalle entre 10 m y 30 m. ' + ($distant.scene | ConvertTo-Json -Compress))
                    }
                    "PASS detalle conservado a $($distant.scene.close.distance) m"
                    Read-Js "($moveMeters)(14)" | Out-Null
                    $distant = Wait-Viewer 100 "window.plantaMinimaStatus.request > $($distant.request) && window.plantaMinimaStatus.phase === 'done'"
                }
                if ($distant.scene.close -and $distant.scene.close.id -eq $targetId) { throw 'El UID siguió en detalle al salir del radio.' }
                for ($step = 0; $step -lt 10; $step++) {
                    Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseWheel';x=720;y=450;deltaX=0;deltaY=-120} | Out-Null
                }
                $returned = Wait-Viewer 120 "window.plantaMinimaStatus.request > $($distant.request) && window.plantaMinimaStatus.phase === 'done'"
                if (!$returned.scene.close -or $returned.scene.close.id -ne $targetId -or $returned.scene.close.distance -gt 10 -or $returned.scene.focusedParts -lt 25) {
                    throw ('No se activó el máximo detalle con la rueda. ' + ($returned.scene | ConvertTo-Json -Compress))
                }
                "PASS rueda desde fuera del umbral hasta $($returned.scene.close.distance) m con $($returned.scene.focusedParts) partes finas"
                if ($RequireNavigationReuse) {
                    $reusedScene=$returned.scene
                    if (!$reusedScene.incremental -or $reusedScene.reusedParts -lt 3000 -or $reusedScene.newParts -ge $reusedScene.reusedParts) { throw ('Se recargó la zona al volver con la rueda. ' + ($reusedScene | ConvertTo-Json -Compress -Depth 3)) }
                    "PASS regreso con la rueda reutiliza $($reusedScene.reusedParts) partes y carga $($reusedScene.newParts) partes nuevas o mejoradas"
                }
                Read-Js 'document.querySelector("#meshView").dispatchEvent(new WheelEvent("wheel", {clientX:720,clientY:450,deltaY:-12,cancelable:true}))' | Out-Null
                Start-Sleep -Milliseconds 375
                $slight = Read-Js 'window.plantaMinimaStatus'
                if ($slight.camera.z -eq $returned.camera.z -or $slight.request -ne $returned.request -or
                    $slight.scene.focusedParts -ne $returned.scene.focusedParts) { throw 'Un movimiento corto descartó geometría fina.' }
                Read-Js 'document.querySelector("#meshView").dispatchEvent(new WheelEvent("wheel", {clientX:720,clientY:450,deltaY:-60,ctrlKey:true,cancelable:true}))' | Out-Null
                Start-Sleep -Milliseconds 375
                $turned = Read-Js 'window.plantaMinimaStatus'
                if ($turned.camera.yaw -eq $slight.camera.yaw -or $turned.request -ne $slight.request -or
                    $turned.scene.focusedParts -ne $slight.scene.focusedParts) { throw 'Un giro corto descartó geometría fina.' }
                "PASS acercamiento y giro cortos conservan las $($turned.scene.focusedParts) partes finas ya dibujadas"
            }
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=720;y=450;button='left';buttons=1;clickCount=1} | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=720;y=450;button='left';buttons=0;clickCount=1} | Out-Null
            Wait-Viewer 20 '[...document.querySelectorAll("#attributes th[scope=row]")].some(cell => cell.textContent === "UID") && !document.querySelector("#panelAttributes").hidden' | Out-Null
            if ($ViewerUrl) {
                Wait-Viewer 20 '[...document.querySelectorAll("#attributes th[scope=row]")].some(cell => cell.textContent === "Name")' | Out-Null
            }
            'PASS clic sobre superficie real y lectura de atributos'
            $beforeFocus = Read-Js 'window.plantaMinimaStatus'
            Read-Js 'document.querySelector("#toolbar [data-action=focus]").click()' | Out-Null
            Start-Sleep -Milliseconds 350
            $focused = Wait-Viewer 60 "window.plantaMinimaStatus.request >= $($beforeFocus.request) && window.plantaMinimaStatus.phase === 'done'"
            if ($beforeFocus.camera.yaw -ne $focused.camera.yaw -or $beforeFocus.camera.pitch -ne $focused.camera.pitch) {
                throw 'Enfocar cambio la orientacion de la camara.'
            }
            'PASS Enfocar conserva la orientacion del objeto seleccionado'
        }
        if ($RequireReview) {
            Read-Js 'document.querySelector("#searchConfig").click()' | Out-Null
            if ((Read-Js 'document.querySelectorAll("#reviewBody input:checked").length') -ne 10) { throw 'No persistió UID junto con los nueve campos iniciales.' }
            Read-Js 'document.querySelector("#reviewClose").click(); const mode=document.querySelector("#selectionMode"); mode.value="box"; mode.dispatchEvent(new Event("change"));' | Out-Null
            if ((Read-Js 'JSON.parse(localStorage.getItem("planta-minima-web.v1")).selectionMode') -ne 'box') { throw 'El modo de recuadro no se guardó.' }
            Read-Js 'document.querySelector("#toolbar [data-action=measure]").click(); [...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent.includes("vértices")).click()' | Out-Null
            foreach ($x in 720,730) {
                Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=$x;y=450;button='left';buttons=1;clickCount=1} | Out-Null
                Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=$x;y=450;button='left';buttons=0;clickCount=1} | Out-Null
            }
            Wait-Viewer 12 'window.plantaMinimaStatus.review.measures === 1 && [...document.querySelectorAll("#reviewOverlay .model-label")].some(e=>/^(?:[XYZ]|Distancia) .* m$/.test(e.textContent)&&e.style.background.startsWith("rgb"))' | Out-Null
            Read-Js 'const unit=document.querySelector("#measureUnit");unit.value="mm";unit.dispatchEvent(new Event("change"));' | Out-Null
            Wait-Viewer 12 '[...document.querySelectorAll("#reviewOverlay .model-label")].some(e=>/^Distancia .* mm$/.test(e.textContent))' | Out-Null
            Read-Js 'document.querySelector("#toolbar [data-action=cut]").click()' | Out-Null
            $clip = Read-Js 'window.plantaMinimaStatus.review.clip'
            if ($clip.Length -ne 6) { throw 'No se creó el cubo de recorte.' }
            Read-Js 'const slider=document.querySelector("#reviewBody input"); slider.value=(+slider.value + +slider.max)/2; slider.dispatchEvent(new Event("input")); slider.dispatchEvent(new Event("change"));' | Out-Null
            $changed = Read-Js 'window.plantaMinimaStatus.review.clip[0]'
            if ($changed -le $clip[0]) { throw 'No se ajustó el plano de recorte.' }
            Read-Js '[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Desactivar recorte").click()' | Out-Null
            'PASS medición desde vértices y ajuste de recorte'
            Read-Js 'document.querySelector("#toolbar [data-action=paint]").click(); [...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Pintar").click()' | Out-Null
            Wait-Viewer 10 'window.plantaMinimaStatus.review.painted === 1' | Out-Null
            $style = Join-Path $downloads 'estilo-prueba.xlsx'
            Add-Type -AssemblyName System.IO.Compression
            $files = @{
                'xl/workbook.xml'='<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hoja1" r:id="rId1"/></sheets></workbook>'
                'xl/_rels/workbook.xml.rels'='<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
                'xl/worksheets/sheet1.xml'="<worksheet><sheetData><row><c r='A1' t='inlineStr'><is><t>Atributo</t></is></c><c r='B1' t='inlineStr'><is><t>Valor</t></is></c><c r='C1' t='inlineStr'><is><t>Color</t></is></c></row><row><c r='A2' t='inlineStr'><is><t>UID</t></is></c><c r='B2' t='inlineStr'><is><t>$Uid</t></is></c><c r='C2' t='inlineStr'><is><t>#275fd0</t></is></c></row></sheetData></worksheet>"
            }
            $stream=[IO.File]::Create($style)
            try {
                $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true)
                try { foreach($path in $files.Keys) {
                    $entry=$zip.CreateEntry($path);$writer=[IO.StreamWriter]::new($entry.Open());try{$writer.Write($files[$path])}finally{$writer.Dispose()}
                }} finally {$zip.Dispose()}
            } finally {$stream.Dispose()}
            Read-Js 'document.querySelector("#toolbar [data-action=paint]").click()' | Out-Null
            Set-Input '#reviewBody input[type=file]' $style
            Read-Js '[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Aplicar estilos por atributo").click()' | Out-Null
            Wait-Viewer 22 'window.plantaMinimaStatus.review.styled === 1' | Out-Null
            Read-Js 'document.querySelector("#reviewClose").click()' | Out-Null
            'PASS pintado y aplicación de estilo desde XLSX'
            Read-Js 'document.querySelector("#toolbar [data-action=labels]").click(); document.querySelector("#toolPopup [data-action=labelAdd]").click()' | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=720;y=450;button='left';buttons=1;clickCount=1} | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=720;y=450;button='left';buttons=0;clickCount=1} | Out-Null
            Read-Js 'const label=document.querySelector("#reviewBody textarea"); label.value="Etiqueta de prueba"; document.querySelector("#reviewBody button").click();' | Out-Null
            Wait-Viewer 15 'window.plantaMinimaStatus.review.labels === 1' | Out-Null
            Read-Js 'document.querySelector("#toolbar [data-action=tour]").click();document.querySelector("#toolPopup [data-action=saveView]").click();const times=document.querySelectorAll("#reviewBody input[type=number]");times[0].value=".3";times[1].value=".3";document.querySelector("#reviewBody button").click();' | Out-Null
            Wait-Viewer 15 'window.plantaMinimaStatus.review.views === 1' | Out-Null
            Read-Js 'document.querySelector("#reviewClose").click();document.querySelector("#toolbar [data-action=quantities]").click();document.querySelector("#reviewBody > label input[type=checkbox]").checked=true;[...document.querySelectorAll("#reviewBody details label")].find(row=>row.textContent==="Name").querySelector("input").checked=true;[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Calcular").click();' | Out-Null
            Wait-Viewer 22 'document.querySelector("#reviewTitle").textContent==="Resultado de cantidades" && document.querySelectorAll("#reviewBody tr").length>1' | Out-Null
            'PASS etiqueta, vista guardada y cantidades'
            Read-Js 'document.querySelector("#reviewClose").click();document.querySelector("#toolbar [data-action=timeline]").click();document.querySelector("#toolPopup [data-action=timelineSettings]").click()' | Out-Null
            $schedule = Join-Path $downloads 'cronograma-prueba.csv'
            [IO.File]::WriteAllText($schedule,"start_date,end_date,user_text10,Text 2`n2026-01-01,2026-01-31,UID,$Uid")
            Set-Input '#reviewBody input[type=file]' $schedule
            Wait-Viewer 22 'window.plantaMinimaStatus.review.temporal === 1' | Out-Null
            'PASS avance temporal'

            $fixedCamera=(Read-Js 'window.plantaMinimaStatus.camera') | ConvertTo-Json -Compress
            Read-Js @'
document.querySelector("#toolbar [data-action=timeline]").click();
document.querySelector("#toolPopup [data-action=timelineVideo]").click();
const body=document.querySelector("#reviewBody"), numbers=body.querySelectorAll('input[type="number"]');
numbers[0].value=10;numbers[1].value=320;numbers[2].value=240;numbers[3].value=1;
[...body.querySelectorAll("select")].find(s=>[...s.options].some(o=>o.value==="mp4")).value="mp4";
[...body.querySelectorAll("button")].find(b=>b.textContent==="Generar video").click();
'@ | Out-Null
            $deadline=[Diagnostics.Stopwatch]::StartNew()
            do {
                $progress=Read-Js 'document.querySelector("#reviewStatus").textContent'
                if($progress -match 'no ofrece H\.264|no admite WebCodecs'){break}
                if($progress -eq 'Video generado.'){break}
                Start-Sleep -Milliseconds 500
            } while($deadline.Elapsed.TotalSeconds -lt 115)
            if($progress -eq 'Video generado.'){
                $fixedVideo=Join-Path $downloads 'PlantaMinima-avance.mp4'
                for($wait=0;$wait -lt 20 -and !(Test-Path -LiteralPath $fixedVideo);$wait++){Start-Sleep -Milliseconds 300}
                if(!(Test-Path -LiteralPath $fixedVideo)){throw 'Falta el MP4 del cronograma.'}
                $fixedBytes=[Convert]::ToBase64String([IO.File]::ReadAllBytes($fixedVideo))
                Read-Js "window.timelineProbe=document.createElement('video');timelineProbe.preload='auto';timelineProbe.src=URL.createObjectURL(new Blob([Uint8Array.from(atob('$fixedBytes'),c=>c.charCodeAt(0))],{type:'video/mp4'}));timelineProbe.load()" | Out-Null
                Wait-Viewer 12 'timelineProbe.readyState>=2 && timelineProbe.videoWidth===320 && Math.abs(timelineProbe.duration-1)<.03' | Out-Null
                if($fixedCamera -cne ((Read-Js 'window.plantaMinimaStatus.camera')|ConvertTo-Json -Compress)){throw 'La exportación temporal movió la cámara.'}
                'PASS avance temporal exportado a MP4 con cámara fija'
            }elseif($progress -match 'no ofrece H\.264|no admite WebCodecs'){
                "OMITIDO MP4 de avance temporal: $progress"
            }else{throw "Falló la exportación MP4 del avance temporal: $progress"}
            Read-Js 'document.querySelector("#reviewClose").click();document.querySelector("#toolbar [data-action=tour]").click();document.querySelector("#toolPopup [data-action=exportTour]").click()' | Out-Null
            Read-Js 'const values=document.querySelectorAll("#reviewBody input[type=number]");values[0].value=10;values[1].value=320;values[2].value=240;document.querySelector("#reviewBody button").click()' | Out-Null
            $videoPath=Join-Path $downloads 'PlantaMinima-recorrido.webm'
            Wait-Viewer 110 'document.querySelector("#reviewStatus").textContent === "Video generado."' | Out-Null
            for($wait=0;$wait -lt 20 -and !(Test-Path -LiteralPath $videoPath);$wait++){Start-Sleep -Milliseconds 300}
            if(!(Test-Path -LiteralPath $videoPath) -or (Get-Item -LiteralPath $videoPath).Length -lt 100) { throw 'Video WebM vacío.' }
            $encoded = [Convert]::ToBase64String([IO.File]::ReadAllBytes($videoPath))
            Read-Js "window.videoProbe=document.createElement('video');videoProbe.preload='auto';videoProbe.src=URL.createObjectURL(new Blob([Uint8Array.from(atob('$encoded'),c=>c.charCodeAt(0))],{type:'video/webm'}));videoProbe.load();" | Out-Null
            Wait-Viewer 12 'window.videoProbe?.readyState >= 2 && videoProbe.videoWidth === 320 && videoProbe.videoHeight === 240 && Math.abs(videoProbe.duration-.3) < .05' | Out-Null
            Read-Js 'document.querySelector("#reviewClose").click()' | Out-Null
            'PASS etiqueta, vista guardada, avance temporal, cantidades y video WebM'
            Read-Js @'
const pick=name=>[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent===name);
document.querySelector("#toolbar [data-action=tour]").click();document.querySelector("#toolPopup [data-action=manageTours]").click();
document.querySelector("#reviewBody input[type=text]").value="Prueba";
pick("Guardar vistas como recorrido").click();
pick("Exportar a Excel").click();
'@ | Out-Null
            $tourFile = Join-Path $downloads 'PlantaMinima-Prueba.xml'
            for($wait=0;$wait -lt 20 -and !(Test-Path -LiteralPath $tourFile);$wait++){Start-Sleep -Milliseconds 300}
            if(!(Test-Path -LiteralPath $tourFile)) { throw 'Falta el recorrido exportado.' }
            Copy-Item -LiteralPath $tourFile -Destination (Join-Path $downloads 'Recorrido-copia.xml')
            Set-Input '#reviewBody input[type=file]' (Join-Path $downloads 'Recorrido-copia.xml')
            Wait-Viewer 12 'document.querySelector("#reviewBody input[type=text]").value==="Prueba"' | Out-Null
            Read-Js '[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Guardar recorrido importado").click()' | Out-Null
            Wait-Viewer 12 'document.querySelector("#reviewStatus").textContent.includes("Ya existe")' | Out-Null
            Read-Js 'document.querySelector("#reviewBody input[type=text]").value="Prueba alternativa";[...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Guardar recorrido importado").click()' | Out-Null
            Wait-Viewer 12 'plantaMinimaStatus.review.tours===2 && plantaMinimaStatus.review.activeTour==="Prueba alternativa" && plantaMinimaStatus.review.views===1' | Out-Null
            if (!(Read-Js 'Object.keys(localStorage).filter(k=>k.startsWith("planta-minima-review:")).some(k=>JSON.parse(localStorage.getItem(k)).tours.length===2)')) { throw 'Los recorridos no se guardaron en la configuración local.' }
            Read-Js 'document.querySelector("#reviewClose").click()' | Out-Null
            'PASS recorridos con nombre, dos colecciones y exportación/importación de Excel'
        }
        if ($RequireNativeStyles) {
            Read-Js 'document.querySelector("#toolbar [data-action=paint]").click(); [...document.querySelectorAll("#reviewBody button")].find(b=>b.textContent==="Atributos personalizados").click()' | Out-Null
            Wait-Viewer 20 '[...document.querySelectorAll("#reviewBody select option")].some(option=>option.textContent==="OP-JNT-STATUS")' | Out-Null
            Read-Js 'const selector=document.querySelector("#reviewBody select");selector.value=[...selector.options].find(o=>o.textContent==="OP-JNT-STATUS").value;document.querySelector("#reviewBody button").click();' | Out-Null
            Wait-Viewer 240 'window.plantaMinimaStatus.review.styled > 1000' | Out-Null
            $styled = Read-Js 'window.plantaMinimaStatus.review.styled'
            Write-Output "PASS OP-JNT-STATUS aplicado a $styled objetos"
            Read-Js 'document.querySelector("#reviewClose").click()' | Out-Null
        }
        if ($RequireMigration) {
            if (!$first.firstDrawing.beforeIndex) { throw 'La primera geometría esperó al índice completo.' }
            Read-Js 'document.querySelector("#toolbar [data-action=walk]").click()' | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=720;y=450;button='left';buttons=1;clickCount=1} | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=720;y=450;button='left';buttons=0;clickCount=1} | Out-Null
            $stand = Wait-Viewer 10 'window.plantaMinimaStatus.walk === "walking"'
            Read-Js 'document.querySelector("#meshView").dispatchEvent(new KeyboardEvent("keydown",{key:"w",bubbles:true}))' | Out-Null
            Start-Sleep -Milliseconds 300
            Read-Js 'document.querySelector("#meshView").dispatchEvent(new KeyboardEvent("keyup",{key:"w",bubbles:true}))' | Out-Null
            $walked = Read-Js 'window.plantaMinimaStatus.camera'
            if ($walked.x -eq $stand.camera.x -and $walked.y -eq $stand.camera.y) { throw 'W no movió la cámara en Caminata.' }
            $wheelDistance=Read-Js 'const before=plantaMinimaStatus.camera;document.querySelector("#meshView").dispatchEvent(new WheelEvent("wheel",{deltaY:-100,bubbles:true,clientX:720,clientY:450}));const after=plantaMinimaStatus.camera;Math.hypot(after.x-before.x,after.y-before.y);'
            if ([Math]::Abs($wheelDistance - .9) -gt .01) { throw 'La rueda no avanzó 0,9 m en Caminata.' }
            Read-Js 'document.querySelector("#toolbar [data-action=walk]").click()' | Out-Null
            'PASS Caminata sobre una superficie y avance con W'
            $styles = Read-Js @'
(() => {
    const select = document.querySelector("#compass"), compass = document.querySelector("#compassView");
    const images = ["needle","ring","arrow","cube"].map(style => {
        select.value = style; select.dispatchEvent(new Event("change")); return compass.toDataURL();
    });
    return !compass.hidden && new Set(images).size === 4 && JSON.parse(localStorage.getItem("planta-minima-web.v1")).compass === "cube";
})()
'@
            if (!$styles) { throw 'Fallaron los estilos o las preferencias de la brújula.' }
            $eye = '(() => {const s=window.plantaMinimaStatus;return viewRay(s.camera,s.camera,60,s.viewport,0,0).origin;})()'
            $beforeNorth = Read-Js $eye
            Read-Js 'document.querySelector("#toolbar [data-action=zoom]").click(); document.querySelector("#toolPopup [data-action=north]").click()' | Out-Null
            $north = Read-Js 'window.plantaMinimaStatus.camera'
            $afterNorth = Read-Js $eye
            if ([Math]::Abs($north.yaw-[Math]::PI) -gt .00001 -or (0..2 | Where-Object { [Math]::Abs($beforeNorth[$_] - $afterNorth[$_]) -gt .00001 })) {
                throw 'Norte movió el ojo de la cámara.'
            }
            'PASS cuatro estilos de brújula y Norte con ojo fijo'
            Read-Js 'document.querySelector("#toolbar [data-action=zoom]").click(); document.querySelector("#toolPopup [data-action=home]").click()' | Out-Null
            $homeScene=Wait-Viewer 60 'window.plantaMinimaStatus.phase === "done" && window.plantaMinimaStatus.camera.yaw === .55'
            if ($RequireNavigationReuse) {
                Read-Js 'document.querySelector("#toolbar [data-action=zoom]").click();document.querySelector("#toolPopup [data-action=home]").click()' | Out-Null
                Start-Sleep -Milliseconds 250
                if((Read-Js 'plantaMinimaStatus.request') -ne $homeScene.request){throw 'Repetir Vista Inicio volvió a preparar el mismo encuadre.'}
                'PASS repetir Vista Inicio conserva la solicitud y los buffers'
            }
            $beforeZoom = Read-Js 'window.plantaMinimaStatus.camera.span'
            Read-Js 'document.querySelector("#toolbar [data-action=zoom]").click(); document.querySelector("#toolPopup [data-action=zoomWindow]").click()' | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mousePressed';x=450;y=290;button='left';buttons=1;clickCount=1} | Out-Null
            Invoke-Cdp 'Input.dispatchMouseEvent' @{type='mouseReleased';x=850;y=620;button='left';buttons=0;clickCount=1} | Out-Null
            Start-Sleep -Milliseconds 400
            $afterZoom = Read-Js 'window.plantaMinimaStatus.camera.span'
            if ($afterZoom -ge $beforeZoom) { throw 'Zoom Ventana no acercó el encuadre.' }
            'PASS Zoom Ventana acerca la vista'
            if ($RequireNavigationReuse) {
                $zoomed=Wait-Viewer 45 "plantaMinimaStatus.request > $($homeScene.request) && plantaMinimaStatus.phase === 'done'"
                if(!$zoomed.scene.incremental -or $zoomed.scene.reusedParts -lt 3000){throw 'Zoom Ventana reconstruyó la escena.'}
                "PASS Zoom Ventana conserva $($zoomed.scene.reusedParts) partes residentes"
            }
            $xml = Read-Js @'
(() => {
    const engine = createFilterEngine();
    const original = {join:"AND",children:[{field:"Name",op:"Contiene",value:"Bomba%"},
        {join:"OR",children:[{field:"Tag",op:"Igual",value:"01"},{field:"Tag",op:"Igual",value:"02"}]}]};
    const imported = parseExcelFilter(excelFilterXml(original,engine),engine);
    return JSON.stringify(imported) === JSON.stringify(original) && engine.compile(imported).test({name:"bomba 2",tag:"02"});
})()
'@
            if (!$xml) { throw 'El filtro de Excel no conservó AND/OR.' }
            Read-Js @"
(() => {
    const d = document.querySelector.bind(document);
    d("#toolbar [data-action=filters]").click(); d("#toolPopup [data-action=filterApply]").click();
    const line = d(".filter-row"), fields = line.querySelectorAll("input"), comparison = line.querySelector("select");
    fields[0].value = "UID"; fields[0].dispatchEvent(new Event("input")); fields[0].focus();
    comparison.value = "Igual"; comparison.dispatchEvent(new Event("change"));
    d("#filterPaste").value = "$Uid" + "\t000138ac-0000-0000-d30a-d37feb69ab04";
    d("#applyFilterPaste").click(); d("#applyFilter").click();
})()
"@ | Out-Null
            Wait-Viewer 40 'window.plantaMinimaStatus.selected === 2 && document.querySelector("#toolbar [data-action=filters]").getAttribute("aria-pressed") === "true"' | Out-Null
            Read-Js 'document.querySelector("#toolbar [data-action=isolate]").click(); document.querySelector("#toolPopup [data-action=only]").click()' | Out-Null
            Wait-Viewer 30 'window.plantaMinimaStatus.isolated === 2' | Out-Null
            Read-Js 'document.querySelector("#toolbar [data-action=isolate]").click(); document.querySelector("#toolPopup [data-action=hide]").click()' | Out-Null
            Wait-Viewer 30 'window.plantaMinimaStatus.hidden === 2 && window.plantaMinimaStatus.selected === 0' | Out-Null
            Read-Js 'document.querySelector("#toolbar [data-action=isolate]").click(); document.querySelector("#toolPopup [data-action=showAll]").click()' | Out-Null
            Wait-Viewer 30 'window.plantaMinimaStatus.hidden === 0 && window.plantaMinimaStatus.isolated === null' | Out-Null
            'PASS importacion compatible con Excel, seleccion multiple y visibilidad'
            Read-Js @'
(() => {
    document.querySelector("#tabSearch").click();
    document.querySelector("#searchUid").value = "PORT%N";
    document.querySelector("#searchForm").requestSubmit();
})()
'@ | Out-Null
            Wait-Viewer 65 '[...document.querySelectorAll("#searchResults button")].some(button => button.dataset.uid === "d6fb1400-a4d7-14e4-6f0b-80e8935e07dd")' | Out-Null
            Read-Js 'document.querySelector("#cancelSearch").click()' | Out-Null
            'PASS búsqueda progresiva por Name con comodín'
        }
        Read-Js 'document.querySelector("#toolbar [data-action=model]").click(); document.querySelector("#toolPopup [data-action=close]").click()' | Out-Null
        Wait-Viewer 12 'window.plantaMinimaStatus?.state === "empty" && window.plantaMinimaStatus?.logo !== null' | Out-Null
        'PASS cierre y retorno al logo giratorio'
    }

    if($RequireSessionLifetime){
        if(!$ViewerUrl){throw 'La prueba del ciclo de vida requiere un lanzador con -ManagedSession.'}
        Wait-Viewer 15 'performance.getEntriesByType("resource").some(item=>new URL(item.name).pathname.startsWith("/api/session/")&&item.responseStatus===204)' | Out-Null
        $service=$ViewerUrl.GetLeftPart([UriPartial]::Authority)
        $headers=@{'X-PlantaMinima-Session'=$ViewerUrl.Fragment.Substring(1)}
        $tab=[Guid]::NewGuid().ToString('N')
        $lease="$service/api/session/$tab"
        $other=Invoke-WebRequest -UseBasicParsing -Method Put -Uri $lease -Headers $headers -TimeoutSec 5
        if($other.StatusCode -ne 204){throw 'No se registró la segunda pestaña.'}
        Invoke-Cdp 'Page.navigate' @{url='about:blank'} | Out-Null
        Start-Sleep -Seconds 17
        if((Invoke-WebRequest -UseBasicParsing -Uri $service -TimeoutSec 5).StatusCode -ne 200){throw 'La segunda pestaña perdió su lector.'}
        Invoke-WebRequest -UseBasicParsing -Method Delete -Uri $lease -Headers $headers -TimeoutSec 5 | Out-Null
        $closed=$false
        for($seconds=0;$seconds -lt 25;$seconds++){
            Start-Sleep -Seconds 1
            $probe=[Net.Sockets.TcpClient]::new()
            try{$probe.Connect($ViewerUrl.Host,$ViewerUrl.Port)}
            catch [Net.Sockets.SocketException]{
                if($_.Exception.SocketErrorCode -eq [Net.Sockets.SocketError]::ConnectionRefused){$closed=$true;break}
                throw
            } finally {$probe.Dispose()}
        }
        if(!$closed){throw 'El lector siguió abierto después de cerrar las dos pestañas.'}
        'PASS el lector sigue disponible con una pestaña abierta y se cierra al salir de la última'
    }
} finally {
    if($ViewerUrl -and $socket.State -eq [Net.WebSockets.WebSocketState]::Open){
        try{Invoke-Cdp 'Page.navigate' @{url='about:blank'} | Out-Null}catch{}
    }
    if($socket.State -eq [Net.WebSockets.WebSocketState]::Open){
        try{Invoke-Cdp 'Browser.close' @{} 1500 | Out-Null}catch{}
    }
    $socket.Dispose()
    if (!$process.HasExited -and !$process.WaitForExit(2000)) { Stop-Process -Id $process.Id -ErrorAction SilentlyContinue }
    $process.Dispose()
    $root = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    $resolved = [IO.Path]::GetFullPath($profile)
    if ((Split-Path -Parent $resolved) -eq $root -and (Split-Path -Leaf $resolved) -match '^PlantaMinima-Web-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
    }
}
