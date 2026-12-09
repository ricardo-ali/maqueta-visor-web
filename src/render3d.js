function createFrameTimings(size = 120) {
    const recent = new Float64Array(size);
    let count = 0;
    return {
        add(value) { recent[count++ % size] = value; },
        reset() { count = 0; },
        summary() {
            const sorted = recent.slice(0, Math.min(count, size)).sort();
            if (!sorted.length) return { samples: 0 };
            return { samples: sorted.length, p50Ms: sorted[Math.ceil(sorted.length*.50)-1],
                p95Ms: sorted[Math.ceil(sorted.length*.95)-1], maxMs: sorted.at(-1) };
        }
    };
}

function createMeshRenderer(canvas, onLost, onRestored, measure = false) {
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!gl) throw new Error("WebGL 2 no está disponible en este navegador.");
    let program, view, environment, pendingFrame, raster, smaa;
    let generation=0, streamedBatches=0;
    const gpuFrames = createFrameTimings(), uploadTimes = createFrameTimings(), pendingTimes = [];
    let timerExtension, measuredFrames=0, uploadedBytes=0;
    function finishGpuTimings() {
        if (!pendingTimes.length) return;
        const disjoint = gl.getParameter(timerExtension.GPU_DISJOINT_EXT);
        while (pendingTimes.length) {
            const query = pendingTimes[0];
            if (!disjoint && !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
            pendingTimes.shift();
            if (!disjoint) gpuFrames.add(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
            gl.deleteQuery(query);
        }
    }
    const newScene = origin => ({ origin, generation, batches: [], bytes:0, opaqueCount: 0, upgradedParts: new Map() });
    const archived=[], historyLimit=Math.min(512,Math.max(128,(navigator.deviceMemory||4)*52))*1048576;
    let visible = newScene([0, 0, 0]), staging = null;
    const rays = createGeometryRays(), triangleIndex=measure?createTriangleIndex():null;
    const gpuBuffers=createGpuBufferPool(gl);
    let selected = new Set(), hiddenObjects = new Set(), visibleObjects = null, emphasis = false;
    let drawing = 0, selectionColor, styles = new Map(), clip = null, shownAspects=null, selectedParts=null, partMask=null, neutral=false, fades=false, motion=null;
    let aspectLabels=new Map();
    let lineVao, lineVertices, lineColors, lineCount = 0, lineIdentity, lineOrigin, materials, lineFade=false;
    const textureSlots = new Map();
    let outlineProgram, outlineTarget, outlineLoc, contactShadows;
    const multiDraw=gl.getExtension("WEBGL_multi_draw");
    let drawCounts=new Int32Array(64),drawOffsets=new Int32Array(64);
    const queryOptions=gl.getExtension("WEBGL_debug_renderer_info");
    const queryHardware=!!queryOptions&&!/software|swiftshader|llvmpipe/i.test(gl.getParameter(queryOptions.UNMASKED_RENDERER_WEBGL));
    let sceneSerial=0, occlusionKey, occlusionProgram, occlusionRectangle, pendingOcclusion=[],occluded=new Set();
    let occlusionRefresh=0,occlusionDelay=0,occlusionSince=0;

    function compile(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(log || "No se pudo compilar el shader 3D.");
    }

    function programFrom(vertexSource, fragmentSource) {
        const vertex = compile(gl.VERTEX_SHADER, vertexSource);
        let fragment;
        try { fragment = compile(gl.FRAGMENT_SHADER, fragmentSource); }
        catch (error) { gl.deleteShader(vertex); throw error; }
        const linked = gl.createProgram();
        gl.attachShader(linked, vertex);
        gl.attachShader(linked, fragment);
        gl.linkProgram(linked);
        gl.deleteShader(vertex);
        gl.deleteShader(fragment);
        if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) {
            const error = gl.getProgramInfoLog(linked);
            gl.deleteProgram(linked);
            throw new Error(error || "No se pudo iniciar WebGL.");
        }
        return linked;
    }

    function initialize() {
        program = programFrom(`#version 300 es
layout(location = 0) in vec3 position;
layout(location = 1) in vec4 color;
layout(location = 2) in vec3 normal;
layout(location = 3) in vec2 ribbon;
uniform vec3 pan, right, up, eye;
uniform vec2 projection, lineViewport;
uniform bool drawLines, parallel;
uniform vec3 depthRange;
out vec3 surface;
out vec4 material;
out vec3 smoothNormal;
vec4 project(vec3 position) {
    vec3 p = position - pan;
    float depth = depthRange.x - dot(p,eye);
    return vec4(dot(p,right)*projection.x,dot(p,up)*projection.y,depth*depthRange.y+depthRange.z,parallel?1.:depth);
}
void main() {
    surface = position;
    material = color;
    smoothNormal = normal;
    gl_Position = project(position);
    if (drawLines) {
        vec4 a = gl_Position, b = project(normal);
        float aNear = a.z+a.w, bNear = b.z+b.w;
        if (aNear < 0. && bNear < 0.) {
            gl_Position = vec4(2.,2.,2.,1.);
            return;
        }
        if (aNear < 0.) a = mix(a,b,aNear/(aNear-bNear));
        else if (bNear < 0.) b = mix(b,a,bNear/(bNear-aNear));
        vec2 delta = (b.xy/b.w-a.xy/a.w)*lineViewport;
        vec2 perpendicular = vec2(-delta.y,delta.x) * inversesqrt(max(dot(delta,delta),1e-8));
        a.xy += perpendicular * (ribbon.x*ribbon.y)*a.w/lineViewport;
        gl_Position = a;
    }
}`, `#version 300 es
precision highp float;
in vec3 surface;
in vec4 material;
in vec3 smoothNormal;
uniform bool highlight, emphasis, tintSelection, drawLines, useClip;
uniform vec3 highlightColor;
uniform vec3 clipMin, clipMax, patternOffset, lightDirection, lightEye;
uniform float patternScale;
uniform float ambientLight, surfaceDepthStart;
uniform vec3 eye;
uniform bool naturalLight;
uniform bool overlayDepth;
uniform highp sampler2D lineDepth;
uniform bool hasNormals;
uniform int textureMode;
uniform vec4 heightMap;
uniform vec4 style;
uniform float opacity, styleWeight;
uniform vec3 revealPlane;
uniform vec3 revealOrigin, revealU, revealV;
uniform bool neutral;
uniform highp sampler2DArray materialTextures;
out vec4 pixel;
${surfaceDepthGLSL}
void main() {
    if (drawLines) {
        if(overlayDepth&&gl_FragCoord.z>texelFetch(lineDepth,ivec2(gl_FragCoord.xy),0).r+1e-7)discard;
        pixel=material;
        return;
    }
    if (useClip && (any(lessThan(surface,clipMin)) || any(greaterThan(surface,clipMax)))) discard;
    if(revealPlane.x>0.&&(surface[int(revealPlane.x)-1]-revealPlane.y)*revealPlane.z>0.)discard;
    if(revealPlane.x<0.){
        vec3 delta=surface-revealOrigin;
        float along=dot(delta,revealU);
        if(revealPlane.x==-2.){
            along=atan(along,-dot(delta,revealV));
            if(along<-.00001)along+=6.28318530718;
        }
        if((along-revealPlane.y)*revealPlane.z>0.)discard;
    }
    vec3 face = cross(dFdx(surface), dFdy(surface));
    float faceLength = dot(face,face);
    vec3 n = faceLength > 1e-30 ? face*inversesqrt(faceLength) : vec3(0.,0.,1.);
    if (hasNormals && dot(smoothNormal,smoothNormal) > .01) {
        vec3 unitNormal = normalize(smoothNormal);
        n = dot(n,unitNormal) < 0. ? -unitNormal : unitNormal;
    }
    vec3 base = style.a >= 0. ? style.rgb : material.rgb;
    if (style.a >= 1.) {
        vec3 axis = abs(n), coord = surface * patternScale + patternOffset;
        vec2 uv = axis.z >= max(axis.x,axis.y) ? coord.xy : axis.y >= axis.x ? coord.xz : coord.yz;
        vec4 tile = texture(materialTextures, vec3(uv, style.a-1.));
        if (tile.a > .5) base *= tile.rgb;
    }
    if(style.a>=0.)base=mix(neutral?vec3(.72):material.rgb,base,styleWeight);
    if(textureMode==1){
        float t=clamp(surface.z*heightMap.y+heightMap.x,0.,1.)-.5;
        float d=abs(t);
        float h=.5+sign(t)*min(d*heightMap.z,.5+(d-.5)*heightMap.w);
        base=clamp(vec3(1.5)-abs(4.*h-vec3(3,2,1)),0.,1.);
    }else if(textureMode==2)base=vec3(.72);
    if(neutral && style.a<0.)base=vec3(.72);
    if (highlight && tintSelection) base = highlightColor;
    if (emphasis && !highlight) base = vec3(.64);
    vec3 delta = lightEye-surface;
    vec3 light;
    if (naturalLight && textureMode==0 && !highlight && !emphasis && !neutral && style.a<0.) {
        if (dot(n,delta)<0.) n=-n;
        float sky = .5+.5*n.z;
        vec3 fill = mix(vec3(.96,.88,.80),vec3(.86,.94,1.),sky);
        float sun = clamp(dot(n,lightDirection),0.,1.);
        light = ambientLight*fill+(1.-ambientLight)*(.18+.82*sun);
    } else {
        float illumination=ambientLight+(1.-ambientLight)*(min(abs(dot(n,lightDirection)),1.)+.25)/1.25;
        float viewLength=dot(delta,delta);
        if(ambientLight<1. && viewLength>1e-20) {
            vec3 v=delta*inversesqrt(viewLength);
            if(dot(n,v)<0.) n=-n;
            vec3 halfway=lightDirection+v;
            float squared=dot(halfway,halfway);
            if(squared>1e-20){
                float specular=pow(clamp(dot(n,halfway)*inversesqrt(squared),0.,1.),24.);
                illumination+=.18*(1.-illumination)*specular;
            }
        }
        light=vec3(textureMode==1&&!highlight?1.:min(1.,illumination));
    }
    if (surfaceDepthStart > 0. && !highlight && style.a < 0.) {
        light *= depthTone(gl_FragCoord.w, surfaceDepthStart, abs(dot(n, eye)));
    }
    pixel = vec4(base * light, material.a*opacity);
}`);
        const uniform = name => gl.getUniformLocation(program, name);
        view = { revealOrigin:uniform("revealOrigin"),revealU:uniform("revealU"),revealV:uniform("revealV"),
            pan: uniform("pan"), right: uniform("right"), up: uniform("up"), eye: uniform("eye"),
            projection: uniform("projection"), parallel:uniform("parallel"), depthRange: uniform("depthRange"), highlight: uniform("highlight"), emphasis: uniform("emphasis"), drawLines: uniform("drawLines"),
            highlightColor: uniform("highlightColor"), tintSelection: uniform("tintSelection"), lineViewport: uniform("lineViewport"), useClip: uniform("useClip"),
            lightDirection:uniform("lightDirection"),lightEye:uniform("lightEye"),ambientLight:uniform("ambientLight"),surfaceDepthStart:uniform("surfaceDepthStart"),
            naturalLight:uniform("naturalLight"),hasNormals:uniform("hasNormals"),
            overlayDepth:uniform("overlayDepth"),lineDepth:uniform("lineDepth"),
            textureMode:uniform("textureMode"),heightMap:uniform("heightMap"),clipMin: uniform("clipMin"), clipMax: uniform("clipMax"), style: uniform("style"),styleWeight:uniform("styleWeight"),opacity:uniform("opacity"),neutral:uniform("neutral"), revealPlane:uniform("revealPlane"),patternOffset: uniform("patternOffset"),patternScale:uniform("patternScale"), materialTextures:uniform("materialTextures") };
        gl.activeTexture(gl.TEXTURE1);
        materials=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D_ARRAY,materials);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY,9,gl.RGBA8,256,256,8);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.activeTexture(gl.TEXTURE0);textureSlots.clear();
        for(const item of new Set(styles.values()))prepareMaterial(item);
        lineVao=gl.createVertexArray(); lineVertices=gl.createBuffer(); lineColors=gl.createBuffer();
        gl.bindVertexArray(lineVao);
        gl.bindBuffer(gl.ARRAY_BUFFER,lineVertices);
        for (const [attribute,size,offset] of [[0,3,0],[2,3,12],[3,2,24]]) {
            gl.enableVertexAttribArray(attribute);gl.vertexAttribPointer(attribute,size,gl.FLOAT,false,32,offset);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER,lineColors);
        gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,true,0,0);
        gl.bindVertexArray(null);
        lineIdentity=lineOrigin=undefined;
        environment = createEnvironmentRenderer(gl, programFrom, () => { if (pendingFrame) draw(...pendingFrame); });
        smaa?.dispose();
        smaa=createSmaa(gl,programFrom,()=>{if(pendingFrame)draw(...pendingFrame);});
        outlineProgram=outlineTarget=occlusionProgram=contactShadows=undefined;
        gl.enable(gl.DEPTH_TEST);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    function releaseOutline(){
        if(!outlineTarget)return;
        gl.deleteFramebuffer(outlineTarget.fbo);
        for(const texture of outlineTarget.textures)gl.deleteTexture(texture);
        outlineTarget=null;
    }

    function startOutline(width,height){
        if(width*height*8>256*1024*1024)return false;
        if(!outlineProgram){
            outlineProgram=programFrom(`#version 300 es
void main(){vec2 position=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
gl_Position=vec4(position*2.-1.,0.,1.);}`,`#version 300 es
precision highp float;
uniform sampler2D sceneColor,sceneDepth;
uniform bool blueprint,parallel;
uniform vec2 clipPlanes,viewSpan;
out vec4 pixel;
float linearDepth(float z){
    return parallel?mix(clipPlanes.x,clipPlanes.y,z):clipPlanes.x/max(1.-z+z*(clipPlanes.x/clipPlanes.y),1e-30);
}
vec3 pointAt(ivec2 at,ivec2 size){
    at=clamp(at,ivec2(0),size-1);
    float depth=linearDepth(texelFetch(sceneDepth,at,0).r);
    vec2 xy=(2.*(vec2(at)+.5)/vec2(size)-1.)*viewSpan;
    return vec3(xy*(parallel?1.:depth),depth);
}
vec3 normalAt(ivec2 at,ivec2 size){
    vec3 p=pointAt(at,size),l=pointAt(at-ivec2(1,0),size),r=pointAt(at+ivec2(1,0),size);
    vec3 b=pointAt(at-ivec2(0,1),size),t=pointAt(at+ivec2(0,1),size);
    vec3 dx=abs(l.z-p.z)<abs(r.z-p.z)?p-l:r-p,dy=abs(b.z-p.z)<abs(t.z-p.z)?p-b:t-p;
    vec3 n=cross(dx,dy);
    return n/max(length(n),1e-30);
}
void main(){
    ivec2 at=ivec2(gl_FragCoord.xy),size=textureSize(sceneColor,0);
    vec4 center=texelFetch(sceneColor,at,0);
    float z=texelFetch(sceneDepth,at,0).r,d=z<1.?linearDepth(z):clipPlanes.y,edge=0.;
    if(blueprint){
        vec3 p=vec3(0.),n=vec3(0.);
        if(z<1.){p=pointAt(at,size);n=normalAt(at,size);}
        for(int axis=0;axis<2;axis++){
            ivec2 q=min(at+(axis==0?ivec2(1,0):ivec2(0,1)),size-1);
            float nz=texelFetch(sceneDepth,q,0).r;
            if((z<1.)!=(nz<1.))edge=1.;
            else if(z<1.){
                vec3 delta=pointAt(q,size)-p;
                float gap=abs(dot(n,delta))/max(d,clipPlanes.x);
                edge=max(edge,smoothstep(.0008,.002,gap));
                edge=max(edge,smoothstep(.08,.2,1.-abs(dot(n,normalAt(q,size)))));
            }
        }
        pixel=vec4(mix(vec3(.025,.12,.32),vec3(1.),edge),1.);
    }else{
        vec3 ink=center.rgb;
        float inkDepth=z;
        for(int axis=0;axis<2;axis++){
            ivec2 stepAt=axis==0?ivec2(1,0):ivec2(0,1);
            ivec2 q=min(at+stepAt,size-1);
            float nz=texelFetch(sceneDepth,q,0).r;
            if(z==1.&&nz==1.)continue;
            vec3 color=texelFetch(sceneColor,q,0).rgb;
            // Soften the outside pixel of thin silhouettes. The contour
            // inside the surface keeps its material tone and full contrast.
            float strength=z==1.?.7:1.;
            if(z<1.&&nz<1.){
                float nd=linearDepth(nz);
                float colorEdge=smoothstep(.08,.22,length(center.rgb-color));
                float depthEdge=smoothstep(.01,.035,abs(d-nd)/max(min(d,nd),clipPlanes.x));
                vec3 a=center.rgb/max(.14,max(center.r,max(center.g,center.b)));
                vec3 b=color/max(.14,max(color.r,max(color.g,color.b)));
                colorEdge*=smoothstep(.12,.38,length(a-b));
                float before=texelFetch(sceneDepth,max(at-stepAt,ivec2(0)),0).r;
                if(before<1.){
                    float bend=abs((nd-d)+(linearDepth(before)-d))/max(d,clipPlanes.x);
                    depthEdge=max(depthEdge,.7*smoothstep(.003,.021,bend));
                }
                strength=max(colorEdge,depthEdge);
            }
            float front=min(z,nz);
            // Use the material on the front side of the boundary being drawn.
            if(strength>edge||(strength==edge&&front<inkDepth)){
                edge=strength;
                ink=nz<z?color:center.rgb;
                inkDepth=front;
            }
        }
        pixel=vec4(mix(center.rgb,ink*.68,edge),center.a);
    }
}`);
            outlineLoc=Object.fromEntries(["sceneColor","sceneDepth","blueprint","parallel","clipPlanes","viewSpan"]
                .map(name=>[name,gl.getUniformLocation(outlineProgram,name)]));
        }
        if(outlineTarget?.width===width&&outlineTarget.height===height){gl.bindFramebuffer(gl.FRAMEBUFFER,outlineTarget.fbo);return true;}
        releaseOutline();
        const fbo=gl.createFramebuffer(), textures=[];
        gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
        for(const [format,attachment] of [[gl.RGBA8,gl.COLOR_ATTACHMENT0],[gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT]]){
            const texture=gl.createTexture();textures.push(texture);
            gl.bindTexture(gl.TEXTURE_2D,texture);
            gl.texStorage2D(gl.TEXTURE_2D,1,format,width,height);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
            gl.framebufferTexture2D(gl.FRAMEBUFFER,attachment,gl.TEXTURE_2D,texture,0);
        }
        outlineTarget={fbo,textures,width,height};
        if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE)return true;
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);releaseOutline();return false;
    }

    function compositeOutline(blueprint,near,far,horizontal,vertical,parallel){
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
        gl.useProgram(outlineProgram);gl.bindVertexArray(null);
        gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);
        for(const [i,name] of ["sceneColor","sceneDepth"].entries()){
            const unit=i+2;gl.activeTexture(gl.TEXTURE0+unit);
            gl.bindTexture(gl.TEXTURE_2D,outlineTarget.textures[i]);gl.uniform1i(outlineLoc[name],unit);
        }
        gl.uniform1i(outlineLoc.blueprint,Number(blueprint));
        gl.uniform2f(outlineLoc.clipPlanes,near,far);
        gl.uniform1i(outlineLoc.parallel,Number(!!parallel));
        gl.uniform2f(outlineLoc.viewSpan,horizontal,vertical);
        gl.drawArrays(gl.TRIANGLES,0,3);
        gl.activeTexture(gl.TEXTURE0);gl.enable(gl.DEPTH_TEST);
    }

    function loadMaterial(index) {
        if(textureSlots.has(index))return textureSlots.get(index);
        if(!builtInMaterialTextures[index])return Promise.resolve();
        const texture=materials, image=new Image();
        const ready=new Promise(resolve=>{
            image.onerror=resolve;
            image.onload=()=>{
                if(materials===texture&&!gl.isContextLost()){
                    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D_ARRAY,texture);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,index,256,256,1,gl.RGBA,gl.UNSIGNED_BYTE,image);
                    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);gl.activeTexture(gl.TEXTURE0);
                    if(pendingFrame)draw(...pendingFrame);
                }
                resolve();
            };
        });
        textureSlots.set(index,ready);
        image.src=builtInMaterialTextures[index];
        return ready;
    }

    function prepareMaterial(material){
        if(material[9]){
            let translucent=false;
            for(const [,style] of material[9])if(prepareMaterial(style))translucent=true;
            return translucent;
        }
        if(material[3]>0)loadMaterial(material[3]-1);
        return material[4]<1;
    }

    function release(resource) {
        if (--resource.references) return;
        gl.deleteVertexArray(resource.vao);
        for (const buffer of resource.buffers) gpuBuffers.release(buffer);
    }

    function dispose(scene) {
        for (const {resource} of scene.batches) release(resource);
    }

    function replaceParts(scene,batch,replaced) {
        for (let i=0;i<batch.objectIds.length;i++) {
            const id=batch.objectIds[i], part=batch.partIds[i];
            let entries=scene.upgradedParts.get(id);
            if (!entries) { entries=new Map();scene.upgradedParts.set(id,entries); }
            entries.set(part,batch.resource);
            replaced?.add(id);
        }
    }

    function evict(ids,scene=visible) {
        if(!ids?.length)return;
        sceneSerial++;
        if(scene===visible)contactShadows?.reset();
        const drop=new Set(ids);
        scene.opaqueCount=0;
        scene.batches=scene.batches.filter(batch=>{
            if(drop.has(batch.batchId)){scene.bytes-=batch.resource.bytes;release(batch.resource);return false;}
            scene.opaqueCount+=batch.opaque;return true;
        });
        scene.upgradedParts.clear();
        for(const batch of scene.batches)if(batch.replaces)replaceParts(scene,batch);
        for(const batch of scene.batches) updateRanges(batch,scene);
    }

    const batchIds=scene=>scene.batches.flatMap(batch=>batch.batchId==null?[]:[batch.batchId]);
    function residency() {
        if (visible.generation!==generation||!visible.batches.length) return null;
        return {origin:visible.origin,batches:batchIds(visible),archived:archived.flatMap(batchIds)};
    }

    function archive(scene){
        if(!scene.batches.length||scene.batches[0].batchId==null||scene.bytes>historyLimit){dispose(scene);return;}
        archived.push(scene);
        let total=archived.reduce((bytes,item)=>bytes+item.bytes,0);
        while(total>historyLimit||archived.length>6){
            const oldest=archived.shift();
            total-=oldest.bytes;
            dispose(oldest);
        }
    }

    function resumeZone({x,y,z}){
        const distance=scene=>Math.hypot(x-scene.origin[0],y-scene.origin[1],z-scene.origin[2]);
        if(distance(visible)<4096)return false;
        let nearest=-1,best=4096;
        for(let i=0;i<archived.length;i++){
            const d=distance(archived[i]);
            if(d<best){best=d;nearest=i;}
        }
        if(nearest<0)return false;
        discardStaging();
        const previous=visible;
        visible=archived.splice(nearest,1)[0];
        archive(previous);
        for(const batch of visible.batches)updateRanges(batch,visible);
        raster=null;
        return true;
    }

    function coverage(){
        let parts=0,triangles=0;
        for(const batch of visible.batches){parts+=batch.partEnds?.length??0;triangles+=batch.count/3;}
        return {parts,triangles,occludedBatches:occluded.size};
    }

    function discardStaging() {
        if (staging) dispose(staging);
        staging = null;
    }

    function invalidateModel(){
        generation++;
        discardStaging();
        for(const scene of archived.splice(0))dispose(scene);
    }

    function clear(origin = [0, 0, 0]) {
        sceneSerial++;
        contactShadows?.reset(true);
        triangleIndex?.clear();
        clearOcclusion();
        discardStaging();
        dispose(visible);
        for(const scene of archived.splice(0))dispose(scene);
        gpuBuffers.clear();streamedBatches=0;
        visible = newScene(origin);
    }

    function begin(origin, retain = false, evicted, replaceNodes=false) {
        discardStaging();
        if (retain && visible.generation===generation && visible.origin.every((value,i)=>value===origin[i])) {
            if(replaceNodes){
                staging=newScene(origin);
                staging.bytes=visible.bytes;
                staging.batches=visible.batches.map(batch=>{
                    batch.resource.references++;
                    return {...batch};
                });
                evict(evicted,staging);
            }else evict(evicted);
            return;
        }
        if (visible.batches.length) staging = newScene(origin);
        else visible = newScene(origin);
    }

    function publish(allowEmpty = false) {
        if (!staging) return allowEmpty || visible.batches.length > 0;
        if (!allowEmpty && !staging.batches.length) return false;
        if(staging.generation===visible.generation&&staging.origin.some((value,i)=>value!==visible.origin[i]))archive(visible);
        else dispose(visible);
        visible = staging;
        sceneSerial++;
        staging = null;
        return true;
    }

    function add(batch, upgrade = false, early = false, batchId) {
        if (gl.isContextLost()) return;
        sceneSerial++;
        const uploadStarted = measure ? performance.now() : 0;
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        const buffers = [];
        // Keep transient artwork and the first visible batches on direct buffers.
        const pooling = batchId != null && ++streamedBatches > 6;
        const upload=(target,data)=>{
            const allocation=gpuBuffers.upload(target,data,pooling);
            buffers.push(allocation);
            return allocation.offset;
        };
        function attribute(index,data,size,type,normalized=false) {
            const offset=upload(gl.ARRAY_BUFFER,data);
            gl.enableVertexAttribArray(index);
            gl.vertexAttribPointer(index,size,type,normalized,0,offset);
        }
        attribute(0,batch.vertices,3,gl.FLOAT);
        attribute(1,batch.colors,4,gl.UNSIGNED_BYTE,true);
        if(batch.normals)attribute(2,batch.normals,3,gl.FLOAT);
        const indexOffset=upload(gl.ELEMENT_ARRAY_BUFFER,batch.indices);
        gl.bindVertexArray(null);
        const { vertices, indices, opaque, partBounds, partEnds, objectIds, partIds, aspects, objectBounds, procedural } = batch;
        if (measure && batchId != null) {
            uploadTimes.add(performance.now() - uploadStarted);
            uploadedBytes += vertices.byteLength + indices.byteLength + batch.colors.byteLength + (batch.normals?.byteLength ?? 0);
        }
        const target = staging ?? visible;
        const bytes=vertices.byteLength*2+indices.byteLength*2+batch.colors.byteLength+(batch.normals?.byteLength??0)+
            [partBounds,partEnds,objectIds,partIds,aspects,objectBounds].reduce((size,table)=>size+(table?.byteLength??0),0);
        const indexBytes = indices.BYTES_PER_ELEMENT;
        const indexType = indexBytes === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
        const resource = {vao,buffers,references:0,bytes,indexBytes,indexType,indexOffset};
        const geometry = {batchId,resource,count:indices.length,vertices,indices,opaque,partBounds,partEnds,objectIds,partIds,aspects,objectBounds,procedural,
            replaces:upgrade,hasNormals:!!batch.normals,bounds:batch.bounds};
        function attach(scene) {
            if (upgrade) {
                const replaced = new Set();
                replaceParts(scene,geometry,replaced);
                for (const existing of scene.batches) if (existing.objectIds?.some(id=>replaced.has(id))) updateRanges(existing,scene);
            }
            const entry={...geometry};
            resource.references++;
            updateRanges(entry,scene);
            scene.batches.push(entry);
            scene.bytes+=resource.bytes;
            scene.opaqueCount += batch.opaque;
        }
        attach(target);
        if (early && upgrade && staging && staging.generation===visible.generation && staging.origin.every((value,i)=>value===visible.origin[i])) {
            attach(visible);
            return true;
        }
        return target === visible;
    }

    function updateRanges(batch, scene) {
        batch.ranges = [];
        batch.hiddenParts = null;
        batch.styledTranslucent = null;
        batch.visibilityFades=false;
        const marksSelection = selected.size && (emphasis || selectionColor);
        if (!batch.objectIds || (!marksSelection && !scene.upgradedParts.size && !hiddenObjects.size && !visibleObjects && !styles.size && !shownAspects && !partMask&&!motion)) return;
        for (let i = 0; i < batch.objectIds.length; i++) {
            const id = batch.objectIds[i], replacement=scene.upgradedParts.get(id)?.get(batch.partIds?.[i]);
            const part=batch.partIds?.[i];
            let hiddenByView=hiddenObjects.has(id)||(visibleObjects&&!visibleObjects.has(id))||
                (partMask&&partMask.defaultVisible===!!partMask.exceptions.get(id)?.has(part));
            let visibilityFade;
            if(motion){
                const from=visibleInMotion(motion.data.from,id,part), to=visibleInMotion(motion.data.to,id,part);
                hiddenByView=motion.locked?.has(id)||!from&&!to;
                if(from!==to&&!hiddenByView){visibilityFade=to?1:-1;batch.visibilityFades=true;}
            }
            const hidden = hiddenByView ||
                (replacement && replacement!==batch.resource) || shownAspects?.has(batch.aspects?.[i]??0);
            const aspect=batch.aspects?.[i]??0, style=styles.get(id);
            const material=style?.[9]?materialForAspect(style,aspectLabels.get(aspect),aspect):style;
            const highlighted = !!marksSelection && selected.has(id) && (!selectedParts?.has(id) || selectedParts.get(id).has(batch.partIds[i]));
            const centerline=material?.[7]?.get(batch.partIds?.[i]);
            if (!hidden && !highlighted && !material&&!visibilityFade) continue;
            if (hidden) (batch.hiddenParts ??= new Set()).add(i);
            if(material?.[10]&&material[4]<1)(batch.styledTranslucent??=new Set()).add(i);
            const start = i ? batch.partEnds[i - 1] : 0;
            const last = batch.ranges.at(-1);
            if (last?.[1] === start && last[2] === hidden && last[3] === highlighted && last[4] === material&&last[5]===centerline&&last[6]===visibilityFade) last[1] = batch.partEnds[i];
            else {
                const range=[start,batch.partEnds[i],hidden,highlighted,material,centerline];
                if(visibilityFade)range[6]=visibilityFade;
                batch.ranges.push(range);
            }
        }
    }
    function visibleInMotion(state,id,part){
        return !state.hidden.has(id)&&(!state.only||state.only.has(id))&&
            (!state.parts||state.parts.defaultVisible!==!!state.parts.exceptions.get(id)?.has(part));
    }
    function visibilityTransition(data,mix=1,locked=null){
        if(!data&&!motion)return;
        if(motion&&motion.data===data&&motion.locked===locked){motion.mix=mix;return;}
        motion=data?{data,mix,locked}:null;
        refreshRanges();
    }

    function refreshRanges(ids) {
        if(ids?.size===0)return;
        sceneSerial++;
        contactShadows?.reset();
        const only=ids?.size===1?ids.values().next().value:undefined;
        const needs=batch=>!ids||(only===undefined?batch.objectIds?.some(id=>ids.has(id)):batch.objectIds?.includes(only));
        for (const batch of visible.batches) if(needs(batch))updateRanges(batch,visible);
        if (staging) for (const batch of staging.batches) if(needs(batch))updateRanges(batch,staging);
    }

    function select(ids, parts=null) {
        const previous=selected;
        selected=ids;
        selectedParts=parts;
        if(selectionColor||emphasis) {
            const affected=previous.size+ids.size<=128?new Set([...previous,...ids]):undefined;
            refreshRanges(affected);
        }
    }
    function visibility(hidden, isolated) { hiddenObjects = hidden; visibleObjects = isolated; refreshRanges(); }

    function drawRange(batch, first, end, transparent=false, cutoff=null, fadedOnly=false) {
        if(first>=end)return;
        const {indexBytes,indexType,indexOffset}=batch.resource;
        if(cutoff){
            let part=0;
            while(part<batch.partEnds.length&&batch.partEnds[part]<=first)part++;
            let at=first;
            const grouped=multiDraw&&!batch.ranges.length&&!fadedOnly&&(!emphasis||transparent);
            let ranges=0;
            if(grouped&&drawCounts.length<batch.partEnds.length){
                drawCounts=new Int32Array(batch.partEnds.length);drawOffsets=new Int32Array(batch.partEnds.length);
            }
            function span(from,to){
                if(to<=from)return;
                if(!grouped){drawRange(batch,from,to,transparent,null,fadedOnly);return;}
                drawCounts[ranges]=to-from;drawOffsets[ranges++]=indexOffset+from*indexBytes;
            }
            for(;part<batch.partEnds.length&&at<end;part++){
                const stop=Math.min(end,batch.partEnds[part]);
                if(cutoff(batch.objectBounds??batch.partBounds,part*6,batch.procedural)){
                    span(first,at);
                    first=stop;
                }
                at=stop;
            }
            span(first,end);
            if(grouped&&ranges){
                gl.bindVertexArray(batch.resource.vao);gl.uniform1i(view.hasNormals,Number(batch.hasNormals));
                gl.uniform1f(view.opacity,emphasis?.4:1);
                if(ranges===1)gl.drawElements(gl.TRIANGLES,drawCounts[0],indexType,drawOffsets[0]);
                else multiDraw.multiDrawElementsWEBGL(gl.TRIANGLES,drawCounts,0,indexType,drawOffsets,0,ranges);
            }
            return;
        }
        gl.bindVertexArray(batch.resource.vao);
        gl.uniform1i(view.hasNormals,Number(batch.hasNormals));
        const ranges = batch.ranges, baseOpacity = emphasis ? .4 : 1;
        const drawBase = fadedOnly ? baseOpacity < 1 : transparent || baseOpacity === 1;
        gl.uniform1f(view.opacity,baseOpacity);
        let lo=0, hi=ranges.length;
        while(lo<hi){
            const middle=(lo+hi)>>>1;
            if(ranges[middle][1]<=first)lo=middle+1;
            else hi=middle;
        }
        for (let i=lo;i<ranges.length;i++) {
            const [start, stop, hidden, highlighted, material,centerline,visibilityFade]=ranges[i];
            if (start >= end) break;
            if (drawBase && start > first) gl.drawElements(gl.TRIANGLES, start - first, indexType, indexOffset+first*indexBytes);
            const from = Math.max(start, first);
            first = Math.min(stop, end);
            const weight=visibilityFade?(visibilityFade>0?motion.mix:1-motion.mix):1;
            const opacity=(material?.[4]??1)*(highlighted?1:baseOpacity)*weight;
            if (!hidden && opacity>0 && !(material?.[10]&&material[4]<1&&!raster.showTransparency) &&
                (fadedOnly?opacity<1:(transparent||opacity>=1))) {
                if(opacity!==baseOpacity)gl.uniform1f(view.opacity,opacity);
                if(highlighted)gl.uniform1i(view.highlight,1);
                if (material) {
                    gl.uniform4f(view.style,material[0],material[1],material[2],material[3]);
                    gl.uniform1f(view.styleWeight,material[5]??1);
                    if(material[3]>0){
                        const scale=1/(material[8]??1);
                        gl.uniform1f(view.patternScale,scale);
                        gl.uniform3fv(view.patternOffset,raster.origin.map(value=>(value*scale)%1));
                    }
                    if(centerline){
                        const {first,center,u,v,angle,length,t,reverse}=centerline;
                        gl.uniform3fv(view.revealOrigin,(center??first).map((value,i)=>value-raster.origin[i]));
                        gl.uniform3fv(view.revealU,u);
                        if(v)gl.uniform3fv(view.revealV,v);
                        gl.uniform3f(view.revealPlane,angle?-2:-1,(angle??length)*(reverse?1-t:t),reverse?-1:1);
                    }else if(material[6]){
                        const [axis,cut,sign]=material[6];
                        gl.uniform3f(view.revealPlane,axis+1,cut-raster.origin[axis],sign);
                    }
                    if(material[5]!=null&&material[3]>0)loadMaterial(material[3]-1);
                }
                gl.drawElements(gl.TRIANGLES, first - from, indexType, indexOffset+from*indexBytes);
                if(highlighted)gl.uniform1i(view.highlight,0);
                if (material){
                    gl.uniform4f(view.style,0,0,0,-1);
                    if(material[6])gl.uniform3f(view.revealPlane,0,0,0);
                }
                if(opacity!==baseOpacity)gl.uniform1f(view.opacity,baseOpacity);
            }
        }
        if (drawBase && first < end) gl.drawElements(gl.TRIANGLES, end - first, indexType, indexOffset+first*indexBytes);
    }

    function clearOcclusion(){
        if(occlusionRefresh)cancelAnimationFrame(occlusionRefresh);
        if(occlusionDelay)clearTimeout(occlusionDelay);
        occlusionRefresh=0;
        occlusionDelay=0;
        for(const {query} of pendingOcclusion)gl.deleteQuery(query);
        pendingOcclusion=[];occluded=new Set();occlusionKey=null;
    }

    function occlusionPass(batches,project){
        const revisit=()=>{
            if(!occlusionRefresh)occlusionRefresh=requestAnimationFrame(()=>{
                occlusionRefresh=0;
                if(pendingFrame)draw(...pendingFrame);
            });
        };
        if(pendingOcclusion.length){
            let discovered=false;
            pendingOcclusion=pendingOcclusion.filter(({query,id})=>{
                if(!gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE))return true;
                if(!gl.getQueryParameter(query,gl.QUERY_RESULT)){occluded.add(id);discovered=true;}
                gl.deleteQuery(query);return false;
            });
            if(discovered||pendingOcclusion.length)revisit();
            return;
        }
        if(occluded.probed)return;
        if(performance.now()-occlusionSince<90){
            if(!occlusionDelay)occlusionDelay=setTimeout(()=>{occlusionDelay=0;revisit();},95);
            return;
        }
        occluded.probed=true;
        const candidates=batches.filter(batch=>batch.bounds&&batch.opaque>=18_000&&batch.opaque===batch.count)
            .sort((a,b)=>b.opaque-a.opaque).slice(0,8);
        if(candidates.length<3)return;
        if(!occlusionProgram){
            occlusionProgram=programFrom(`#version 300 es
                uniform vec4 rect;
                uniform float nearest;
                void main(){
                    vec2 corners[4]=vec2[](rect.xy,rect.zy,rect.xw,rect.zw);
                    gl_Position=vec4(corners[gl_VertexID],nearest,1.);
                }`,`#version 300 es
                precision mediump float;
                out vec4 pixel;
                void main(){pixel=vec4(0.);}`);
            occlusionRectangle=[gl.getUniformLocation(occlusionProgram,"rect"),gl.getUniformLocation(occlusionProgram,"nearest")];
        }
        gl.useProgram(occlusionProgram);gl.bindVertexArray(null);
        gl.colorMask(false,false,false,false);gl.depthMask(false);
        for(const batch of candidates){
            const rect=project(batch.bounds);
            if(!rect)continue;
            const query=gl.createQuery();
            gl.uniform4fv(occlusionRectangle[0],rect.slice(0,4));gl.uniform1f(occlusionRectangle[1],rect[4]);
            gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE,query);
            gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
            gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE);
            pendingOcclusion.push({query,id:batch.resource});
        }
        gl.colorMask(true,true,true,true);gl.depthMask(true);gl.useProgram(program);
        if(pendingOcclusion.length)revisit();
    }

    function conservativeScreenBox(bounds,pan,axes,distance,near,far,horizontal,vertical,parallel,width,height){
        let left=Infinity,bottom=Infinity,right=-Infinity,top=-Infinity,closest=Infinity;
        const pad=.0001*(1+Math.hypot(bounds[3]-bounds[0],bounds[4]-bounds[1],bounds[5]-bounds[2]));
        for(let corner=0;corner<8;corner++){
            const p=pan.map((value,i)=>{
                const hi=(corner>>i)&1;
                return bounds[i+hi*3]-value+(hi?pad:-pad);
            });
            const depth=distance-viewDot(p,axes.eye);
            if(depth<=near)return null;
            const w=parallel?1:depth;
            const x=viewDot(p,axes.right)/(w*horizontal), y=viewDot(p,axes.up)/(w*vertical);
            left=Math.min(left,x);right=Math.max(right,x);bottom=Math.min(bottom,y);top=Math.max(top,y);
            closest=Math.min(closest,depth);
        }
        if(closest>=far||left>1||right< -1||bottom>1||top< -1)return null;
        const z=parallel?(2*closest-far-near)/(far-near):(far+near-2*far*near/closest)/(far-near);
        return [Math.max(-1,left-4/width),Math.max(-1,bottom-4/height),Math.min(1,right+4/width),Math.min(1,top+4/height),Math.max(-1,z-.00002)];
    }

    function uploadLines(lines, origin) {
        if (lines === lineIdentity && origin === lineOrigin) return;
        lineIdentity=lines; lineOrigin=origin; lineCount=(lines?.length ?? 0)*6;
        if (!lineCount) return;
        const vertices=new Float32Array(lineCount*8), colors=new Uint8Array(lineCount*4);
        lineFade=false;
        let i=0,c=0;
        for (const {a,b,color,width=1,alpha=1} of lines) {
            if(alpha<1)lineFade=true;
            // At the second endpoint the tangent reverses, so use the opposite side sign.
            for (const corner of [0,1,3,0,3,2]) {
                const end=corner>=2, p=end?b:a, other=end?a:b;
                for(let axis=0;axis<3;axis++)vertices[i++]=p[axis]-origin[axis];
                for(let axis=0;axis<3;axis++)vertices[i++]=other[axis]-origin[axis];
                vertices[i++]=width;
                vertices[i++]=((corner&1)!==0)===end?1:-1;
                colors.set(color,c); colors[c+3]=Math.round(255*alpha); c+=4;
            }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER,lineVertices);gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER,lineColors);gl.bufferData(gl.ARRAY_BUFFER,colors,gl.DYNAMIC_DRAW);
    }

    function inView(bounds,pan,axes,distance,far,horizontal,vertical,parallel) {
        if(!bounds)return true;
        const x=(bounds[0]+bounds[3])*.5-pan[0], y=(bounds[1]+bounds[4])*.5-pan[1], z=(bounds[2]+bounds[5])*.5-pan[2];
        const rx=(bounds[3]-bounds[0])*.5, ry=(bounds[4]-bounds[1])*.5, rz=(bounds[5]-bounds[2])*.5;
        const center=([a,b,c])=>a*x+b*y+c*z;
        const extent=([a,b,c])=>Math.abs(a)*rx+Math.abs(b)*ry+Math.abs(c)*rz;
        const depth=distance-center(axes.eye), depthRadius=extent(axes.eye);
        if(depth+depthRadius<=0 || depth-depthRadius>far)return false;
        const scale=parallel?1:depth+depthRadius;
        return Math.abs(center(axes.right))<=scale*horizontal+extent(axes.right) &&
            Math.abs(center(axes.up))<=scale*vertical+extent(axes.up);
    }

    function drawTransparentParts(batches,forward,cutoff,visibleBox){
        const parts=[];
        let examined=0;
        for(const batch of batches){
            for(let i=batch.partEnds.length-1;i>=0&&batch.partEnds[i]>batch.opaque;i--){
                if(++examined>1024)return false;
                if(batch.hiddenParts?.has(i)||cutoff?.(batch.objectBounds??batch.partBounds,i*6,batch.procedural))continue;
                const at=i*6,b=batch.partBounds;
                if(visibleBox&&!visibleBox(b.subarray(at,at+6)))continue;
                const depth=forward[0]*(b[at]+b[at+3])+forward[1]*(b[at+1]+b[at+4])+forward[2]*(b[at+2]+b[at+5]);
                parts.push({batch,depth,start:i?batch.partEnds[i-1]:0,end:batch.partEnds[i]});
                if(parts.length>512)return false;
            }
        }
        if(parts.length>96){
            let near=Infinity,far=-Infinity;
            for(const {depth} of parts){near=Math.min(near,depth);far=Math.max(far,depth);}
            const scale=11/Math.max(.000001,far-near), layers=Array.from({length:12},()=>new Map());
            for(const part of parts){
                const layer=layers[Math.min(11,Math.floor((part.depth-near)*scale))];
                if(!layer.has(part.batch))layer.set(part.batch,[]);
                layer.get(part.batch).push(part);
            }
            for(let layer=layers.length-1;layer>=0;layer--){
                for(const [batch,items] of layers[layer]){
                    items.sort((a,b)=>b.depth-a.depth||a.start-b.start);
                    for(let i=0;i<items.length;i++){
                        const {start}=items[i];let end=items[i].end;
                        while(items[i+1]?.start===end)end=items[++i].end;
                        drawRange(batch,start,end,true);
                    }
                }
            }
            return true;
        }
        parts.sort((a,b)=>b.depth-a.depth||a.start-b.start);
        for(let i=0;i<parts.length;i++){
            const {batch,start}=parts[i];
            let end=parts[i].end;
            while(parts[i+1]?.batch===batch&&parts[i+1].start===end)end=parts[++i].end;
            drawRange(batch,start,end,true);
        }
        return true;
    }

    function draw(camera, angles, viewport, options, groundLevel, focusDepth = Infinity, viewFar = 0, lines, immediate = false) {
        pendingFrame = [camera,angles,viewport,options,groundLevel,focusDepth,viewFar,lines];
        if (drawing && !immediate) return;
        function display() {
            drawing = 0;
            const [camera,angles,viewport,options,groundLevel,focusDepth,viewFar,lines] = pendingFrame;
            if (canvas.hidden || gl.isContextLost() || !camera) return;
            let gpuQuery;
            if (timerExtension && visible.batches[0]?.batchId != null) {
                finishGpuTimings();
                if (++measuredFrames % 8 === 1 && pendingTimes.length < 4) {
                    gpuQuery = gl.createQuery();
                    if (gpuQuery) gl.beginQuery(timerExtension.TIME_ELAPSED_EXT, gpuQuery);
                }
            }
            const width = Math.round(viewport.width * viewport.ratio);
            const height = Math.round(viewport.height * viewport.ratio);
            if (canvas.width !== width) canvas.width = width;
            if (canvas.height !== height) canvas.height = height;
            gl.viewport(0, 0, width, height);
            gl.depthMask(true);
            const blueprint=options.textureMode==="blueprint";
            const outlined=(blueprint||options.contours)&&visible.batches.length>0&&startOutline(width,height);
            if(!outlined)releaseOutline();
            if(outlined){gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,null);gl.activeTexture(gl.TEXTURE0);}
            const aspects = width / height, tangent = Math.tan(options.fov * Math.PI / 360);
            const distance = cameraDistance(camera, options.fov, width, height);
            const axes = cameraAxes(angles);
            const surfaceDepthStart = options.textureMode === "normal" && !camera.parallel && !emphasis && !neutral && (options.ambient ?? 60) < 100
                ? Math.max(3, distance / 3) : 0;
            if (!blueprint && (options.background === "clouds" || options.ground)) {
                gl.clear(gl.DEPTH_BUFFER_BIT);
                environment.draw(options, camera, axes, distance, aspects, tangent, groundLevel, surfaceDepthStart);
            } else {
                gl.clearColor(...viewerBackgrounds[blueprint?"blueprint":options.background], 1);
                gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            }
            const { batches, origin, opaqueCount } = visible;
            if (!batches.length && !lines?.length) return;
            gl.useProgram(program);
            gl.uniform1i(view.emphasis, Number(emphasis));
            gl.uniform1i(view.neutral,Number(neutral));gl.uniform1f(view.opacity,1);
            gl.uniform1i(view.textureMode,options.textureMode==="height"?1:options.textureMode==="gray"?2:0);
            gl.uniform1f(view.surfaceDepthStart,surfaceDepthStart);
            const span=(options.elevationRange??5)*2,inner=Math.max(1,span/100);
            gl.uniform4f(view.heightMap,.5+(origin[2]-groundLevel)/span,1/span,inner,.25/(.5-.25/inner));
            gl.uniform1i(view.tintSelection, Number(!!selectionColor));
            if (selectionColor) gl.uniform3fv(view.highlightColor, selectionColor);
            gl.uniform1i(view.drawLines,0);gl.uniform1i(view.overlayDepth,0);gl.uniform1i(view.lineDepth,3);
            gl.uniform1i(view.useClip,Number(!!clip));
            if (clip) { gl.uniform3fv(view.clipMin,clip.slice(0,3).map((v,i)=>v-origin[i])); gl.uniform3fv(view.clipMax,clip.slice(3).map((v,i)=>v-origin[i])); }
            gl.uniform4f(view.style,0,0,0,-1);
            gl.uniform1i(view.materialTextures,1);
            const pan=[camera.x-origin[0],camera.y-origin[1],camera.z-origin[2]];
            gl.uniform3fv(view.pan,pan);
            gl.uniform3f(view.right, ...axes.right);
            gl.uniform3f(view.up, ...axes.up);
            gl.uniform3f(view.eye, ...axes.eye);
            const natural=options.lighting==="natural";
            const light=natural||options.lighting==="fixed"?[.4,.5,.8]:axes.eye.map((v,i)=>v*.6+axes.up[i]*.8-axes.right[i]*.4);
            const length=Math.hypot(...light);
            gl.uniform3fv(view.lightDirection,light.map(value=>value/length));
            gl.uniform1f(view.ambientLight,(options.ambient??60)/100);
            gl.uniform1i(view.naturalLight,Number(natural));
            gl.uniform3f(view.lightEye,camera.x-origin[0]+axes.eye[0]*distance,camera.y-origin[1]+axes.eye[1]*distance,camera.z-origin[2]+axes.eye[2]*distance);
            const parallel=!!camera.parallel, horizontal=parallel?camera.span*.5:aspects*tangent, vertical=parallel?horizontal/aspects:tangent;
            gl.uniform1i(view.parallel,Number(parallel));
            gl.uniform2f(view.projection,1/horizontal,1/vertical);
            let near = Math.max(.001, Math.min(distance, Math.max(.3, focusDepth)) * .003);
            const far = Math.max(1, distance * 9, viewFar);
            const inFrame=batches.filter(batch=>inView(batch.bounds,pan,axes,distance,far,horizontal,vertical,parallel));
            const eye=pan.map((value,i)=>value+axes.eye[i]*distance);
            const preciseNear=Math.min(2,distance*.04);
            if(!parallel&&preciseNear>near&&rays.clearNearPlane(inFrame,eye,axes,preciseNear,horizontal,vertical))near=preciseNear;
            gl.uniform3f(view.depthRange,distance,(parallel?2:far+near)/(far-near),parallel?-(far+near)/(far-near):-2*far*near/(far-near));
            const forward=axes.eye.map(value=>-value);
            const cutoff=rays.pixelCutoff(eye,forward,
                viewport.height/(2*tangent),options.minimumPixels,parallel?viewport.width/camera.span:0,rays.curveDetail(distance));
            raster={origin,forward,near,far,cutoff,showTransparency:options.transparency};
            const allowQueries=(!immediate&&queryHardware||options.probeOcclusion===true)&&!clip&&!styles.size&&!emphasis&&!motion&&!blueprint&&inFrame.length>=3;
            const queryKey=allowQueries?[sceneSerial,...origin,...pan,angles.yaw,angles.pitch,distance,near,far,horizontal,vertical,+parallel,width,height,options.minimumPixels].join("/") : null;
            if(queryKey!==occlusionKey){clearOcclusion();occlusionKey=queryKey;occlusionSince=performance.now();}
            gl.disable(gl.BLEND);
            if(!blueprint||outlined){
                if(opaqueCount)for(const batch of inFrame)if(!occluded.has(batch.resource))drawRange(batch,0,batch.opaque,false,cutoff);
                if(allowQueries&&opaqueCount){
                    occlusionPass(inFrame,box=>conservativeScreenBox(box,pan,axes,distance,near,far,horizontal,vertical,parallel,width,height));
                }
                const shadedView=options.textureMode==="normal"||options.textureMode==="gray";
                if (shadedView && options.contactShadows && distance < 70 && !emphasis && !neutral && !clip && !motion && opaqueCount) {
                    contactShadows ??= createContactShadows(gl,programFrom,rays,()=>{if(pendingFrame)draw(...pendingFrame);});
                    contactShadows.prepare(visible,inFrame,eye,forward,cutoff,options.ground?groundLevel-origin[2]:null,sceneSerial);
                    if(contactShadows.draw(pan,axes,distance,near,far,horizontal,vertical,parallel))gl.useProgram(program);
                } else contactShadows?.reset();
                if(options.transparency||fades||emphasis||motion){
                    gl.enable(gl.BLEND);
                    gl.depthMask(false);
                    if(!fades&&!emphasis&&!motion&&options.transparency&&drawTransparentParts(inFrame,forward,cutoff,
                        box=>inView(box,pan,axes,distance,far,horizontal,vertical,parallel))){
                        gl.disable(gl.BLEND);gl.depthMask(true);
                    }else{
                        const depth=batch=>{
                            const b=batch.bounds;
                            return b?forward.reduce((sum,value,i)=>sum+value*(b[i]+b[i+3]),0):0;
                        };
                        const blended=inFrame.filter(batch=>(options.transparency&&batch.count>batch.opaque)||
                            ((fades||emphasis||batch.visibilityFades)&&batch.opaque)).map(batch=>({batch,depth:depth(batch)})).sort((a,b)=>b.depth-a.depth);
                        for(const {batch} of blended){
                            if(fades||emphasis||batch.visibilityFades)drawRange(batch,0,batch.opaque,true,cutoff,true);
                            if(options.transparency)drawRange(batch,batch.opaque,batch.count,true,cutoff);
                        }
                    }
                }
            }
            if(outlined){compositeOutline(blueprint,near,far,horizontal,vertical,parallel);gl.useProgram(program);}
            uploadLines(lines,origin);
            if (lineCount) {
                if(outlined){gl.clear(gl.DEPTH_BUFFER_BIT);gl.uniform1i(view.overlayDepth,1);}
                if(lineFade)gl.enable(gl.BLEND);else gl.disable(gl.BLEND);
                gl.depthMask(!lineFade);gl.uniform1i(view.drawLines,1);
                gl.uniform2f(view.lineViewport,viewport.width,viewport.height);
                gl.depthFunc(gl.LEQUAL);
                gl.bindVertexArray(lineVao); gl.drawArrays(gl.TRIANGLES,0,lineCount);
                gl.depthFunc(gl.LESS);
                if(lineFade){gl.disable(gl.BLEND);gl.depthMask(true);}
            }
            gl.bindVertexArray(null);
            if(batches.length&&(options.smaa===true&&queryHardware||options.probeSmaa===true))smaa.apply(width,height);
            if (gpuQuery) {
                gl.endQuery(timerExtension.TIME_ELAPSED_EXT);
                pendingTimes.push(gpuQuery);
            }
            return inFrame.length;
        }
        if (immediate) { if (drawing) cancelAnimationFrame(drawing); return display(); }
        else drawing=requestAnimationFrame(display);
    }

    initialize();
    if (measure) timerExtension = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    canvas.addEventListener("webglcontextlost", event => {
        event.preventDefault(); pendingTimes.length = 0; timerExtension = null;
        environment.abort(); smaa.dispose(); clear(); onLost();
    });
    canvas.addEventListener("webglcontextrestored", () => {
        initialize();
        if (measure) timerExtension = gl.getExtension("EXT_disjoint_timer_query_webgl2");
        onRestored();
    });
    function hit(ray, opaqueOnly, result, maximum) {
        return rays.nearest(visible.batches,visible.origin,ray,opaqueOnly,result,maximum,clip,
            ray.axes&&raster?.origin===visible.origin?raster:undefined,triangleIndex?.lookup);
    }
    function trace(ray, opaqueOnly, maximum = Infinity, capturePart=false) {
        const result = {capturePart};
        const distance = hit(ray,opaqueOnly,result,maximum);
        return { id: result.objectId === 0xffffffff ? undefined : result.objectId, distance, part:result.partId, bounds:result.bounds };
    }
    function flush(){if(drawing&&pendingFrame)draw(...pendingFrame,true);}
    function sampleColor(x, y) {
        if(gl.isContextLost()||x<0||x>=canvas.width||y<0||y>=canvas.height)return null;
        const pixel=new Uint8Array(4);
        gl.readPixels(x,canvas.height-y-1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        return "#"+Array.from(pixel.subarray(0,3),channel=>channel.toString(16).padStart(2,"0")).join("");
    }
    return { clear, begin, publish, discardStaging, invalidateModel, currentModel:()=>visible.generation===generation,
        residency, resumeZone, coverage, add, draw, flush, hit, trace, sampleColor,smaaStatus:()=>smaa.status(),
        resetTimings() {
            for (const query of pendingTimes.splice(0)) gl.deleteQuery(query);
            gpuFrames.reset(); uploadTimes.reset(); uploadedBytes = measuredFrames = 0;
            contactShadows?.resetTimings();
            gpuBuffers.resetTimings();
        },
        timings() {
            if (timerExtension) finishGpuTimings();
            return { uploadCpu:uploadTimes.summary(), uploadedBytes, drawGpu:timerExtension ? gpuFrames.summary() : null,
                contactShadows:contactShadows?.status()??null,triangleIndex:triangleIndex?.status()??null,gpuBuffers:gpuBuffers.status() };
        },
        warmClouds:()=>environment.loadClouds(),contextLost:()=>gl.isContextLost(),
        canDeferOccluded:()=>!clip&&!styles.size&&!emphasis&&!motion&&!partMask,
        pick: (ray, opaqueOnly) => trace(ray, opaqueOnly).id, select, visibility,visibilityTransition, partVisibility:value=>{partMask=value??null;refreshRanges();}, aspects:value=>{shownAspects=value;refreshRanges();},
        async warmMaterials(values){
            for(const material of new Set(values))prepareMaterial(material);
            await Promise.all(textureSlots.values());
        },
        aspectNames:value=>{aspectLabels=new Map([...value].map(([id,name])=>[id,styleText(name)]));refreshRanges();}, selectionStyle: mode => {
        const color = Object.hasOwn(selectionColors, mode) ? selectionColors[mode] : undefined;
        const changed = !!color !== !!selectionColor;
        selectionColor = color;
        if (changed && !emphasis) refreshRanges(selected);
    },
        setStyles: (value,gray=false) => {
            neutral=gray;
            if(value===styles)return;
            let changed;
            if(styles.size+value.size<=1024){
                changed=new Set();
                for(const [id,color] of styles)if(value.get(id)!==color)changed.add(id);
                for(const [id,color] of value)if(styles.get(id)!==color)changed.add(id);
            }
            styles=value;fades=false;
            for(const color of new Set(value.values()))if(prepareMaterial(color))fades=true;
            refreshRanges(changed);
        }, setClip: value => { clip=value; }, emphasize: value => {
            if (emphasis === value) return;
            emphasis = value;
            if (!selectionColor) refreshRanges(selected);
        } };
}
