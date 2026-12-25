import { memo, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { getLocale, subscribeLang, t } from "../i18n";
import { subscribeTheme } from "../theme";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { appearanceChoices, readAppearance, type Appearance, type AppearanceKey } from "./appearance";
import { preview } from "./instruments";
import { labels } from "./labels";
import { useTelemetrySelection } from "./Selection";
import "./appearance.css";

type Props = {
  type: "demoCockpit" | "demoWheels";
  settings?: Record<string, unknown>;
  set: (key: AppearanceKey, value: string) => void;
};

const Swatch = memo(function Swatch({ value }: { value: Appearance[AppearanceKey] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    const draw = () => preview(ctx, value);
    draw();
    return subscribeTheme(draw);
  }, [value]);
  return <canvas width={192} height={160} ref={ref} aria-hidden="true" />;
});

export default function AppearanceSettings({ type, settings, set }: Props) {
  useSyncExternalStore(subscribeLang, getLocale);
  const l = labels();
  const selected = readAppearance(settings);
  const bike = useTelemetrySelection()?.project === "motorcycle";
  const groups: AppearanceKey[] = type === "demoCockpit" ? ["speedometer", "steeringControl"] : ["vehicleModel"];
  return (
    <div className="tm-appearance">
      {groups.map((key) => {
        const choices = appearanceChoices[key];
        return (
          <section key={key} className="xv-settings-section" aria-label={l[key]}>
            <div className="xv-section-title">{l[key]}</div>
            <div className="tm-choices" role="group" aria-label={l[key]}>
              {choices.map((value) => {
                const active = value === selected[key];
                return (
                  <Button
                    key={value}
                    data-appearance={key}
                    data-value={value}
                    aria-pressed={active}
                    title={value === choices[0] ? l[value] + " · " + t("settings.default") : l[value]}
                    onClick={() => { if (!active) set(key, value); }}
                  >
                    <Swatch value={value} />
                    <span>{l[value]}</span>
                    {active && <Icon name="check" size={14} />}
                  </Button>
                );
              })}
            </div>
            {key === "steeringControl" && <p>{selected[key] === "handlebar" ? l.handlebarNote : l.pedalNote}</p>}
            {key === "vehicleModel" && (bike ? <p>{l.bikeChannels}</p> :
              selected[key] === "motorcycle" && <p>{l.bikeNote}</p>)}
          </section>
        );
      })}
    </div>
  );
}
