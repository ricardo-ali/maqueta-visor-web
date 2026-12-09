const viewerBackgrounds = {
    blueprint: [.025,.12,.32], original: [146 / 255, 158 / 255, 138 / 255], dark: [.075, .11, .15], light: [.94, .94, .94],
    sky: [135 / 255, 206 / 255, 235 / 255], clouds: [135 / 255, 206 / 255, 235 / 255]
};

function elevationRange(extent,ground){
    const limit=Math.max(5,Math.abs((extent?.[2]??ground)-ground),Math.abs((extent?.[5]??ground)-ground));
    const step=10**Math.floor(Math.log10(limit))/2;
    return Math.ceil(limit/step)*step;
}

function elevationColor(fraction){
    const t=Math.min(1,Math.max(0,fraction));
    return [3,2,1].map(x=>Math.min(1,Math.max(0,1.5-Math.abs(4*t-x))));
}

function cameraAxes({ yaw, pitch }) {
    const x = Math.sin(yaw), y = Math.cos(yaw), z = Math.sin(pitch), r = Math.cos(pitch);
    return { right: [-y, x, 0], up: [-x * z, -y * z, r], eye: [x * r, y * r, z] };
}

function cameraDistance(camera, fov, width, height) {
    return camera.span * height / (2 * width * Math.tan(fov * Math.PI / 360));
}

function resizeCamera(camera, viewport, perspective) {
    const scale = viewport.width / camera.width * (perspective ? camera.height / viewport.height : 1);
    return { ...camera, width: viewport.width, height: viewport.height, span: camera.span * scale };
}

const viewDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const viewTarget = camera => [camera.x, camera.y, camera.z];
const withViewTarget = (camera, p) => ({ ...camera, x: p[0], y: p[1], z: p[2] });
const normalizeYaw = yaw => Math.atan2(Math.sin(yaw), Math.cos(yaw));

function mouseNavigationMode(button, { altKey, shiftKey, ctrlKey }) {
    if (altKey) return "alt-orbit";
    if (button === 1 || shiftKey) return "pan";
    if (button === 2 || ctrlKey) return "look";
    return "orbit";
}

function viewRay(camera, angles, fov, viewport, x, y) {
    const axes = cameraAxes(angles);
    const distance = cameraDistance(camera, fov, viewport.width, viewport.height);
    const unit = camera.span / viewport.width;
    const horizontal = (x - viewport.width / 2) * unit, vertical = (viewport.height / 2 - y) * unit;
    const target=viewTarget(camera), planePoint=target.map((v,i)=>v+axes.right[i]*horizontal+axes.up[i]*vertical);
    const eye=(camera.parallel?planePoint:target).map((v,i)=>v+axes.eye[i]*distance);
    if(camera.parallel)return {axes,distance,origin:eye,direction:axes.eye.map(v=>-v),planePoint};
    const vector = planePoint.map((value,i)=>value-eye[i]);
    const length = Math.hypot(...vector);
    return { axes,distance,origin:eye,direction:vector.map(v=>v/length),planePoint };
}

function projectModelPoint(point,camera,angles,viewport,fov) {
    if(!camera)return null;
    const {right,up,eye}=cameraAxes(angles);
    const offset=point.map((v,i)=>v-viewTarget(camera)[i]);
    const depth=cameraDistance(camera,fov,viewport.width,viewport.height)-viewDot(offset,eye);
    if(depth<=.001)return null;
    const scale=camera.parallel?viewport.width/camera.span:viewport.height/(2*Math.tan(fov*Math.PI/360)*depth);
    const x=viewport.width/2+viewDot(offset,right)*scale, y=viewport.height/2-viewDot(offset,up)*scale;
    return x>=0&&y>=0&&x<=viewport.width&&y<=viewport.height?[x,y]:null;
}

function beginMouseNavigation(camera, angles, mode, ray, pivot) {
    let nextCamera = camera, nextAngles = angles;
    const eye=camera.parallel?viewTarget(camera).map((v,i)=>v+ray.axes.eye[i]*ray.distance):ray.origin;
    if (mode === "alt-orbit" || mode === "wheel-orbit") {
        const offset = eye.map((v, i) => v - pivot[i]);
        const distance = Math.hypot(...offset);
        if (distance > .000001) {
            nextAngles = { yaw: Math.atan2(offset[0], offset[1]), pitch: Math.atan2(offset[2], Math.hypot(offset[0], offset[1])) };
            nextCamera = withViewTarget({ ...camera, span: camera.span * distance / ray.distance }, pivot);
        }
    }
    const relative = viewTarget(camera).map((v, i) => v - pivot[i]);
    return { camera: nextCamera, angles: nextAngles, mode, pivot, eye, distance: ray.distance,
        panScale: Math.max(.000001, ray.distance + viewDot(relative, ray.axes.eye)),
        components: [viewDot(relative, ray.axes.right), viewDot(relative, ray.axes.up), viewDot(relative, ray.axes.eye)] };
}

function moveMouseNavigation(gesture, dx, dy, viewport, gain) {
    const { camera, angles, mode } = gesture;
    if (mode === "pan") {
        const axes = cameraAxes(angles);
        const scale = camera.span / viewport.width * (camera.parallel?1:gesture.panScale/gesture.distance) * gain;
        return { camera: withViewTarget(camera, viewTarget(camera).map((v, i) => v + scale * (dx * axes.right[i] - dy * axes.up[i]))), angles };
    }
    const step = mode === "alt-orbit" ? -.007 : .007;
    const next = { yaw: normalizeYaw(angles.yaw + dx * step * gain),
        pitch: Math.max(-1.52, Math.min(1.52, angles.pitch + dy * step * gain)) };
    const after = cameraAxes(next);
    if (mode === "look") {
        return { camera: withViewTarget(camera, gesture.eye.map((v, i) => v - after.eye[i] * gesture.distance)), angles: next };
    }
    if (mode === "orbit") {
        const [x, y, z] = gesture.components;
        return { camera: withViewTarget(camera, gesture.pivot.map((v, i) => v + x * after.right[i] + y * after.up[i] + z * after.eye[i])), angles: next };
    }
    return { camera, angles: next };
}

function moveKeyboardCamera(camera,angles,viewport,fov,horizontal,vertical,seconds,mode,gain,panDepth){
    const {right,up,eye}=cameraAxes(angles);
    const target=viewTarget(camera);
    if(mode==="travel"){
        const scale=seconds*gain/Math.hypot(horizontal,vertical);
        return {camera:withViewTarget(camera,target.map((value,i)=>value+scale*(right[i]*horizontal+eye[i]*vertical))),angles};
    }
    const pixels=180*seconds*gain, distance=cameraDistance(camera,fov,viewport.width,viewport.height);
    if(mode==="pan"){
        const scale=camera.span/viewport.width*(camera.parallel?1:panDepth/distance)*pixels;
        return {camera:withViewTarget(camera,target.map((value,i)=>value+scale*(right[i]*horizontal-up[i]*vertical))),angles};
    }
    const next={yaw:normalizeYaw(angles.yaw+horizontal*pixels*.007),
        pitch:Math.max(-1.52,Math.min(1.52,angles.pitch+vertical*pixels*.007))};
    const nextEye=cameraAxes(next).eye;
    return {camera:withViewTarget(camera,target.map((value,i)=>value+(eye[i]-nextEye[i])*distance)),angles:next};
}

function wheelDetents(delta, mode, nativeDelta) {
    if (!Number.isFinite(delta) || !delta) return 0;
    if (mode === 1) return -delta / 3;
    if (mode === 2) return -delta;
    // On Windows a discrete notch can provide a 120-unit native delta while the
    // browser reports scroll pixels. Keep fractional travel for smooth inputs.
    const steps = nativeDelta / 120;
    const pixelsPerStep = Math.abs(delta/steps);
    if (Number.isInteger(steps) && steps && Math.sign(steps) === -Math.sign(delta) && pixelsPerStep >= 80 && pixelsPerStep <= 125) {
        return steps;
    }
    return -delta / 100;
}

function mouseWheelTravel(ray, nearest, steps, gain) {
    const step = Number.isFinite(nearest) && nearest >= 0
        ? Math.max(.3, nearest * .15) : Math.min(20, Math.max(.3, ray.distance * .15));
    return steps * Math.max(.3, gain * step);
}

function navigationDepth(camera, angles, viewport, fov, anchor) {
    if (!anchor) return Infinity;
    const { eye } = cameraAxes(angles), distance = cameraDistance(camera, fov, viewport.width, viewport.height);
    return distance + viewDot(viewTarget(camera).map((v, i) => v - anchor[i]), eye);
}

function sceneFrustum(camera, angles, viewport, fov, frame) {
    const { right, up, eye } = cameraAxes(angles);
    const { width, height } = viewport;
    const tangent = Math.tan(fov * Math.PI / 360);
    const distance = cameraDistance(camera, fov, width, height);
    const origin = viewTarget(camera).map((v, i) => v + eye[i] * distance);
    const diameter = frame ? Math.hypot(frame[2] - frame[0], frame[3] - frame[1]) : 0;
    return { origin, right, up, forward: eye.map(value => -value), distance, far: Math.max(1, distance * 9, diameter * 3),
        horizontal: tangent * width / height, vertical: tangent, focal: height / (2 * tangent),
        parallel:camera.parallel?[camera.span/2,camera.span*height/(2*width)]:null };
}

function insideSceneMargin(previous, next, factor = 1) {
    if (!previous || previous.frustum.parallel?.[0]!==next.frustum.parallel?.[0] ||
        previous.frustum.parallel?.[1]!==next.frustum.parallel?.[1] || previous.frustum.focal !== next.frustum.focal ||
        previous.frustum.horizontal !== next.frustum.horizontal) return false;
    const a = previous.frustum, b = next.frustum;
    const margin = Math.min(a.horizontal, a.vertical) * .10 * factor;
    if (viewDot(a.forward, b.forward) < 1 / Math.sqrt(1 + margin * margin)) return false;
    const distance = Math.hypot(b.origin[0] - a.origin[0], b.origin[1] - a.origin[1], b.origin[2] - a.origin[2]);
    return distance <= Math.max(.035, Math.min(previous.depth, next.depth) * margin);
}

function perspectiveSpan(camera, box, angles, fov) {
    const { right, up, eye } = cameraAxes(angles);
    const aspect = camera.width / camera.height, tangent = Math.tan(fov * Math.PI / 360);
    let distance = .001;
    for (const x of [box[0] - camera.x, box[2] - camera.x]) for (const y of [box[1] - camera.y, box[3] - camera.y]) {
        const depth = x * eye[0] + y * eye[1];
        distance = Math.max(distance, depth + 1.1 * Math.abs(x * right[0] + y * right[1]) / (tangent * aspect),
            depth + 1.1 * Math.abs(x * up[0] + y * up[1]) / tangent);
    }
    return distance * (2 * tangent * aspect);
}

// Matches the native periodic, premultiplied cloud tile. Build the lattices
// once so the texture generator never hashes four corners per sampled octave.
function createCloudTexture() {
    const size = 512;
    const levels = [[6, .50], [12, .26], [24, .14], [48, .07], [96, .03]].map(([n, weight]) => {
        const grid = new Float64Array(n * n);
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
            let hash = (Math.imul(x, 0x9e3779b9) + Math.imul(y, 0x85ebca6b) + 9137) >>> 0;
            hash = Math.imul(hash ^ hash >>> 16, 0x7feb352d);
            hash = Math.imul(hash ^ hash >>> 15, 0x846ca68b);
            grid[y * n + x] = ((hash ^ hash >>> 16) >>> 0) / 4294967295;
        }
        return { n, weight, grid };
    });
    function noise(u, v) {
        let value = 0;
        for (const { n, weight, grid } of levels) {
            const x = u * n, y = v * n;
            const fx = Math.floor(x), fy = Math.floor(y);
            let a = x - fx, b = y - fy;
            a = a * a * a * (a * (a * 6 - 15) + 10);
            b = b * b * b * (b * (b * 6 - 15) + 10);
            const i = (fx + n) % n, j = (fy + n) % n;
            const k = (i + 1) % n, l = (j + 1) % n;
            value += weight * ((grid[j * n + i] * (1 - a) + grid[j * n + k] * a) * (1 - b) +
                (grid[l * n + i] * (1 - a) + grid[l * n + k] * a) * b);
        }
        return value;
    }
    const pixels = new Uint8Array(size * size * 4);
    for (let y = 0, p = 0; y < size; y++) for (let x = 0; x < size; x++, p += 4) {
        const u = (x + .5) / size, v = (y + .5) / size;
        const n = noise(u, v), t = Math.max(0, Math.min(1, (n - .47) / .21));
        const alpha = t * t * (3 - 2 * t) * .94;
        if (!alpha) continue;
        const shade = Math.max(.70, Math.min(1, .88 + .10 * n + 2 * (noise(u - .003, v - .004) - n)));
        pixels[p] = Math.round(255 * alpha * shade);
        pixels[p + 1] = Math.round(255 * alpha * Math.min(1, shade + .015));
        pixels[p + 2] = Math.round(255 * alpha * Math.min(1, shade + .035));
        pixels[p + 3] = Math.round(alpha * 255);
    }
    return { size, pixels };
}

const surfaceDepthGLSL = `
// inverseDepth is measured along the view axis, in inverse model metres.
float depthTone(float inverseDepth, float startDepth, float incidence) {
    float fade = max(0., 1. - startDepth * inverseDepth);
    return 1. - .22 * fade * (1. - .75 * clamp(incidence, 0., 1.));
}`;

function createEnvironmentRenderer(gl, programFrom, redraw) {
    const program = programFrom(`#version 300 es
out vec2 screen;
void main() {
    screen=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2))*2.0-1.0;
    gl_Position=vec4(screen,0,1);
}`, `#version 300 es
precision highp float;
in vec2 screen;
out vec4 color;
uniform vec3 forwardAxis,rightAxis,upAxis,solid,groundRgb;
uniform vec2 viewSpan;
uniform bool cloudy,ground,parallel;
uniform float groundDelta,groundOpacity,groundDepthStart;
uniform vec4 cloud0,cloud1;
uniform sampler2D cloudTexture;
${surfaceDepthGLSL}
vec4 layer(vec4 p, vec3 d) {
    float t=p.z/d.z;
    vec2 uv=p.xy+d.xy*t/p.w;
    vec4 c=textureGrad(cloudTexture,uv,dFdx(uv),dFdy(uv));
    return t>0.0?c*smoothstep(.015,.08,abs(d.z))*smoothstep(1.,30.,abs(p.z)):vec4(0);
}

void main() {
    vec3 offset=rightAxis*screen.x*viewSpan.x+upAxis*screen.y*viewSpan.y;
    vec3 d=parallel?forwardAxis:normalize(forwardAxis+offset);
    vec3 rgb=solid;
    if(cloudy) {
        rgb=mix(vec3(.81,.88,.94),vec3(.46,.72,.93),smoothstep(0.0,.85,d.z));
        vec3 safe=d;
        safe.z=abs(d.z)<.002?(d.z<0.0?-.002:.002):d.z;
        vec4 a=layer(cloud0,safe),b=layer(cloud1,safe);
        if(parallel){
            a=layer(cloud0+vec4(offset.xy/cloud0.w,-offset.z,0.),safe);
            b=layer(cloud1+vec4(offset.xy/cloud1.w,-offset.z,0.),safe);
        }
        if(cloud0.z/safe.z>cloud1.z/safe.z) { rgb=a.rgb+rgb*(1.-a.a); rgb=b.rgb+rgb*(1.-b.a); }
        else { rgb=b.rgb+rgb*(1.-b.a); rgb=a.rgb+rgb*(1.-a.a); }
    }
    float groundHeight=groundDelta-(parallel?offset.z:0.);
    if(ground && (groundHeight>0.0?d.z>0.0:d.z<0.0)) {
        vec3 shadedGround = groundRgb;
        if (groundDepthStart > 0.) {
            float inverseDepth = abs(forwardAxis.z + offset.z) / max(abs(groundHeight), .001);
            shadedGround *= depthTone(inverseDepth, groundDepthStart, abs(forwardAxis.z));
        }
        rgb=mix(rgb,shadedGround,groundOpacity);
    }
    color=vec4(rgb,1);
}`);
    const vao = gl.createVertexArray(), texture = gl.createTexture();
    const loc = Object.fromEntries(["forwardAxis", "rightAxis", "upAxis", "solid", "groundRgb", "viewSpan", "cloudy", "ground",
        "groundDelta", "groundOpacity", "groundDepthStart", "parallel", "cloud0", "cloud1", "cloudTexture"].map(name => [name, gl.getUniformLocation(program, name)]));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    let loader = null, cloudReady, finishClouds, disposed = false;
    function loadClouds() {
        if (cloudReady) return cloudReady;
        const source = `const t=(${createCloudTexture.toString()})(); postMessage(t,[t.pixels.buffer]);`;
        const url = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
        try { loader = new Worker(url); }
        finally { URL.revokeObjectURL(url); }
        cloudReady=new Promise(resolve=>{
            finishClouds=resolve;
            loader.onmessage = ({ data }) => {
                loader.terminate();
                if (!disposed && !gl.isContextLost()) {
                    gl.bindTexture(gl.TEXTURE_2D, texture);
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, data.size, data.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data.pixels);
                    gl.generateMipmap(gl.TEXTURE_2D);
                    redraw();
                }
                resolve();
            };
            loader.onerror=()=>{loader.terminate();resolve();};
        });
        return cloudReady;
    }
    function draw(options, camera, axes, distance, aspect, tangent, groundLevel, depthStart) {
        const cloudy = options.background === "clouds";
        if (cloudy) loadClouds();
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.depthMask(false);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(loc.cloudTexture, 0);
        gl.uniform3f(loc.forwardAxis, ...axes.eye.map(v => -v));
        gl.uniform3f(loc.rightAxis, ...axes.right);
        gl.uniform3f(loc.upAxis, ...axes.up);
        gl.uniform1i(loc.parallel,Number(!!camera.parallel));
        gl.uniform2f(loc.viewSpan,camera.parallel?camera.span*.5:tangent*aspect,
            camera.parallel?camera.span*.5/aspect:tangent);
        gl.uniform3f(loc.solid, ...viewerBackgrounds[options.background]);
        const rgb = parseInt(options.groundColor.slice(1), 16);
        const groundRgb=options.textureMode==="height"?elevationColor(.5):options.textureMode==="gray"?[.72,.72,.72]:[(rgb>>>16)/255,(rgb>>>8&255)/255,(rgb&255)/255];
        gl.uniform3f(loc.groundRgb,...groundRgb);
        gl.uniform1i(loc.cloudy, Number(cloudy));
        gl.uniform1i(loc.ground, Number(options.ground));
        const x = camera.x + axes.eye[0] * distance, y = camera.y + axes.eye[1] * distance;
        const height = groundLevel - camera.z - axes.eye[2] * distance;
        const unit = 4096, wrap = value => value - Math.floor(value);
        gl.uniform1f(loc.groundDelta,height);
        gl.uniform1f(loc.groundDepthStart,depthStart);
        gl.uniform1f(loc.groundOpacity,options.groundOpacity??1);
        gl.uniform4f(loc.cloud0, wrap(x / unit), wrap(y / unit), height + 1500, unit);
        gl.uniform4f(loc.cloud1, wrap(x / (unit * 1.7)) + .317, wrap(y / (unit * 1.7)) + .719, height + 2400, unit * 1.7);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.depthMask(true);
        gl.enable(gl.DEPTH_TEST);
    }
    return { draw, loadClouds, abort() { disposed = true; loader?.terminate(); finishClouds?.(); } };
}

if (typeof module === "object" && module.exports) module.exports = {
    cameraAxes,viewRay,resizeCamera,mouseNavigationMode,beginMouseNavigation,moveMouseNavigation,moveKeyboardCamera,wheelDetents, mouseWheelTravel, navigationDepth, sceneFrustum, insideSceneMargin
};
