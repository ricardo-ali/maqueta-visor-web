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

async function createMp4Encoder({width,height,fps,frameCount,quality,signal,hevc=false}){
    const config=await mp4Configuration({width,height,fps,quality,hevc});
    const codec=hevc?"HEVC":"H.264";
    if(!config)throw new Error(`Este navegador no ofrece ${codec} con estos parámetros.`);
    const samples=[],keys=[],sizes=[];
    let description,failure,length=0;
    const encoder=new VideoEncoder({
        error(error){failure=error;},
        output(chunk,metadata){
            if(metadata?.decoderConfig?.description&&!description){
                const value=metadata.decoderConfig.description;
                description=new Uint8Array(value.buffer??value,value.byteOffset??0,value.byteLength).slice();
            }
            const expected=Math.round(samples.length*1e6/fps);
            if(chunk.timestamp!==expected){failure=new Error(`El codificador ${codec} devolvió fotogramas fuera de orden.`);return;}
            if(chunk.type==="key")keys.push(samples.length+1);
            const sample=new Uint8Array(chunk.byteLength);chunk.copyTo(sample);
            sizes.push(sample.length);samples.push(sample);length+=sample.length;
            if(length>=0xfffffff0)failure=new Error("El MP4 excede el límite de tamaño.");
        }
    });
    encoder.configure(config);
    const check=()=>{if(failure)throw failure;};
    return {
        async encode(canvas,index){
            check();
            const queued=waitForVideoQueue(encoder,signal);
            if(queued)await queued;
            check();
            const timestamp=Math.round(index*1e6/fps),frame=new VideoFrame(canvas,{timestamp,duration:Math.round((index+1)*1e6/fps)-timestamp});
            try{encoder.encode(frame,{keyFrame:index%(fps*2)===0});}finally{frame.close();}
        },
        async finish(){
            await encoder.flush();check();
            if(samples.length!==frameCount||!description||keys[0]!==1)throw new Error(`El codificador ${codec} entregó datos incompletos.`);
            return packReviewMp4({width,height,fps,samples,description,keys,sizes,length,hevc});
        },
        close(){if(encoder.state!=="closed")encoder.close();}
    };
}

function packReviewMp4({width,height,fps,samples,description,keys,sizes,length,hevc=false}){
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
    const timescale=fps*1000,duration=samples.length*1000;
    const codec=hevc?"hvc1":"avc1";
    const ftyp=box("ftyp",tag("isom"),u32(512),tag("isomiso2"+codec+"mp41"));
    const videoEntry=box(codec,zeros(6),u16(1),zeros(16),u16(width,height),
        u32(0x480000,0x480000,0),u16(1),zeros(32),u16(24,65535),box(hevc?"hvcC":"avcC",description));
    function movie(offset){
        const stbl=box("stbl",full("stsd",0,u32(1),videoEntry),full("stts",0,u32(1,samples.length,1000)),
            full("stsc",0,u32(1,1,samples.length,1)),full("stsz",0,u32(0,samples.length),words(sizes)),
            full("stco",0,u32(1,offset)),full("stss",0,u32(keys.length),words(keys)));
        const minf=box("minf",full("vmhd",1,zeros(8)),box("dinf",full("dref",0,u32(1),full("url ",1))),stbl);
        const mdia=box("mdia",full("mdhd",0,u32(0,0,timescale,duration),u16(0x55c4,0)),
            full("hdlr",0,u32(0),tag("vide"),zeros(12),tag("Planta Minima\0")),minf);
        const trak=box("trak",full("tkhd",3,u32(0,0,1,0,duration),zeros(8),u16(0,0,0,0),identity,u32(width<<16,height<<16)),mdia);
        return box("moov",full("mvhd",0,u32(0,0,timescale,duration,0x10000),u16(0x100,0),zeros(8),identity,zeros(24),u32(2)),trak);
    }
    const moov=movie(0), firstSample=ftyp.byteLength+moov.byteLength+8;
    if(firstSample+length>=2**32)throw new Error("El MP4 supera 4 GiB.");
    return new Blob([ftyp,movie(firstSample),u32(length+8),tag("mdat"),...samples],{type:"video/mp4"});
}
