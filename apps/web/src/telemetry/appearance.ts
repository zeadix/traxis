/** The first choice in each group is the appearance of existing layouts. */
export const appearanceChoices = {
  speedometer: ["dial", "digital"],
  steeringControl: ["round", "square", "handlebar"],
  vehicleModel: ["sedan", "sport", "mpv", "suv", "bus", "truck", "motorcycle"],
} as const;

export type AppearanceKey = keyof typeof appearanceChoices;
export type Appearance = { [K in AppearanceKey]: (typeof appearanceChoices)[K][number] } & { steeringFocus?: true };
export type VehicleModel = Appearance["vehicleModel"];

export function hasAppearance(type?: string): type is "demoCockpit" | "demoWheels" {
  return type === "demoCockpit" || type === "demoWheels";
}

// Imported layouts can contain old, missing or unrecognized options. Resolve
// each field separately so a new vehicle never resets a valid instrument.
export function readAppearance(settings?: Record<string, unknown>): Appearance {
  const choice = <T extends string>(options: readonly T[], value: unknown) =>
    options.find((option) => option === value) ?? options[0];
  return {
    ...(settings?.steeringFocus === true && { steeringFocus: true }),
    speedometer: choice(appearanceChoices.speedometer, settings?.speedometer),
    steeringControl: choice(appearanceChoices.steeringControl, settings?.steeringControl),
    vehicleModel: choice(appearanceChoices.vehicleModel, settings?.vehicleModel),
  };
}
