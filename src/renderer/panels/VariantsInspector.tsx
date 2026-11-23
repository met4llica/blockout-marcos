import { createPortal } from 'react-dom'
import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { newId } from '@engine/ids'
import { activeVariant, findShotOrDraft, splicePair } from '@engine/reel'
import { renderStillPngForTest } from '../export/exporter'
import type { Scene, Shot } from '@engine/types'
function VariantEdge({shot,edge}: {shot:Shot;edge:'first'|'last'}): JSX.Element {
 const path=activeVariant(shot)?.path, folder=useStore(s=>s.projectFolder)
 const [url,setUrl]=useState(''),[error,setError]=useState('')
 useEffect(()=>{let alive=true,objectUrl='';setUrl('');setError('')
 if(path&&folder)void window.blockout.readProjectFile(folder,path).then(bytes=>{if(alive){objectUrl=URL.createObjectURL(new Blob([bytes],{type:'video/mp4'}));setUrl(objectUrl)}}).catch(e=>{if(alive)setError(String(e))})
 return ()=>{alive=false;if(objectUrl)URL.revokeObjectURL(objectUrl)}
 },[path,folder])
 return <div>{url?<video style={{width:'100%'}} src={url} muted preload="auto" onError={()=>setError('No se puede decodificar el clip')} onLoadedMetadata={e=>{e.currentTarget.currentTime=edge==='last'?Math.max(0,e.currentTarget.duration-0.001):0}}/>:<p>Sin variante activa</p>}{error&&<p role="alert">{error}</p>}</div>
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
   const ratio=take.aspect==='9:16'?9/16:take.aspect==='1:1'?1:take.aspect==='4:3'?4/3:take.aspect==='2.39:1'?2.39:16/9
   const png=await renderStillPngForTest(i===0?Math.max(0,take.duration-1/take.fps):0,540,Math.round(540/ratio))
   urls.push(URL.createObjectURL(new Blob([png],{type:'image/png'})))
  }setSketch(urls);setReviewed(shot.id);setOpen(true)}catch(e){urls.forEach(u=>URL.revokeObjectURL(u));setError(String(e))}
  finally{if(originalShot)state.selectShot(originalShot);state.setTime(originalTime);state.setPlaying(playing);setBusy(false)}
 }
 const selector=(sh:Shot):JSX.Element=><select aria-label={`Variante ${sh.name}`} value={sh.activeVariantId??''} onChange={e=>change(sh.id,s=>{s.activeVariantId=e.target.value||undefined})}><option value="">Sin variante</option>{sh.variants?.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select>
 return <details className="panel-section reel-inspector"><summary>Variantes / Revisar empalmes</summary>
 {error&&<p role="alert">{error}</p>}<button className="btn small" onClick={()=>void importClip()}>Importar clip generado</button>{selector(shot)}
 {pair?<><button className="btn small" disabled={busy} onClick={()=>void review()}>Revisar empalmes</button>
 {open&&createPortal(<div className="splice-backdrop" onClick={()=>setOpen(false)}><section role="dialog" aria-modal="true" aria-label="Revisar empalmes" className="splice-dialog reel-inspector" onClick={e=>e.stopPropagation()}><div className="field-row"><h2>Revisar empalmes</h2><button className="btn" onClick={()=>setOpen(false)}>Cerrar</button></div><div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}>{pair.map((sh,i)=><div key={sh.id}><p>{sh.name} / {i===0?'Último':'Primer'} cuadro</p>{selector(sh)}<p>Boceto</p>{reviewed===shot.id&&sketch[i]&&<img alt={`Boceto ${sh.name}`} src={sketch[i]} style={{width:'100%'}}/>}<p>Variante elegida</p><VariantEdge shot={sh} edge={i===0?'last':'first'}/></div>)}</div>
 <label>Notas del empalme<textarea value={shot.spliceNotes??''} onChange={e=>change(shot.id,s=>{s.spliceNotes=e.target.value})}/></label></section></div>,document.body)}</>:<p>La primera toma no tiene empalme anterior.</p>}
 </details>
}
