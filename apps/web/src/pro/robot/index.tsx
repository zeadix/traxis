import type { ProProps } from "../types";
import Locomotion from "./locomotion";
import Manipulation from "./manipulation";
import "./style.css";

export default function RobotPro(props: ProProps) {
  return <div className="pr-robot" data-robot-instrument={props.kind}>
    {["R6","R7","R8"].includes(props.kind) ? <Manipulation {...props}/> : <Locomotion {...props}/>}
  </div>;
}
