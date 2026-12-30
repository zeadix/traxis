import type {DataSource} from "../datasource";
import type {Version} from "../versions";

export type SampleSession = {ds:DataSource;compare?:Version};

/** A candidate belongs to a single open, never a later recording or a user-added version. */
export function ownCandidate(candidate:Version, signal:AbortSignal, remove:()=>void) {
  let released=false;
  function dispose() {
    if (released) return;
    released=true;
    signal.removeEventListener("abort",abort);
    candidate.dispose();
  }
  function abort() {
    dispose();
    remove();
  }
  if (signal.aborted) { dispose(); return; }
  signal.addEventListener("abort",abort,{once:true});
  return {...candidate,dispose};
}
