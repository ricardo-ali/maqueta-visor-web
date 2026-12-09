function createContactShadows(gl, programFrom, rays, redraw) {
    const limit = 28, range = 42, down = [0, 0, -1];
    const cellSize = 4, gridWidth = 40;
    const instances = new Float32Array(limit * 8), grids=[], empty=[];
    let scene, completed, scheduled = 0, revision = 0, nextUpdate = 0, count = 0, uploaded = false;
    let mesh, preparationMs = 0, longestSliceMs = 0, checks;

    function reset(release=false) {
        if(release)grids.length=0;
        if (scheduled) clearTimeout(scheduled);
        scheduled = 0;
        scene = completed = null;
        count = nextUpdate = 0;
        checks = null;
        uploaded = false;
    }

    function candidates(job, batch, index) {
        if (batch.hiddenParts?.has(index) || batch.styledTranslucent?.has(index)) return;
        const bounds = batch.partBounds, i = index * 6;
        const w = bounds[i+3]-bounds[i], d = bounds[i+4]-bounds[i+1], h = bounds[i+5]-bounds[i+2];
        const short = Math.min(w,d), long = Math.max(w,d);
        if (h < .085 || h < .24 && long > 4 || short < .14 || long > 48 || long > short*7) return;
        if (job.cutoff?.(batch.objectBounds??bounds,i,batch.procedural)) return;
        const x = bounds[i]+w*.5, y = bounds[i+1]+d*.5, z = bounds[i+2];
        const [ex,ey,ez] = job.eye;
        const dx = Math.max(0, Math.abs(x-ex)-w*.5), dy = Math.max(0, Math.abs(y-ey)-d*.5);
        const distance = dx*dx+dy*dy+(z-ez)**2;
        if (distance >= range*range) return;
        const score = distance / (.25 + Math.min(8,short));
        if (job.nearby.length === limit*3 && score >= job.nearby.at(-1).score) return;
        const candidate = {batch,index,x,y,z,w,d,score,distance};
        let iInsert = job.nearby.length;
        while (iInsert && job.nearby[iInsert-1].score > score) iInsert--;
        job.nearby.splice(iInsert,0,candidate);
        if (job.nearby.length > limit*3) job.nearby.pop();
    }


    function indexFor(batch,part,[x,y]) {
        const resource=batch.resource??batch, cellX=Math.floor(x/cellSize), cellY=Math.floor(y/cellSize);
        return grids.find(index=>index.resource===resource&&index.part===part&&
            cellX>=index.x&&cellX<index.x+gridWidth&&cellY>=index.y&&cellY<index.y+gridWidth);
    }

    function indexOffsets(batch,part,point) {
        const index=indexFor(batch,part,point);
        if (!index?.ready) return undefined;
        if (index.failed) return null;
        const at=(Math.floor(point[1]/cellSize)-index.y)*gridWidth+Math.floor(point[0]/cellSize)-index.x;
        return [index.cells.get(at)??empty,index.wide];
    }

    function buildIndex(job,pending,point) {
        const {batch,part,first,end}=pending;
        let index=indexFor(batch,part,point);
        if (index) return index;
        if (job.checks.indexes >= 8) return null;
        job.checks.indexes++;
        index={resource:batch.resource??batch,part,batch,x:Math.floor(point[0]/cellSize)-gridWidth/2,y:Math.floor(point[1]/cellSize)-gridWidth/2,
            cursor:first,end,cells:new Map(),wide:[],references:0,ready:false,failed:false};
        grids.push(index);
        if(grids.length>8)grids.shift();
        return index;
    }

    function advanceIndex(index,until) {
        const {vertices,indices}=index.batch;
        while(index.cursor<index.end) {
            const at=index.cursor;
            index.cursor+=3;
            const a=indices[at]*3,b=indices[at+1]*3,c=indices[at+2]*3;
            const x0=Math.max(0,Math.floor(Math.min(vertices[a],vertices[b],vertices[c])/cellSize)-index.x);
            const x1=Math.min(gridWidth-1,Math.floor(Math.max(vertices[a],vertices[b],vertices[c])/cellSize)-index.x);
            const y0=Math.max(0,Math.floor(Math.min(vertices[a+1],vertices[b+1],vertices[c+1])/cellSize)-index.y);
            const y1=Math.min(gridWidth-1,Math.floor(Math.max(vertices[a+1],vertices[b+1],vertices[c+1])/cellSize)-index.y);
            if(x0<=x1&&y0<=y1){
                const cells=(x1-x0+1)*(y1-y0+1);
                if(cells>18){index.wide.push(at);index.references++;}
                else{
                    index.references+=cells;
                    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
                        const key=y*gridWidth+x, list=index.cells.get(key);
                        if(list)list.push(at);else index.cells.set(key,[at]);
                    }
                }
                if(index.references>100_000){index.failed=true;index.wide.length=0;index.cells.clear();break;}
            }
            if(at%(256*3)===0&&performance.now()>=until)return;
        }
        index.ready=true;
        index.batch=null;
    }

    function groundAt(job, caster, x, y, z) {
        const height = .055, drop = .30;
        const [ox,oy,oz] = job.scene.origin;
        const ray = {origin:[x+ox,y+oy,z+oz+height], direction:down};
        const result = {capturePlane:true, skipBatch:caster.batch, skipPart:caster.index, triangleLimit:10_000,planeOffsets:indexOffsets};
        const hit = rays.nearest(job.batches,job.scene.origin,ray,true,result,drop);
        if(result.pendingPlane){
            const index=buildIndex(job,result.pendingPlane,[x,y]);
            if(index){job.index=index;return undefined;}
            job.checks.limited++;
            return null;
        }
        if (result.incomplete) { job.checks.limited++; return null; }
        if (Number.isFinite(hit)) {
            if (!result.plane || Math.hypot(...result.plane) > .18) return null;
            return [z+height-hit,...result.plane];
        }
        return job.ground != null && job.ground <= z+height && job.ground > z+height-drop ? [job.ground,0,0] : null;
    }

    function* place(job, caster) {
        const {x,y,z,w,d,distance} = caster;
        job.checks.supports++;
        let plane;
        while((plane=groundAt(job,caster,x,y,z))===undefined)yield;
        if (!plane || plane[0] >= job.eye[2]) return;
        job.checks.onSurface++;
        const [elevation,slopeX,slopeY] = plane;
        for (let i=0;i<job.count*8;i+=8) {
            const radius=Math.min(w*.3,d*.3,job.instances[i+4]*.4,job.instances[i+5]*.4);
            if ((x-job.instances[i])**2+(y-job.instances[i+1])**2 < radius**2 &&
                Math.abs(elevation-job.instances[i+2]) < .08) return;
        }
        yield;
        const rx = w*.72+.08, ry = d*.72+.08;
        // Keep the verified sections when a platform changes elevation at an edge.
        let footprint=0;
        for (const signX of [-1,1]) for (const signY of [-1,1]) {
            const dx=rx*signX, dy=ry*signY, expected=elevation+slopeX*dx+slopeY*dy;
            let sample;
            while((sample=groundAt(job,caster,x+dx,y+dy,expected))===undefined)yield;
            if (sample && Math.abs(sample[0]-expected) <= .024)
                footprint |= 1<<((signX>0?2:0)+(signY>0?1:0));
            yield;
        }
        if(footprint===0){job.checks.edge++;return;}
        if(footprint!==15)job.checks.partial++;
        const fade = Math.min(1,(range-Math.sqrt(distance))/9);
        const i = job.count++ * 8;
        // The integer and fractional components carry the footprint and opacity.
        job.instances.set([x,y,elevation+.006,footprint+.64*fade,rx,ry,slopeX,slopeY],i);
    }

    function schedule(job) {
        scheduled = setTimeout(() => {
            scheduled = 0;
            if (scene !== job.scene) return;
            const started = performance.now(), until = started+1.35;
            while (job.batch < job.batches.length) {
                const batch = job.batches[job.batch];
                const end = Math.min(batch.partEnds.length,job.part+64);
                while (job.part < end && batch.partEnds[job.part] <= batch.opaque)
                    candidates(job,batch,job.part++);
                if (job.part >= batch.partEnds.length || batch.partEnds[job.part] > batch.opaque) {
                    job.batch++; job.part=0;
                }
                if (performance.now() >= until) break;
            }
            if (job.batch === job.batches.length) {
                while ((job.probe || job.cursor < job.nearby.length) && job.count < limit && performance.now() < until) {
                    if(job.index){
                        advanceIndex(job.index,until);
                        if(!job.index.ready||performance.now()>=until)break;
                        job.index=null;
                    }
                    job.probe ??= place(job,job.nearby[job.cursor++]);
                    if (job.probe.next().done) job.probe=null;
                }
            }
            const elapsed = performance.now()-started;
            preparationMs += elapsed;
            longestSliceMs = Math.max(longestSliceMs,elapsed);
            if (job.batch < job.batches.length || (job.probe || job.cursor < job.nearby.length) && job.count < limit) {
                schedule(job);
                return;
            }
            const previous = count;
            count = job.count;
            checks = job.checks;
            instances.set(job.instances.subarray(0,count*8));
            completed = {eye:job.eye,direction:job.direction,ground:job.ground};
            uploaded = false;
            if (previous || count) redraw();
        },16);
    }

    function prepare(visible, batches, eye, direction, cutoff, ground, serial) {
        if (scene !== visible || (completed && ground !== completed.ground)) {
            reset();
            scene = visible;
        }
        const now = performance.now();
        if (scheduled || now < nextUpdate) return;
        if (completed && revision === serial &&
            completed.eye.every((value,i)=>Math.abs(value-eye[i]) < 3) &&
            completed.direction.every((value,i)=>Math.abs(value-direction[i]) < .18)) return;
        revision = serial;
        nextUpdate = now+350;
        schedule({scene,batches,eye,direction,cutoff,ground,nearby:[],batch:0,part:0,cursor:0,count:0,
            checks:{supports:0,onSurface:0,edge:0,partial:0,limited:0,indexes:0},instances:new Float32Array(limit*8)});
    }

    function initialize() {
        const program=programFrom(`#version 300 es
layout(location=0) in vec4 positionStrength;
layout(location=1) in vec4 radiusSlope;
uniform vec3 pan, rightAxis, upAxis, eyeAxis, depthRange;
uniform vec2 projection;
uniform bool parallel;
out vec2 local;
flat out float strength;
flat out highp int footprint;
void main() {
    local=vec2(float((gl_VertexID&1)*2-1),float((gl_VertexID>>1)*2-1));
    footprint=int(positionStrength.w);
    strength=fract(positionStrength.w);
    vec2 shift=local*radiusSlope.xy;
    vec3 p=positionStrength.xyz+vec3(shift,dot(shift,radiusSlope.zw))-pan;
    float depth=depthRange.x-dot(p,eyeAxis);
    gl_Position=vec4(dot(p,rightAxis)*projection.x,dot(p,upAxis)*projection.y,depth*depthRange.y+depthRange.z,parallel?1.:depth);
}`,`#version 300 es
precision highp float;
in vec2 local;
flat in float strength;
flat in highp int footprint;
out vec4 pixel;
void main() {
    float fade=max(0.,1.-dot(local,local));
    if (footprint != 15) {
        int section=(local.x>=0.?2:0)+(local.y>=0.?1:0);
        if ((footprint & (1<<section))==0) discard;
        if ((footprint & (1<<(section^2)))==0) fade*=smoothstep(0.,.26,abs(local.x));
        if ((footprint & (1<<(section^1)))==0) fade*=smoothstep(0.,.26,abs(local.y));
    }
    pixel=vec4(0.,0.,0.,strength*fade*(.65+.35*fade));
}`);
        const vao=gl.createVertexArray(), buffer=gl.createBuffer();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        gl.bufferData(gl.ARRAY_BUFFER,instances.byteLength,gl.DYNAMIC_DRAW);
        for (let i=0;i<2;i++) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i,4,gl.FLOAT,false,32,i*16);
            gl.vertexAttribDivisor(i,1);
        }
        const uniforms=Object.fromEntries(["pan","rightAxis","upAxis","eyeAxis","depthRange","projection","parallel"]
            .map(name=>[name,gl.getUniformLocation(program,name)]));
        return {program,vao,buffer,uniforms};
    }

    function draw(pan,axes,distance,near,far,horizontal,vertical,parallel) {
        if (!count) return false;
        mesh ??= initialize();
        const {program,vao,buffer,uniforms} = mesh;
        if (!uploaded) {
            gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
            gl.bufferSubData(gl.ARRAY_BUFFER,0,instances,0,count*8);
            uploaded=true;
        }
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.uniform3fv(uniforms.pan,pan);
        gl.uniform3fv(uniforms.rightAxis,axes.right);
        gl.uniform3fv(uniforms.upAxis,axes.up);
        gl.uniform3fv(uniforms.eyeAxis,axes.eye);
        gl.uniform3f(uniforms.depthRange,distance,(parallel?2:far+near)/(far-near),parallel?-(far+near)/(far-near):-2*far*near/(far-near));
        gl.uniform1i(uniforms.parallel,Number(parallel));
        gl.uniform2f(uniforms.projection,1/horizontal,1/vertical);
        gl.enable(gl.BLEND);
        gl.depthMask(false);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        return true;
    }

    return { prepare, draw, reset,
        resetTimings(){preparationMs=longestSliceMs=0;},
        status:()=>({count,preparationMs,longestSliceMs,checks}) };
}
