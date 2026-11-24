import { useState } from 'react'
import { useStore } from '../store'
import { newId } from '@engine/ids'
import { subjectLabel } from '@engine/cinematography'
import { findShotOrDraft } from '@engine/reel'
import type { Scene, Shot, ContinuityRole } from '@engine/types'
const roles: ContinuityRole[] = ['identity','wardrobe','location','props','lighting','firstFrame','lastFrame']
const labels = ['Identidad','Ropa','Locación','Utilería','Luz','Primer cuadro','Último cuadro']
export function ContinuityInspector({scene,shot}: {scene:Scene;shot:Shot}): JSX.Element {
 const [error,setError]=useState('')
 const mutate=(fn:(sc:Scene,sh:Shot)=>void):void=>useStore.getState().mutate('Continuidad',doc=>{const sc=doc.scenes.find(s=>s.id===scene.id);const sh=findShotOrDraft(sc,shot.id);if(sc&&sh)fn(sc,sh)})
 const addImage=async(id:string):Promise<void>=>{try{
   const folder=useStore.getState().projectFolder;if(!folder)throw new Error('Guardá el proyecto primero')
   const source=await window.blockout.pickFile([{name:'Referencia',extensions:['png','jpg','jpeg','webp']}]);if(!source)return
   const ref=await window.blockout.importAsset(folder,source)
   mutate(sc=>{sc.continuity!.find(c=>c.id===id)!.images.push(ref.relativePath)})
 }catch(e){setError(String(e))}}
 return <details className="panel-section reel-inspector"><summary>Continuidad</summary>{error&&<p role="alert">{error}</p>}
 {(scene.continuity??[]).map(card=><fieldset key={card.id}><legend>{labels[roles.indexOf(card.role)]}</legend>
 <label>Sujeto de la ficha <select value={card.entityId ?? ''} onChange={e=>mutate(sc=>{
   const target = sc.continuity!.find(c=>c.id===card.id)!
   if (e.target.value) target.entityId = e.target.value
   else delete target.entityId
 })}>
 <option value="">{card.role === 'identity' || card.role === 'wardrobe' ? 'Elegir sujeto' : 'Escena'}</option>
 {card.entityId && !scene.entities.some(entity=>entity.id===card.entityId) && <option value={card.entityId}>Sujeto eliminado</option>}
 {scene.entities.map(entity=><option key={entity.id} value={entity.id}>{subjectLabel(scene, entity)}</option>)}
 </select></label>
 <textarea aria-label="Ficha de continuidad" value={card.notes} onChange={e=>mutate(sc=>{sc.continuity!.find(c=>c.id===card.id)!.notes=e.target.value})}/>
 <label><input type="checkbox" checked={shot.continuityIds?.includes(card.id)??false} onChange={e=>mutate((_sc,sh)=>{sh.continuityIds=(sh.continuityIds??[]).filter(id=>id!==card.id);if(e.target.checked)sh.continuityIds.push(card.id)})}/>Usar en esta toma</label>
 {card.images.map(path=><p key={path}>{path}</p>)}<button className="btn small" onClick={()=>void addImage(card.id)}>Agregar imagen</button>
 </fieldset>)}
 {roles.map((role,i)=><button className="btn small" key={role} onClick={()=>mutate(sc=>{sc.continuity??=[];sc.continuity.push({id:newId('continuity'),role,notes:'',images:[]})})}>+ {labels[i]}</button>)}
 </details>
}
