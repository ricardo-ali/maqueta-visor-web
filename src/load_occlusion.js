function createLoadOcclusion(){
    const width=80,height=60,maxTiles=36000;
    const edge=(a,b,x,y)=>(b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]);

    function capture(batch,origin,stable,budget=96){
        const parts=[];
        for(let i=0,start=0;i<batch.partEnds.length&&budget>0;i++){
            const end=batch.partEnds[i],objectId=batch.objectIds[i],partId=batch.partIds[i],at=i*6,b=batch.partBounds;
            if(end>batch.opaque)break;
            const x=b[at+3]-b[at],y=b[at+4]-b[at+1],z=b[at+5]-b[at+2];
            if(Math.max(x*y,y*z,x*z)>=9&&stable(objectId,partId)){
                const {vertices,indices}=batch, faces=[];
                const stride=Math.max(3,Math.ceil((end-start)/384)*3);
                for(let j=start;j<end&&faces.length<Math.min(96,budget);j+=stride){
                    const a=indices[j]*3,c=indices[j+1]*3,d=indices[j+2]*3;
                    const ux=vertices[c]-vertices[a],uy=vertices[c+1]-vertices[a+1],uz=vertices[c+2]-vertices[a+2];
                    const vx=vertices[d]-vertices[a],vy=vertices[d+1]-vertices[a+1],vz=vertices[d+2]-vertices[a+2];
                    const nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
                    if(nx*nx+ny*ny+nz*nz<.64)continue;
                    const points=[a,c,d];
                    if(j+5<end){
                        const next=[indices[j+3]*3,indices[j+4]*3,indices[j+5]*3];
                        const shared=points.filter(index=>next.includes(index));
                        const outside=next.find(index=>!points.includes(index));
                        if(shared.length===2&&outside!==undefined){
                            const delta=nx*(vertices[outside]-vertices[a])+ny*(vertices[outside+1]-vertices[a+1])+nz*(vertices[outside+2]-vertices[a+2]);
                            if(delta*delta<1e-10*(nx*nx+ny*ny+nz*nz)){
                                // Preserve the outside perimeter; screen projection checks convexity.
                                const own=points.find(index=>!shared.includes(index));
                                points.splice(0,3,shared[0],own,shared[1],outside);
                                if(stride===3)j+=3;
                            }
                        }
                    }
                    faces.push(points.map(index=>[
                        vertices[index]+origin[0],vertices[index+1]+origin[1],vertices[index+2]+origin[2]
                    ]));
                }
                if(faces.length){
                    budget-=faces.length;
                    parts.push({objectId,partId,aspect:batch.aspects?.[i]??0,faces,bounds:Array.from(b.subarray(at,at+6),(v,k)=>v+origin[k%3])});
                }
            }
            start=end;
        }
        return parts;
    }

    function mask(camera){
        const {origin,right,up,forward,parallel,horizontal,vertical}=camera.frustum;
        const depths=new Float32Array(width*height);depths.fill(Infinity);
        const xScale=width/(2*(parallel?.[0]??horizontal));
        const yScale=height/(2*(parallel?.[1]??vertical));
        const minimumDepth=Math.max(2,(camera.frustum.distance??0)*.003);
        let tiles=maxTiles,covered=0;
        function project([x,y,z]){
            x-=origin[0];y-=origin[1];z-=origin[2];
            const depth=x*forward[0]+y*forward[1]+z*forward[2];
            if(depth<=minimumDepth)return null;
            const inv=parallel?1:1/depth;
            return [width*.5+(x*right[0]+y*right[1]+z*right[2])*xScale*inv,
                height*.5+(x*up[0]+y*up[1]+z*up[2])*yScale*inv,depth];
        }
        function add(face){
            if(tiles<=0)return;
            const vertices=face.map(project);
            if(vertices.some(vertex=>!vertex))return;
            const area=edge(vertices[0],vertices[1],...vertices[2]);
            if(Math.abs(area)<.1)return;
            if(area<0)vertices.reverse();
            if(vertices.some((a,i)=>edge(a,vertices[(i+1)%vertices.length],...vertices[(i+2)%vertices.length])<=0))return;
            const left=Math.max(0,Math.ceil(Math.min(...vertices.map(v=>v[0]))));
            const right=Math.min(width,Math.floor(Math.max(...vertices.map(v=>v[0]))));
            const bottom=Math.max(0,Math.ceil(Math.min(...vertices.map(v=>v[1]))));
            const top=Math.min(height,Math.floor(Math.max(...vertices.map(v=>v[1]))));
            if(left>=right||bottom>=top)return;
            const cost=(right-left)*(top-bottom);
            if(cost>tiles){tiles=0;return;}
            tiles-=cost;
            const edges=vertices.map((a,i)=>{
                const b=vertices[(i+1)%vertices.length],dx=a[1]-b[1],dy=b[0]-a[0];
                return [dx,dy,a[0]*b[1]-b[0]*a[1]+Math.min(0,dx)+Math.min(0,dy)];
            });
            const [a,b,c]=vertices;
            const value=v=>parallel?v[2]:1/v[2];
            const determinant=edge(a,b,...c), qa=value(a), qb=value(b)-qa,qc=value(c)-qa;
            const gx=(qb*(c[1]-a[1])-qc*(b[1]-a[1]))/determinant;
            const gy=(qc*(b[0]-a[0])-qb*(c[0]-a[0]))/determinant;
            const base=qa-gx*a[0]-gy*a[1]+(parallel?Math.max(0,gx)+Math.max(0,gy):Math.min(0,gx)+Math.min(0,gy));
            for(let y=bottom;y<top;y++)for(let x=left;x<right;x++){
                if(edges.some(([dx,dy,c])=>dx*x+dy*y+c<=.00001))continue;
                const gap=base+x*gx+y*gy,depth=parallel?gap:1/gap;
                if(!(depth>0))continue;
                const at=y*width+x;
                if(depth<depths[at]){
                    if(depths[at]===Infinity)covered++;
                    depths[at]=depth;
                }
            }
        }
        function hides(bounds){
            if(!covered)return false;
            let left=Infinity,bottom=Infinity,right=-Infinity,top=-Infinity,near=Infinity;
            for(let i=0;i<8;i++){
                const p=project([bounds[i&1?3:0],bounds[i&2?4:1],bounds[i&4?5:2]]);
                if(!p)return false;
                left=Math.min(left,p[0]);right=Math.max(right,p[0]);
                bottom=Math.min(bottom,p[1]);top=Math.max(top,p[1]);
                near=Math.min(near,p[2]);
            }
            // Require cover outside the object's projected box, including a one-cell guard.
            left=Math.floor(left)-1;right=Math.floor(right)+1;
            bottom=Math.floor(bottom)-1;top=Math.floor(top)+1;
            if(left<0||right>=width||bottom<0||top>=height||(right-left+1)*(top-bottom+1)>covered)return false;
            const closest=near-Math.max(.025,near*.001);
            for(let y=bottom;y<=top;y++)for(let x=left;x<=right;x++)if(depths[y*width+x]>=closest)return false;
            return true;
        }
        return {add,hides, get covered(){return covered;},get full(){return tiles<=0;}};
    }
    return {capture,mask};
}

if(typeof module==="object"&&module.exports)module.exports=createLoadOcclusion;
