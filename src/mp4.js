async function mp4Configuration({width,height,fps,quality,hevc=false}){
    if(!globalThis.VideoEncoder||!globalThis.VideoFrame)return null;
    const codecs=hevc?["hvc1.1.6.L93.B0","hvc1.1.6.L120.B0","hvc1.1.6.L150.B0"]:["avc1.420033","avc1.42E033","avc1.420028"];
    for(const codec of codecs){
        const candidate=await VideoEncoder.isConfigSupported({
            codec,width,height,framerate:fps,bitrate:reviewBitrate(width,height,fps,quality),
            latencyMode:"realtime",...(hevc?{hevc:{format:"hevc"}}:{avc:{format:"avc"}}),alpha:"discard"
        }).catch(()=>null);
        if(candidate?.supported)return candidate.config;
    }
    return null;
}

async function localHevcEncoder({width,height,fps,frameCount,signal,writer,session}){
    if(!session)throw new Error("HEVC lento necesita el lector local y FFmpeg.");
    const headers={"X-PlantaMinima-Session":session};
    async function request(path,method,body,type,timeoutSignal=signal){
        const response=await fetch(path,{method,body,signal:timeoutSignal,mode:"same-origin",redirect:"error",
            headers:type?{...headers,"Content-Type":type}:headers});
        if(!response.ok){
            const error=await response.json().catch(()=>null);
            throw new Error(error?.error??"El lector local no pudo codificar HEVC.");
        }
        return response;
    }
    const job=await request("/api/hevc","POST",JSON.stringify({width,height,fps,frames:frameCount}),"application/json");
    const {id}=await job.json();
    if(!/^[a-f\d]{32}$/.test(id))throw new Error("El lector devolvió una exportación no válida.");
    const path="/api/hevc/"+id;
    let frames=[],bytes=0,completed=false;
    async function flush(){
        if(!frames.length)return;
        const payload=new Blob(frames,{type:"application/octet-stream"});
        frames=[];bytes=0;
        await request(path,"PUT",payload,payload.type);
    }
    return {
        async encode(canvas){
            signal.throwIfAborted();
            const frame=canvas.getContext("2d").getImageData(0,0,width,height).data;
            frames.push(frame);bytes+=frame.byteLength;
            if(bytes>=8*1024*1024||frames.length>=8)await flush();
        },
        async finish(){
            await flush();
            const response=await request(path,"POST");
            if(!writer){
                if(Number(response.headers.get("Content-Length"))>512*1024*1024){
                    await response.body.cancel();
                    throw new Error("Para este tamaño de video usá Guardar directamente en un archivo.");
                }
                const blob=await response.blob();completed=true;return blob;
            }
            const output=response.body.getReader();
            try{
                for(;;){
                    const {done,value}=await output.read();
                    if(done)break;
                    writer.write(value);await writer.drain();
                }
            }catch(error){await output.cancel().catch(()=>{});throw error;}
            finally{output.releaseLock();}
            completed=true;
            return null;
        },
        async close(){
            if(!completed)await request(path,"DELETE",undefined,null,AbortSignal.timeout(5000)).catch(()=>{});
        }
    };
}

async function createMp4Encoder({width,height,fps,frameCount,quality,signal,writer,hevc=false}){
    const config=await mp4Configuration({width,height,fps,quality,hevc});
    const codec=hevc?"HEVC":"H.264";
    if(!config)throw new Error(`Este navegador no ofrece ${codec} con estos parámetros.`);
    const samples=[],keys=[],sizes=[];
    let description,failure,length=0;
    const ftyp=reviewMp4FileType(hevc);
    if(writer)writer.write(new Blob([ftyp,reviewMp4MediaHeader(0,true)]));
    const encoder=new VideoEncoder({
        error(error){failure=error;},
        output(chunk,metadata){
            if(metadata?.decoderConfig?.description&&!description){
                const value=metadata.decoderConfig.description;
                description=new Uint8Array(value.buffer??value,value.byteOffset??0,value.byteLength).slice();
            }
            const expected=Math.round(sizes.length*1e6/fps);
            if(chunk.timestamp!==expected){failure=new Error(`El codificador ${codec} devolvió fotogramas fuera de orden.`);return;}
            if(chunk.type==="key")keys.push(sizes.length+1);
            const sample=new Uint8Array(chunk.byteLength);chunk.copyTo(sample);
            sizes.push(sample.length);length+=sample.length;
            if(writer)writer.write(sample);
            else{
                samples.push(sample);
                if(length>=0xfffffff0)failure=new Error("El MP4 excede el límite de la descarga. Usá Guardar directamente en un archivo.");
            }
        }
    });
    encoder.configure(config);
    const check=()=>{if(failure)throw failure;};
    return {
        async encode(canvas,index){
            check();
            const queued=waitForVideoQueue(encoder,signal);
            if(queued)await queued;
            if(writer)await writer.drain();
            signal?.throwIfAborted();
            check();
            const timestamp=Math.round(index*1e6/fps),frame=new VideoFrame(canvas,{timestamp,duration:Math.round((index+1)*1e6/fps)-timestamp});
            try{encoder.encode(frame,{keyFrame:index%(fps*2)===0});}finally{frame.close();}
        },
        async finish(){
            await encoder.flush();check();
            if(sizes.length!==frameCount||!description||keys[0]!==1)throw new Error(`El codificador ${codec} entregó datos incompletos.`);
            const movie=reviewMp4Movie({width,height,fps,description,keys,sizes,hevc});
            if(writer){
                writer.write(movie(ftyp.byteLength+16));
                writer.write(reviewMp4MediaHeader(length,true),ftyp.byteLength);
                return null;
            }
            const moov=movie(0), first=ftyp.byteLength+moov.byteLength+8;
            if(first+length>=2**32)throw new Error("El MP4 supera 4 GiB.");
            return new Blob([ftyp,movie(first),reviewMp4MediaHeader(length,false),...samples],{type:"video/mp4"});
        },
        close(){if(encoder.state!=="closed")encoder.close();}
    };
}

function reviewMp4FileType(hevc){
    const header=new TextEncoder().encode("    ftypisom    isomiso2"+(hevc?"hvc1":"avc1")+"mp41");
    const view=new DataView(header.buffer);
    view.setUint32(0,header.byteLength);view.setUint32(12,512);
    return header;
}

function reviewMp4MediaHeader(length,large){
    const bytes=new Uint8Array(large?16:8), view=new DataView(bytes.buffer);
    view.setUint32(0,large?1:length+8);
    bytes.set([109,100,97,116],4);
    if(large)view.setBigUint64(8,BigInt(length)+16n);
    return bytes;
}

function reviewMp4Movie({width,height,fps,description,keys,sizes,hevc}){
    const text=new TextEncoder(), zeros=n=>new Uint8Array(n);
    const words=(values,n=4)=>{
        const output=zeros(values.length*n), view=new DataView(output.buffer);
        values.forEach((value,i)=>n===4?view.setUint32(i*n,value):view.setUint16(i*n,value));
        return output;
    };
    const u32=(...values)=>words(values),u16=(...values)=>words(values,2);
    const tag=name=>text.encode(name);
    const size=parts=>parts.reduce((sum,part)=>sum+part.byteLength,0);
    const box=(type,...parts)=>{
        const output=zeros(8+size(parts));output.set(u32(output.length));output.set(tag(type),4);
        let at=8;for(const part of parts){output.set(part,at);at+=part.byteLength;}return output;
    };
    const full=(type,flags,...parts)=>box(type,u32(flags),...parts);
    const identity=u32(0x10000,0,0,0,0x10000,0,0,0,0x40000000);
    const count=sizes.length,timescale=fps*1000,duration=count*1000;
    const codec=hevc?"hvc1":"avc1";
    const videoEntry=box(codec,zeros(6),u16(1),zeros(16),u16(width,height),
        u32(0x480000,0x480000,0),u16(1),zeros(32),u16(24,65535),box(hevc?"hvcC":"avcC",description));
    return offset=>{
        const stbl=box("stbl",full("stsd",0,u32(1),videoEntry),full("stts",0,u32(1,count,1000)),
            full("stsc",0,u32(1,1,count,1)),full("stsz",0,u32(0,count),words(sizes)),
            full("stco",0,u32(1,offset)),full("stss",0,u32(keys.length),words(keys)));
        const minf=box("minf",full("vmhd",1,zeros(8)),box("dinf",full("dref",0,u32(1),full("url ",1))),stbl);
        const mdia=box("mdia",full("mdhd",0,u32(0,0,timescale,duration),u16(0x55c4,0)),
            full("hdlr",0,u32(0),tag("vide"),zeros(12),tag("Planta Minima\0")),minf);
        const trak=box("trak",full("tkhd",3,u32(0,0,1,0,duration),zeros(8),u16(0,0,0,0),identity,u32(width<<16,height<<16)),mdia);
        return box("moov",full("mvhd",0,u32(0,0,timescale,duration,0x10000),u16(0x100,0),zeros(8),identity,zeros(24),u32(2)),trak);
    };
}
