import { useState } from 'react'
import { useStore } from '../store'
import { emptyReel, findShotOrDraft, wordsPerSecond } from '@engine/reel'
import type { Scene, Shot, ReelLayer } from '@engine/types'
export function ReelInspector({scene,shot}: {scene: Scene; shot: Shot}): JSX.Element {
  const [scope,setScope] = useState<'shot'|'scene'>('shot')
  const layer = (scope === 'shot' ? shot.reel : scene.reel) ?? emptyReel()
  const change = (fn: (r: ReelLayer) => void): void => useStore.getState().mutate('Capa de reel',doc => {
    const sc = doc.scenes.find(s => s.id === scene.id)
    const target = scope === 'scene' ? sc : findShotOrDraft(sc, shot.id)
    if (!target) return
    target.reel ??= emptyReel(); fn(target.reel)
  })
  return <details className="panel-section reel-inspector"><summary>Capa de reel</summary>
    <select value={scope} onChange={e=>setScope(e.target.value as typeof scope)}><option value="shot">Esta toma</option><option value="scene">Escena completa</option></select>
    {(['hook','music','ambience'] as const).map((key,i)=><label key={key}>{['Gancho','Música','Ambiente'][i]}<textarea value={layer[key]} onChange={e=>change(r=>{r[key]=e.target.value})}/></label>)}
    {(['texts','voice'] as const).map((key,i)=><div key={key}><h4>{['Textos en pantalla','Locución'][i]}</h4>{layer[key].map((cue,index)=><div key={index}>
      <input aria-label="Inicio (s)" type="number" min="0" step="0.1" value={cue.start} onChange={e=>change(r=>{r[key][index]!.start=Number(e.target.value)})}/>
      <input aria-label="Fin (s)" type="number" min="0" step="0.1" value={cue.end} onChange={e=>change(r=>{r[key][index]!.end=Number(e.target.value)})}/>
      <textarea value={cue.text} onChange={e=>change(r=>{r[key][index]!.text=e.target.value})}/>
      <small>{wordsPerSecond(cue).toFixed(1)} palabras/s {wordsPerSecond(cue)>3.6?'Aviso: supera 3,6 palabras/s':''}{cue.end<=cue.start?' - Fin debe superar inicio':''}</small>
      <button className="btn small" onClick={()=>change(r=>{r[key].splice(index,1)})}>Quitar</button>
    </div>)}<button className="btn small" onClick={()=>change(r=>{r[key].push({start:0,end:Math.min(3,shot.duration),text:''})})}>Agregar</button></div>)}
  </details>
}
