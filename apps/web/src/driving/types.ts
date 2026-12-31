/** Normalized reports. Coordinates are metres in the ego frame, x forward, y left. */
export interface Point { x: number; y: number }
export interface ParkingScene {
  slots?: {id: string; available?: boolean; corners: Point[]}[];
  obstacles?: Point[];
  /** Radial samples, in metres, clockwise from the front. */
  uss?: number[];
  planned?: Point[];
  actual?: Point[];
  prediction?: Point[];
}

export interface DrivingState {
  control_mode?: string;
  lateral?: string;
  longitudinal?: string;
  operation_mode?: string;
  control_enabled?: boolean;
  in_transition?: boolean;
  active_function?: string;
  phase?: string;
  reason?: string;
  takeover_request?: boolean;
  event?: string;
  gear?: string;
  progress?: number;
  remaining_distance?: number;
  target_slot_id?: string;
  parking_type?: string;
  maneuvers?: number;
  fault_code?: string;
  scene?: ParkingScene;
  functions?: Record<string, string>;
}

export const functionNames = [
  "ACC", "LKA", "LCC", "ICA", "TJA", "ALC", "NOA", "HNOA", "CNOA",
  "AEB", "AES", "FCW", "BSD", "DOW", "RCTA",
  "APA", "RPA", "HAVP", "AVP", "HPA", "PAVP", "AVM", "PDC", "RAB", "RA",
] as const;
