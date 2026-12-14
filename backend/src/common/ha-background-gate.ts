export const HA_BACKGROUND_GATE = Symbol('HA_BACKGROUND_GATE');

export interface HaBackgroundGate {
  isReadOnly(): boolean;
  runStartup(name: string, write: () => Promise<void>): Promise<void>;
}

/** Для прямого создания сервисов в модульных тестах без DI и HA. */
export const localBackgroundGate: HaBackgroundGate = {
  isReadOnly: () => false,
  runStartup: (_name, write) => write(),
};
