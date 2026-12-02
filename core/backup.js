import { clone, ensureChatState } from './state.js';
import { packRelationshipState } from './relationship-storage.js';

export const BACKUP_STORAGE_KEY = 'emotion_system_backups_v1';
export const BACKUP_FORMAT = 'sillytavern-emotion-system-state';
export const BACKUP_FORMAT_VERSION = 1;
export const MAX_ROLLING_BACKUPS = 3;
export const MAX_BACKUP_FILE_CHARS = 25 * 1024 * 1024;

const DEBUG_LOG_FIELDS = ['injectionLog', 'generationInjectionLog', 'judgeInputLog'];
const FORBIDDEN_CHARACTER_IDS = new Set(['__proto__', 'prototype', 'constructor']);

function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function timestamp(options) {
    const value = typeof options.now === 'function' ? options.now() : new Date();
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function backupState(raw, includeWorldInfo) {
    const state = isRecord(raw) ? clone(packRelationshipState(raw)) : ensureChatState(raw);
    // Debug logs have a separate export. Keeping them out prevents rolling backups
    // from multiplying prompt and response payload storage inside every chat.
    // Rolling copies share a chat with the live source snapshots. Only explicit
    // exports carry these potentially long background excerpts to another file.
    if (!includeWorldInfo) state.worldInfoSnapshots = [];
    for (const field of DEBUG_LOG_FIELDS) state[field] = [];
    return packRelationshipState(state);
}

function hasStateContent(raw) {
    if (!isRecord(raw)) return false;
    const state = ensureChatState(raw);
    return (isRecord(raw.characters) && Object.keys(raw.characters).length > 0)
        || state.processedTurns.length > 0 || state.eventLog.length > 0 || state.snapshots.length > 0
        || state.relationshipPreferences.length > 0 || state.relationshipSourceSnapshots.length > 0
        || state.worldbookPreferences.mode === 'manual' || state.worldbookPreferences.books.length > 0
        || state.worldbookPreferences.pins.length > 0 || state.worldbookPreferences.animaHistory === 'ignore'
        || state.injection.mode === 'custom' || state.injection.characterIds.length > 0;
}

export function createStateBackup(rawState, options = {}) {
    const normalized = ensureChatState(rawState);
    const createdAt = timestamp(options);
    return {
        id: `backup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        format: BACKUP_FORMAT,
        formatVersion: BACKUP_FORMAT_VERSION,
        extensionVersion: String(options.extensionVersion || ''),
        createdAt,
        reason: String(options.reason || 'manual-export'),
        revision: normalized.revision,
        characterCount: Object.keys(normalized.characters).length,
        // Preserve the original fields for future migrations, rather than washing
        // an older chat through today's schema before a backup has been captured.
        state: backupState(rawState, options.reason === 'manual-export' || options.includeWorldInfo === true),
    };
}

export function listStateBackups(metadata) {
    const backups = metadata?.[BACKUP_STORAGE_KEY];
    if (!Array.isArray(backups)) return [];
    return backups.filter((entry) => isRecord(entry) && isRecord(entry.state))
        .slice(-MAX_ROLLING_BACKUPS)
        .reverse()
        .map((entry, index) => ({
            id: String(entry.id || `legacy-backup-${index}`),
            createdAt: String(entry.createdAt || ''),
            reason: String(entry.reason || 'before-save'),
            revision: Math.max(0, Number(entry.revision) || 0),
            characterCount: Math.max(0, Number(entry.characterCount) || Object.keys(entry.state.characters || {}).length),
            extensionVersion: String(entry.extensionVersion || ''),
            state: entry.state,
        }));
}

export function addRollingStateBackup(metadata, rawState, options = {}) {
    if (!isRecord(metadata) || !hasStateContent(rawState)) return false;
    const backup = createStateBackup(rawState, { ...options, reason: options.reason || 'before-save' });
    let migrated = false;
    const existing = (Array.isArray(metadata[BACKUP_STORAGE_KEY]) ? metadata[BACKUP_STORAGE_KEY] : [])
        .filter((entry) => isRecord(entry) && isRecord(entry.state)).slice(-MAX_ROLLING_BACKUPS).map(entry => {
            const packed = packRelationshipState(entry.state);
            if (packed === entry.state) return entry;
            migrated = true;
            return { ...entry, state: packed };
        });
    // Debug-only writes still increment the chat revision. They must not evict
    // restore points by filling all three slots with the same character state.
    const lastState = existing.at(-1)?.state;
    if (lastState && JSON.stringify({ ...lastState, revision: 0 }) === JSON.stringify({ ...backup.state, revision: 0 })) {
        if (migrated) metadata[BACKUP_STORAGE_KEY] = existing;
        return false;
    }
    metadata[BACKUP_STORAGE_KEY] = [...existing, backup].slice(-MAX_ROLLING_BACKUPS);
    return true;
}

export function createBackupDownload(rawState, options = {}) {
    const backup = createStateBackup(rawState, { ...options, reason: 'manual-export' });
    backup.state = packRelationshipState(ensureChatState(backup.state));
    const date = backup.createdAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').replace('T', '-');
    return {
        content: JSON.stringify(backup, null, 2),
        mimeType: 'application/json;charset=utf-8',
        filename: `emotion-system-backup-${date}.json`,
        characterCount: backup.characterCount,
    };
}

export function parseStateBackup(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('备份文件为空。');
    if (text.length > MAX_BACKUP_FILE_CHARS) throw new Error('备份文件超过 25 MB，已停止导入。');
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error('备份文件不是有效的 JSON。');
    }
    let state;
    if (isRecord(parsed) && parsed.format === BACKUP_FORMAT) {
        if (parsed.formatVersion !== BACKUP_FORMAT_VERSION) throw new Error('这个备份格式版本不受当前插件支持。');
        state = parsed.state;
    } else if (isRecord(parsed) && isRecord(parsed.characters)) {
        // Also accept an unwrapped state exported by an early development build.
        state = parsed;
    } else {
        throw new Error('这不是长线情绪系统的聊天状态备份。');
    }
    if (!isRecord(state) || !isRecord(state.characters)) throw new Error('备份缺少有效的角色状态库。');
    for (const characterId of Object.keys(state.characters)) {
        if (FORBIDDEN_CHARACTER_IDS.has(characterId)) throw new Error('备份包含不安全的角色 ID，已停止导入。');
    }
    return ensureChatState(state);
}
