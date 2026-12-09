function createGeometryRays() {
    function partTree(boxes) {
        const order=Array.from({length:boxes.length/6},(_,i)=>i);
        function split(parts){
            const bounds=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
            for(const part of parts)for(let axis=0;axis<3;axis++){
                const at=part*6+axis;
                bounds[axis]=Math.min(bounds[axis],boxes[at]);
                bounds[axis+3]=Math.max(bounds[axis+3],boxes[at+3]);
            }
            if(parts.length<=12)return {bounds,parts};
            let axis=0;
            for(let i=1;i<3;i++)if(bounds[i+3]-bounds[i]>bounds[axis+3]-bounds[axis])axis=i;
            parts.sort((a,b)=>boxes[a*6+axis]+boxes[a*6+axis+3]-boxes[b*6+axis]-boxes[b*6+axis+3]);
            const mid=parts.length>>>1;
            return {bounds,left:split(parts.slice(0,mid)),right:split(parts.slice(mid))};
        }
        return order.length>=64?split(order):null;
    }

    function collectBounds(vertices, boxes, offset, first, end) {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        for (let p = first; p < end; p += 3) {
            const x = vertices[p], y = vertices[p + 1], z = vertices[p + 2];
            x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z);
            x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z);
        }
        boxes[offset] = x0; boxes[offset + 1] = y0; boxes[offset + 2] = z0;
        boxes[offset + 3] = x1; boxes[offset + 4] = y1; boxes[offset + 5] = z1;
    }

    function entryDistance(box, at, start, direction, inverse) {
        let enter = 0, exit = Infinity;
        for (let axis = 0; axis < 3; axis++) {
            const lo = box[at + axis] - start[axis], hi = box[at + axis + 3] - start[axis];
            if (direction[axis] === 0) {
                if (lo > 0 || hi < 0) return Infinity;
                continue;
            }
            const a = lo * inverse[axis], b = hi * inverse[axis];
            enter = Math.max(enter, Math.min(a, b));
            exit = Math.min(exit, Math.max(a, b));
            if (exit < enter) return Infinity;
        }
        return enter;
    }

    // Native pixel-limit policy. Use a bounding sphere and its near side so a
    // part crossing the eye or the near plane stays eligible.
    function curveDetail(distance=0){
        // Keep fittings in the inspected area and behind the target of the current view.
        return {radius:30+Math.min(30,Math.max(0,distance)),minimum:2};
    }

    function clearNearPlane(batches,eye,axes,depth,horizontal,vertical){
        // The near pyramid fits inside this box. Any overlap keeps the original plane.
        const box=new Float64Array(6);
        for(let i=0;i<3;i++){
            const reach=depth*(Math.abs(axes.right[i])*horizontal+Math.abs(axes.up[i])*vertical);
            const end=eye[i]-axes.eye[i]*depth;
            box[i]=Math.min(eye[i],end-reach);
            box[i+3]=Math.max(eye[i],end+reach);
        }
        const overlaps=(bounds,i)=>bounds[i]<=box[3]&&bounds[i+3]>=box[0]&&
            bounds[i+1]<=box[4]&&bounds[i+4]>=box[1]&&bounds[i+2]<=box[5]&&bounds[i+5]>=box[2];
        for(const batch of batches){
            if(batch.bounds&&!overlaps(batch.bounds,0))continue;
            if(!batch.partBounds)return false;
            for(let i=0;i<batch.partBounds.length;i+=6)if(overlaps(batch.partBounds,i))return false;
        }
        return true;
    }

    function pixelCutoff(eye,forward,pixelsPerDepth,minimum,parallelScale,nearbyCurves){
        if(!(minimum>0))return null;
        const [ex,ey,ez]=eye,[dx,dy,dz]=forward;
        const close=nearbyCurves&&minimum>nearbyCurves.minimum?(box,i)=>{
            const x=Math.max(0,box[i]-ex,ex-box[i+3]);
            const y=Math.max(0,box[i+1]-ey,ey-box[i+4]);
            const z=Math.max(0,box[i+2]-ez,ez-box[i+5]);
            return x*x+y*y+z*z<=nearbyCurves.radius**2;
        }:null;
        if(parallelScale>0){
            const limit2=(minimum/parallelScale)**2;
            const curveLimit2=close?(nearbyCurves.minimum/parallelScale)**2:limit2;
            return (box,i,procedural)=>{
                const size=(box[i+3]-box[i])**2+(box[i+4]-box[i+1])**2+(box[i+5]-box[i+2])**2;
                return size<limit2&&!(procedural&&close&&size>=curveLimit2&&close(box,i));
            };
        }
        // diameter*focal < minimum*(depth-diameter/2), solved for diameter.
        const ratio=minimum/(pixelsPerDepth+minimum*.5);
        const curveRatio=close?nearbyCurves.minimum/(pixelsPerDepth+nearbyCurves.minimum*.5):ratio;
        return (box,i,procedural)=>{
            const x=box[i+3]-box[i],y=box[i+4]-box[i+1],z=box[i+5]-box[i+2];
            const depth=(box[i]+x*.5-ex)*dx+(box[i+1]+y*.5-ey)*dy+(box[i+2]+z*.5-ez)*dz;
            const size=x*x+y*y+z*z, limit=depth*ratio, curveLimit=depth*curveRatio;
            return depth>0&&size<limit*limit&&!(procedural&&close&&size>=curveLimit*curveLimit&&close(box,i));
        };
    }

    function triangles(vertices, indices, first, end, [x, y, z], [dx, dy, dz], best, minimum, hit, canSnap, winner) {
        // Double-sided Moller-Trumbore matches the renderer, including its open surfaces.
        for (let i = first; i < end; i += 3) {
            const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
            const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
            const ux = vertices[b] - ax, uy = vertices[b + 1] - ay, uz = vertices[b + 2] - az;
            const vx = vertices[c] - ax, vy = vertices[c + 1] - ay, vz = vertices[c + 2] - az;
            const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx;
            const determinant = ux * px + uy * py + uz * pz;
            if (Math.abs(determinant) < 1e-15) continue;
            const tx = x - ax, ty = y - ay, tz = z - az;
            const u = (tx * px + ty * py + tz * pz) / determinant;
            if (u < -1e-9 || u > 1 + 1e-9) continue;
            const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux;
            const v = (dx * qx + dy * qy + dz * qz) / determinant;
            if (v < -1e-9 || u + v > 1 + 1e-9) continue;
            const t = (vx * qx + vy * qy + vz * qz) / determinant;
            if (t <= minimum || t > best || t === best && (!winner || winner.at < 0 || i >= winner.at)) continue;
            best = t;
            if(winner)winner.at=i;
            if (hit?.capturePlane) {
                const nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
                hit.plane = Math.abs(nz) > 1e-12 ? [-nx/nz,-ny/nz] : null;
            }
            if (hit?.snap) {
                const point=[x+dx*t,y+dy*t,z+dz*t];
                let closest=Infinity;
                hit.vertex=undefined;
                for(const offset of [a,b,c]){
                    const vertex=vertices.subarray(offset,offset+3);
                    if(canSnap&&!canSnap(vertex))continue;
                    const d=(point[0]-vertex[0])**2+(point[1]-vertex[1])**2+(point[2]-vertex[2])**2;
                    if(d<closest){closest=d;hit.vertex=Array.from(vertex);}
                }
            }
        }
        return best;
    }

    function nearest(batches,origin,ray,opaqueOnly,result,maximum=Infinity,clip,raster,indexLookup){
        if(result){result.vertex=undefined;result.objectId=result.partId=result.bounds=undefined;}
        if(result?.capturePlane){result.plane=null;result.incomplete=false;result.pendingPlane=null;}
        let minimum=.000001;
        if(raster){
            const cosine=ray.direction.reduce((sum,value,i)=>sum+value*raster.forward[i],0);
            if(cosine<=0)return Infinity;
            minimum=Math.max(minimum,raster.near/cosine-1e-9);
            maximum=Math.min(maximum,raster.far/cosine+1e-9);
        }
        if (clip) for (let i=0;i<3;i++) {
            const d=ray.direction[i], x=ray.origin[i];
            if (!d) { if (x<clip[i] || x>clip[i+3]) return Infinity; continue; }
            const a=(clip[i]-x)/d,b=(clip[i+3]-x)/d;
            minimum=Math.max(minimum,Math.min(a,b)-1e-8); maximum=Math.min(maximum,Math.max(a,b)+1e-8);
            if (minimum>=maximum) return Infinity;
        }
        if(minimum>=maximum)return Infinity;
        const start = ray.origin.map((v, i) => v - origin[i]);
        const inverse = ray.direction.map(v => 1 / v);
        const canSnap=result?.snap&&(clip||raster)?vertex=>{
            if(clip&&vertex.some((v,i)=>v+origin[i]<clip[i]-1e-8||v+origin[i]>clip[i+3]+1e-8))return false;
            if(!raster)return true;
            const depth=vertex.reduce((sum,value,i)=>sum+(value-start[i])*raster.forward[i],0);
            return depth>=raster.near-1e-8&&depth<=raster.far+1e-8;
        }:null;
        const candidates = [];
        for (const batch of batches) {
            if(batch.bounds && entryDistance(batch.bounds,0,start,ray.direction,inverse)>=maximum)continue;
            const addPart=i=>{
                const end = batch.partEnds[i];
                if (result?.skipBatch===batch && result.skipPart===i || opaqueOnly && end > batch.opaque || batch.hiddenParts?.has(i)||
                    raster?.cutoff?.(batch.objectBounds??batch.partBounds,i*6,batch.procedural)||
                    (opaqueOnly||raster?.showTransparency===false)&&batch.styledTranslucent?.has(i))return;
                const entry = entryDistance(batch.partBounds, i * 6, start, ray.direction, inverse);
                if (entry < maximum) candidates.push({ batch, first:i?batch.partEnds[i-1]:0, end, entry, part: i });
            };
            if(batch.resource){
                const resource=batch.resource;
                // The shadow sampler must stay bounded even before a pick has warmed the tree.
                if(resource.partTree===undefined&&!result?.capturePlane)resource.partTree=partTree(batch.partBounds);
                if(resource.partTree){
                    const parts=[];
                    const visit=node=>{
                        if(entryDistance(node.bounds,0,start,ray.direction,inverse)>=maximum)return;
                        if(node.parts)parts.push(...node.parts);
                        else {visit(node.left);visit(node.right);}
                    };
                    visit(resource.partTree);
                    parts.sort((a,b)=>a-b);
                    for(const i of parts)addPart(i);
                    continue;
                }
            }
            for(let i=0;i<batch.partEnds.length&&(!opaqueOnly||batch.partEnds[i]<=batch.opaque);i++)addPart(i);
        }
        candidates.sort((a, b) => a.entry - b.entry);
        let best = maximum, testsLeft = result?.triangleLimit ?? Infinity;
        for (const { batch, first, end, entry, part } of candidates) {
            if (entry >= best) break;
            const triangleCount=(end-first)/3;
            const hit=result?.snap || result?.capturePlane ? result : null;
            let distance=best;
            const index=indexLookup?.(batch,part,first,end);
            if(index){
                const {boxes,order,leaves}=index, winner={at:-1};
                const stack=[1,entryDistance(boxes,6,start,ray.direction,inverse)];
                while(stack.length){
                    const enter=stack.pop(), node=stack.pop();
                    if(enter===Infinity||enter>distance)continue;
                    if(node<leaves){
                        const left=node*2, leftDistance=entryDistance(boxes,left*6,start,ray.direction,inverse);
                        const rightDistance=entryDistance(boxes,(left+1)*6,start,ray.direction,inverse);
                        if(leftDistance<=rightDistance){
                            if(rightDistance<Infinity&&rightDistance<=distance)stack.push(left+1,rightDistance);
                            if(leftDistance<Infinity&&leftDistance<=distance)stack.push(left,leftDistance);
                        }else{
                            if(leftDistance<Infinity&&leftDistance<=distance)stack.push(left,leftDistance);
                            if(rightDistance<Infinity&&rightDistance<=distance)stack.push(left+1,rightDistance);
                        }
                        continue;
                    }
                    const from=Math.floor((node-leaves)*triangleCount/leaves);
                    const to=Math.floor((node-leaves+1)*triangleCount/leaves);
                    for(let i=from;i<to;i++){
                        const at=first+order[i]*3;
                        distance=triangles(batch.vertices,batch.indices,at,at+3,start,ray.direction,distance,minimum,hit,canSnap,winner);
                    }
                }
            }else if(result?.planeOffsets && triangleCount>8_192){
                const offsets=result.planeOffsets(batch,part,start);
                if(offsets===undefined){result.pendingPlane={batch,part,first,end};return Infinity;}
                if(!offsets || (testsLeft -= offsets[0].length+offsets[1].length)<0){
                    result.incomplete=true;return Infinity;
                }
                for(const list of offsets)for(const at of list)
                    distance=triangles(batch.vertices,batch.indices,at,at+3,start,ray.direction,distance,minimum,hit,canSnap);
            }else{
                if ((testsLeft -= triangleCount) < 0) { result.incomplete=true; return Infinity; }
                distance=triangles(batch.vertices,batch.indices,first,end,start,ray.direction,best,minimum,hit,canSnap);
            }
            if (distance < best && result) {
                result.objectId=batch.objectIds?.[part]??0xffffffff;
                result.partId=batch.partIds?.[part];
                if(result.capturePart)result.bounds=Array.from(batch.partBounds.subarray(part*6,part*6+6),(v,i)=>v+origin[i%3]);
            }
            best = distance;
        }
        if (result?.vertex) result.vertex=result.vertex.map((v,i)=>v+origin[i]);
        return best < maximum ? best : Infinity;
    }

    return { collectBounds, nearest, pixelCutoff, curveDetail, clearNearPlane };
}

if (typeof module === "object" && module.exports) module.exports = createGeometryRays;
