import { createPortal } from 'react-dom'
import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { shotFrameTiming } from '@engine/frame-timing'
import { newId } from '@engine/ids'
import { activeVariant, findShotOrDraft, splicePair, variantEdgeDims } from '@engine/reel'
import { renderStillPngForTest } from '../export/exporter'
import { getSceneManager } from '../export/scene-access'
import type { Scene, Shot } from '@engine/types'
function VariantEdge({shot,edge}: {shot:Shot;edge:'first'|'last'}): JSX.Element {
 const path=activeVariant(shot)?.path, folder=useStore(s=>s.projectFolder)
 const [url,setUrl]=useState(''),[error,setError]=useState('')
 useEffect(()=>{let alive=true;setUrl('');setError('')
 if(path&&folder){
  const {width,height}=variantEdgeDims(shot.aspect,540)
  void window.blockout.exportVideoEdge(folder,path,edge,width,height).then(pixels=>{
   if(!alive)return
   const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height
   canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels),width,height),0,0)
   setUrl(canvas.toDataURL('image/png'))
  }).catch(e=>{if(alive)setError(String(e))})
 }
 return ()=>{alive=false}
 },[path,folder,edge,shot.aspect])
 return <div>{url?<img alt={`Variante ${shot.name} ${edge}`} style={{width:'100%'}} src={url}/>:path?<p>Decodificando cuadro…</p>:<p>Sin variante activa</p>}{error&&<p role="alert">{error}</p>}</div>
}
export function VariantsInspector({scene,shot}: {scene:Scene;shot:Shot}): JSX.Element {
 const [error,setError]=useState(''),[sketch,setSketch]=useState<string[]>([]),[reviewed,setReviewed]=useState(''),[busy,setBusy]=useState(false),[open,setOpen]=useState(false)
 useEffect(()=>()=>{sketch.forEach(url=>URL.revokeObjectURL(url))},[sketch])
 const change=(id:string,fn:(sh:Shot)=>void):void=>useStore.getState().mutate('Variantes y empalmes',doc=>{const sh=findShotOrDraft(doc.scenes.find(s=>s.id===scene.id),id);if(sh)fn(sh)})
 const pair=splicePair(scene,shot)
 const importClip=async():Promise<void>=>{try{
  const folder=useStore.getState().projectFolder;if(!folder)throw new Error('Guardá el proyecto primero')
  const source=await window.blockout.pickFile([{name:'Clip generado',extensions:['mp4','webm','mov']}]);if(!source)return
  const result=await window.blockout.importAsset(folder,source),id=newId('variant')
  change(shot.id,sh=>{sh.variants??=[];sh.variants.push({id,name:result.name,path:result.relativePath});sh.activeVariantId=id})
 }catch(e){setError(String(e))}}
 const review=async():Promise<void>=>{
  if(!pair)return;const state=useStore.getState();if(state.exportProgress.running){setError('Esperá a que termine la exportación');return}
  const originalShot=state.shotId,originalTime=state.time,playing=state.playing
  const urls:string[]=[];setBusy(true);setError('');state.setPlaying(false)
  try{for(const [i,take] of pair.entries()){
   state.selectShot(take.id)
   await getSceneManager()?.syncNow()
   const {width,height}=variantEdgeDims(take.aspect,540)
   const png=await renderStillPngForTest(i===0?shotFrameTiming(take).lastFrameTime:0,width,height,false)
   urls.push(URL.createObjectURL(new Blob([png],{type:'image/png'})))
  }setSketch(urls);setReviewed(shot.id);setOpen(true)}catch(e){urls.forEach(u=>URL.revokeObjectURL(u));setError(String(e))}
  finally{if(originalShot)state.selectShot(originalShot);await getSceneManager()?.syncNow();state.setTime(originalTime);state.setPlaying(playing);setBusy(false)}
 }
 const selector=(sh:Shot):JSX.Element=><select aria-label={`Variante ${sh.name}`} value={sh.activeVariantId??''} onChange={e=>change(sh.id,s=>{s.activeVariantId=e.target.value||undefined})}><option value="">Sin variante</option>{sh.variants?.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select>
 return <details className="panel-section reel-inspector"><summary>Variantes / Revisar empalmes</summary>
 {error&&<p role="alert">{error}</p>}<button className="btn small" onClick={()=>void importClip()}>Importar clip generado</button>{selector(shot)}
 {pair?<><button className="btn small" disabled={busy} onClick={()=>void review()}>Revisar empalmes</button>
 {open&&createPortal(<div className="splice-backdrop" onClick={()=>setOpen(false)}><section role="dialog" aria-modal="true" aria-label="Revisar empalmes" className="splice-dialog reel-inspector" onClick={e=>e.stopPropagation()}><div className="field-row"><h2>Revisar empalmes</h2><button className="btn" onClick={()=>setOpen(false)}>Cerrar</button></div><div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}>{pair.map((sh,i)=><div key={sh.id}><p>{sh.name} / {i===0?'Último':'Primer'} cuadro</p>{selector(sh)}<p>Boceto</p>{reviewed===shot.id&&sketch[i]&&<img alt={`Boceto ${sh.name}`} src={sketch[i]} style={{width:'100%'}}/>}<p>Variante elegida</p><VariantEdge shot={sh} edge={i===0?'last':'first'}/></div>)}</div>
 <label>Notas del empalme<textarea value={shot.spliceNotes??''} onChange={e=>change(shot.id,s=>{s.spliceNotes=e.target.value})}/></label></section></div>,document.body)}</>:<p>La primera toma no tiene empalme anterior.</p>}
 </details>
}
