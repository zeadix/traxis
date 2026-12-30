import type { ChannelLike, WorkspaceLayoutV2 } from "../panels/registry";
import {defaultOuter} from "../panels/registry";
import type {Scenario} from "./projects";
import type {SampleSession} from "./session";

export async function openScenario(id:Scenario,url:string,signal:AbortSignal):Promise<SampleSession> {
  if(id==="faults")return {ds:(await import("./faults")).incident(url,signal)};
  if(id==="streaming")throw Error("Expected a streamed XVP bundle");
  if(id==="tracking" || id==="regression") return (await import("../telemetry/reviewProjects")).openReview(id,url,signal);
  if(id==="sequence")throw Error("Expected indexed MCAP segments");
  return {ds:await (await import("./labs")).openLab(id,url,signal)};
}

export async function scenarioLayout(id:Scenario,channels:ChannelLike[],tracks:number[]):Promise<WorkspaceLayoutV2> {
  if(id==="faults")return {version:2,...defaultOuter(),inner:(await import("./faults")).incidentLayout(channels)};
  if(id==="streaming")return {version:2,...defaultOuter(),inner:(await import("./stream")).streamLayout(channels)};
  if(id!=="tracking" && id!=="regression")return {version:2,...defaultOuter(),inner:(await import("./labs")).labLayout(id,channels,tracks)};
  const {reviewLayout,regressionOuter}=await import("../telemetry/reviewProjects");
  const outer=defaultOuter();
  return {version:2,...outer,outerTree:id==="regression"?regressionOuter:outer.outerTree,inner:reviewLayout(id,channels,tracks)};
}
