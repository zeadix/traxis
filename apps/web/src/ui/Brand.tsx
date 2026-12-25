import light from "../brand/traxis-light.svg";
import dark from "../brand/traxis-dark.svg";

/** Follow the workspace theme, which can differ from the operating system. */
export function Brand() {
  return <>
    <img className="xv-brand-light" src={light} alt="traxis" draggable={false} />
    <img className="xv-brand-dark" src={dark} alt="traxis" draggable={false} />
  </>;
}
