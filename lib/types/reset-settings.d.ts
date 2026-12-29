/** The file under DSH_HOME that stores the reset-radar switch. */
export declare const RESET_SETTINGS_FILE = "codex-oauth-reset.json";
export interface ResetSettings {
    readonly enabled: boolean;
}
/** The feature is opt-in. */
export declare const RESET_SETTINGS_DEFAULTS: ResetSettings;
/** Validate one payload, as sent over Remote or read from disk. */
export declare function parseResetSettings(value: unknown): ResetSettings | null;
/** The DSH home directory used for the persisted reset-radar switch. */
export declare function resetSettingsHome(): string;
/** Load persisted settings; a missing or corrupt file falls back to off. */
export declare function loadResetSettings(home?: string): ResetSettings;
/** Persist validated settings atomically under DSH_HOME. */
export declare function saveResetSettings(settings: ResetSettings, home?: string): void;
