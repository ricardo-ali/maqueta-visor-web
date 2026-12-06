const compassWidth=136, compassHeight=140;
const compassCubeFaces=[
    ["E",[1,0,0],[0,1,0],[0,0,1]],
    ["O",[-1,0,0],[0,-1,0],[0,0,1]],
    ["",[0,0,1],[-1,0,0],[0,-1,0]],
    ["",[0,0,-1],[-1,0,0],[0,1,0]],
    ["N",[0,1,0],[-1,0,0],[0,0,1]],
    ["S",[0,-1,0],[1,0,0],[0,0,1]]
];
const compassCubeControls=[];
for(const x of [-1,0,1])for(const y of [-1,0,1])for(const z of [-1,0,1]){
    if(Number(x!==0)+Number(y!==0)+Number(z!==0)>=2)compassCubeControls.push([x,y,z]);
}

function compassViewAngles([x,y,z]){
    return {yaw:Math.atan2(x,y),pitch:Math.max(-Math.PI/2+.0001,Math.min(Math.PI/2-.0001,Math.atan2(z,Math.hypot(x,y))))};
}

function compassCubeProject(point, axes){
    return [68+32*viewDot(point,axes.right),62-32*viewDot(point,axes.up)];
}

function compassCubeHit(x,y,axes){
    const visible=compassCubeFaces.filter(([,normal])=>viewDot(normal,axes.eye)>1e-5);
    let best=81, front=-Infinity, control;
    for(const point of compassCubeControls){
        if(!visible.some(([,normal])=>viewDot(normal,point)>0))continue;
        const [px,py]=compassCubeProject(point,axes), d=(px-x)**2+(py-y)**2, depth=viewDot(point,axes.eye);
        if(d<best||(control&&Math.abs(d-best)<1e-9&&depth>front)){best=d;front=depth;control=point;}
    }
    if(control)return control;
    const ray=axes.right.map((value,i)=>value*(x-68)/32+axes.up[i]*(62-y)/32);
    for(const [,normal] of visible){
        const depth=(1-viewDot(normal,ray))/viewDot(normal,axes.eye);
        if(ray.every((value,i)=>Math.abs(value+depth*axes.eye[i])<=1.000001))return normal;
    }
    return null;
}

let compassLandscapes;
function cubeLandscapes(){
    if(compassLandscapes)return compassLandscapes;
    function noise(x,y){
        const hash=(x,y)=>{
            let n=Math.imul(x,0x8da6b343)^Math.imul(y,0xd8163841);
            n=Math.imul(n^(n>>>13),0x85ebca6b);
            return ((n^(n>>>16))&65535)/65535;
        };
        const i=Math.floor(x),j=Math.floor(y),a=x-i,b=y-j,u=a*a*(3-2*a),v=b*b*(3-2*b);
        return (hash(i,j)*(1-u)+hash(i+1,j)*u)*(1-v)+(hash(i,j+1)*(1-u)+hash(i+1,j+1)*u)*v;
    }
    const size=72;
    compassLandscapes=[true,false].map(sky=>{
        const canvas=document.createElement("canvas");canvas.width=canvas.height=size;
        const context=canvas.getContext("2d"), image=context.createImageData(size,size);
        for(let y=0;y<size;y++)for(let x=0;x<size;x++){
            const u=x/size,v=y/size, p=(y*size+x)*4, data=image.data;
            if(sky){
                const density=.60*noise(u*5,v*5)+.27*noise(u*13+3,v*13)+.13*noise(u*31,v*31+7);
                const a=Math.min(1,Math.max(0,(density-.46)*3.8)), cloud=a*a*(3-2*a);
                data[p]=57+187*cloud;data[p+1]=151+98*cloud;data[p+2]=237+18*cloud;
            }else{
                const grain=noise(u*110,v*110), patch=noise(u*14,v*14);
                data[p]=30+66*grain;data[p+1]=65+83*grain+18*patch;data[p+2]=9+25*patch;
            }
            data[p+3]=255;
        }
        context.putImageData(image,0,0);
        return canvas;
    });
    return compassLandscapes;
}

function createCompass(canvas, align) {
    const context = canvas.getContext("2d");
    const originX=68,originY=62;
    let style, yaw, pitch, axes;
    const text = (label, x, y, color = "#f8fafc") => {
        context.fillStyle = color;
        context.fillText(label, x, y);
    };
    function path(points, color) {
        context.beginPath();
        points.forEach(([x, y], i) => i ? context.lineTo(x, y) : context.moveTo(x, y));
        context.closePath();
        context.fillStyle = color;
        context.fill();
    }
    function cube(axes) {
        const visible=compassCubeFaces.filter(([,normal])=>viewDot(normal,axes.eye)>1e-5);
        for(const [label,normal,u,v] of visible){
            const corner=(x,y)=>compassCubeProject(normal.map((n,i)=>n+x*u[i]+y*v[i]),axes);
            const a=corner(-1,1),b=corner(1,1),c=corner(-1,-1);
            context.save();
            context.transform(b[0]-a[0],b[1]-a[1],c[0]-a[0],c[1]-a[1],a[0],a[1]);
            context.fillStyle="#aab3ba";
            context.fillRect(0,0,1,1);
            const shade=.76+.24*Math.max(0,.65*viewDot(normal,axes.up)+.8*viewDot(normal,axes.eye)-.4*viewDot(normal,axes.right));
            if(normal[2]){
                context.drawImage(cubeLandscapes()[normal[2]>0?0:1],.017,.017,.966,.966);
                context.fillStyle="rgba(0,0,0,"+(1-shade)+")";
            }else context.fillStyle="rgb("+[43,47,50].map(value=>Math.round(value*shade)).join(",")+")";
            context.fillRect(.017,.017,.966,.966);
            if(label){
                context.font="bold 0.62px Segoe UI, sans-serif";
                text(label,.5,.54);
            }
            context.restore();
        }
        const controls=compassCubeControls.filter(point=>visible.some(([,normal])=>viewDot(point,normal)>0));
        controls.sort((a,b)=>viewDot(a,axes.eye)-viewDot(b,axes.eye));
        for(const point of controls){
            const [x,y]=compassCubeProject(point,axes);
            const sheen=context.createRadialGradient(x-1.8,y-2.2,.4,x+.5,y+.5,6.4);
            sheen.addColorStop(0,"#f8fafb");sheen.addColorStop(.48,"#c1c6ca");sheen.addColorStop(1,"#858e97");
            context.beginPath();context.arc(x,y,6.4,0,2*Math.PI);context.fillStyle=sheen;context.fill();
        }
    }
    function arrow(style, axes) {
        const project = point => [originX + viewDot(point, axes.right), originY - viewDot(point, axes.up)];
        const faces = [];
        function face(points, color) {
            faces.push({ points, color, depth: points.reduce((depth, point) => depth + viewDot(point, axes.eye), 0) / points.length });
        }
        function prism(outline, bottom, top, base, edge) {
            const a = outline.map(p => [...p, bottom]), b = outline.map(p => [...p, top]);
            face(axes.eye[2] > 0 ? b : a, base);
            for (let i = 0; i < a.length; i++) {
                const j = (i + 1) % a.length;
                face([a[i], a[j], b[j], b[i]], edge);
            }
        }
        if (style === "needle") {
            prism([[0,-39],[9,0],[0,0],[-9,0]], -3, 3, "#222328", "#101013");
            prism([[-9,0],[0,0],[9,0],[0,39]], -3, 3, "#ec3038", "#921a20");
            prism(Array.from({length:16}, (_,i) => [5*Math.cos(i*Math.PI/8),5*Math.sin(i*Math.PI/8)]), -5, 5, "#44464a", "#191a1d");
        } else if (style === "ring") {
            for (let i = 0; i < 32; i++) {
                const a = i*Math.PI/16, b = (i+1)*Math.PI/16;
                const point = (r,t) => [r*Math.cos(t),r*Math.sin(t)];
                prism([point(31,a),point(36,a),point(36,b),point(31,b)], -3, 3, "#acb9c3", "#657787");
            }
            prism([[-10,29],[10,29],[0,44]], -4, 4, "#edb94e", "#9b6725");
        } else {
            prism([[-6,-26],[6,-26],[6,12],[14,12],[0,42],[-14,12],[-6,12]], -5, 5, "#edb94e", "#a16b23");
        }
        faces.sort((a,b) => a.depth - b.depth);
        for (const entry of faces) path(entry.points.map(project), entry.color);
        const [nx, ny] = project(style==="needle"?[0,21,axes.eye[2]>=0?4:-4]:[0,46,axes.eye[2]>=0?8:-8]);
        text("N", nx, ny, style==="needle"?"#ffffff":"#263846");
    }
    function draw(nextStyle, angles, visible) {
        canvas.hidden=!visible;
        if(!visible||!context||style===nextStyle&&yaw===angles.yaw&&pitch===angles.pitch)return;
        style=nextStyle;yaw=angles.yaw;pitch=angles.pitch;axes=cameraAxes(angles);
        canvas.setAttribute("aria-label",style==="cube"?"Cubo de orientación. Elegí una cara, arista o vértice.":"Brújula. Alinear al norte");
        context.clearRect(0,0,compassWidth,compassHeight);
        context.textAlign="center";context.textBaseline="middle";context.font="bold 14px Segoe UI, sans-serif";
        if(style==="cube")cube(axes);else arrow(style,axes);
    }
    canvas.addEventListener("click",event=>{
        if(canvas.hidden||!axes)return;
        if(style!=="cube"){align(null);return;}
        const rect=canvas.getBoundingClientRect();
        const direction=compassCubeHit((event.clientX-rect.left)*compassWidth/rect.width,(event.clientY-rect.top)*compassHeight/rect.height,axes);
        if(direction)align(direction);
    });
    canvas.addEventListener("keydown",event=>{
        if(event.key!=="Enter"&&event.key!==" ")return;
        if(canvas.hidden)return;
        event.preventDefault();align(style==="cube"?[0,1,0]:null);
    });
    return {draw};
}
