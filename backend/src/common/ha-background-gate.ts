export const HA_BACKGROUND_GATE = Symbol('HA_BACKGROUND_GATE');

export interface HaBackgroundGate {
  isReadOnly(): boolean;
}
