function createSmaa(gl, programFrom, redraw) {
    const vertex=[
        "out vec2 uv;out vec4 offset[3];void main(){SMAAEdgeDetectionVS(position(),offset);}",
        "out vec2 uv;out vec2 pixel;out vec4 offset[3];void main(){SMAABlendingWeightCalculationVS(position(),pixel,offset);}",
        "out vec2 uv;out vec4 offset;void main(){SMAANeighborhoodBlendingVS(position(),offset);}"
    ];
    const fragment=[
        "in vec2 uv;in vec4 offset[3];uniform sampler2D image;out vec4 result;void main(){result=vec4(SMAALumaEdgeDetectionPS(uv,offset,image),0.,0.);}",
        "in vec2 uv;in vec2 pixel;in vec4 offset[3];uniform sampler2D edges,area,search;out vec4 result;void main(){result=SMAABlendingWeightCalculationPS(uv,pixel,offset,edges,area,search,vec4(0.));}",
        "in vec2 uv;in vec4 offset;uniform sampler2D image,blendWeights;out vec4 result;void main(){result=SMAANeighborhoodBlendingPS(uv,offset,image,blendWeights);}"
    ];
    const names=[["image"],["edges","area","search"],["image","blendWeights"]];
    let lookups=[],passes=[],target,preparing=false,failure="",closed=false,applied=0;

    function texture(w,h,internal,format,data=null){
        const id=gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D,id);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D,0,internal,w,h,0,format,gl.UNSIGNED_BYTE,data);
        return id;
    }
    function releaseTarget(){
        if(!target)return;
        for(const texture of target.textures)gl.deleteTexture(texture);
        for(const fbo of target.fbos)gl.deleteFramebuffer(fbo);
        target=null;
    }
    function dispose(){
        closed=true;
        releaseTarget();
        for(const {program} of passes)gl.deleteProgram(program);
        for(const lookup of lookups)gl.deleteTexture(lookup);
        passes=[];lookups=[];
    }
    async function prepare(){
        preparing=true;
        try{
            const bytes=Uint8Array.from(atob(smaaAssets.tables),value=>value.charCodeAt(0));
            const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
            const tables=new Uint8Array(await new Response(stream).arrayBuffer());
            if(closed||gl.isContextLost())return;
            if(tables.length!==180224)throw new Error("Tablas SMAA inválidas.");
            const prefix="#version 300 es\nprecision highp float;\nprecision highp int;\n#define SMAA_GLSL_3 1\n#define SMAA_PRESET_HIGH 1\nuniform vec4 metrics;\n#define SMAA_RT_METRICS metrics\n";
            const source=smaaAssets.shader;
            for(let i=0;i<3;i++){
                const setup="vec2 position(){uv=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(uv*2.-1.,0.,1.);return uv;}";
                const output=vertex[i], main=output.indexOf("void main");
                const program=programFrom(prefix+"#define SMAA_INCLUDE_VS 1\n#define SMAA_INCLUDE_PS 0\n"+source+"\n"+
                    output.slice(0,main)+setup+output.slice(main),
                    prefix+"#define SMAA_INCLUDE_VS 0\n#define SMAA_INCLUDE_PS 1\n"+source+"\n"+fragment[i]);
                passes.push({program,metrics:gl.getUniformLocation(program,"metrics"),images:names[i].map(name=>gl.getUniformLocation(program,name))});
            }
            gl.activeTexture(gl.TEXTURE0);
            lookups.push(texture(160,560,gl.RG8,gl.RG,tables.subarray(0,179200)));
            lookups.push(texture(64,16,gl.R8,gl.RED,tables.subarray(179200)));
            if(gl.getError()!==gl.NO_ERROR)throw new Error("Texturas SMAA no disponibles.");
            redraw();
        }catch(error){failure=error.message;dispose();}
    }
    function apply(w,h){
        if(failure||closed||w<2||h<2)return false;
        if(w*h*12>128*1024*1024){releaseTarget();return false;}
        if(!lookups.length){
            if(!preparing&&typeof DecompressionStream==="function")prepare();
            return false;
        }
        try{
            gl.activeTexture(gl.TEXTURE0);
            if(target?.w!==w||target?.h!==h){
                releaseTarget();
                target={w,h,textures:[],fbos:[]};
                target.textures.push(texture(w,h,gl.RGB8,gl.RGB));
                for(let i=0;i<2;i++)target.textures.push(texture(w,h,gl.RGBA8,gl.RGBA));
                for(const image of target.textures.slice(1)){
                    const fbo=gl.createFramebuffer();
                    target.fbos.push(fbo);
                    gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
                    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,image,0);
                    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error("SMAA no disponible para este tamaño.");
                }
            }
            const [image,edges,weights]=target.textures;
            gl.bindFramebuffer(gl.FRAMEBUFFER,null);
            gl.bindTexture(gl.TEXTURE_2D,image);
            gl.copyTexSubImage2D(gl.TEXTURE_2D,0,0,0,0,0,w,h);
            if(!applied){
                const error=gl.getError();
                if(error!==gl.NO_ERROR)throw new Error("No se pudo copiar el dibujo para SMAA ("+error+").");
            }
            gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);gl.depthMask(false);gl.bindVertexArray(null);
            const inputs=[[image],[edges,...lookups],[image,weights]];
            for(let i=0;i<passes.length;i++){
                const {program,metrics,images}=passes[i];
                gl.bindFramebuffer(gl.FRAMEBUFFER,target.fbos[i]??null);
                gl.useProgram(program);
                gl.uniform4f(metrics,1/w,1/h,w,h);
                inputs[i].forEach((input,unit)=>{
                    gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,input);gl.uniform1i(images[unit],unit);
                });
                gl.drawArrays(gl.TRIANGLES,0,3);
            }
            applied++;
            return true;
        }catch(error){failure=error.message;dispose();return false;}
        finally{
            gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.activeTexture(gl.TEXTURE0);
            gl.depthMask(true);gl.enable(gl.DEPTH_TEST);
        }
    }
    return {apply,dispose,status:()=>({applied,failure,ready:lookups.length===2})};
}
