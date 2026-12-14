import { useEffect,useState } from 'react'
import { api,ApiError,errorMessage } from './api'

export function useResult<T>(path:string,onExpired:()=>void,revision=0,poll=false) {
  const [result,setResult] = useState<{path:string;value?:T;error?:string}>()
  useEffect(()=>{
    const controller = new AbortController()
    let timer:ReturnType<typeof setTimeout>
    async function load() {
      try {
        const value = await api<T>(path,{signal:controller.signal})
        if (!controller.signal.aborted) setResult({path,value})
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status===401) onExpired()
        else setResult({path,error:errorMessage(error)})
      }
      if (!controller.signal.aborted && poll) timer=setTimeout(()=>void load(),2500)
    }
    void load()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[path,onExpired,revision,poll])
  return result?.path===path ? result : undefined
}
