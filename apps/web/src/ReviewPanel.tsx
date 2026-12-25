import { VersionPanel } from "./VersionPanel";
import type { Version } from "./versions";
import type { ComponentProps } from "react";
import type { WorkspaceLayoutV2 } from "./panels/registry";
import type { Annotation } from "./annotations";
import { CameraWall } from "./CameraWall";
import { HealthPanel } from "./HealthPanel";
import { Inspector } from "./Inspector";
import { Signals } from "./Signals";
import { Library } from "./Library";
export default function ReviewPanel(
  props: ComponentProps<typeof CameraWall> & {
    versions: Version[];
    offsetVersion?: (id: number, ms: number) => void;
    layout: WorkspaceLayoutV2;
    annotations: Annotation[];
    url: string;
  },
) {
  switch (props.win.type) {
    case "wall":
      return <CameraWall {...props} />;
    case "health":
      return <HealthPanel {...props} />;
    case "inspect":
      return <Inspector {...props} />;
    case "signals":
      return <Signals {...props} />;
    case "version":
      return <VersionPanel {...props} />;
    case "library":
      return <Library {...props} />;
    default:
      return null;
  }
}
