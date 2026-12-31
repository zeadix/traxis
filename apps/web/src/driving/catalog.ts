export const driveLabels = {
  driveMode: "drive.mode",
  driveFunctions: "drive.functions",
  driveParking: "drive.parking",
  driveTimeline: "drive.timeline",
  driveEvents: "drive.events",
} as const;
export type DriveType = keyof typeof driveLabels;
export const isDriving = (type:string):type is DriveType => Object.hasOwn(driveLabels,type);
