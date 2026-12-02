import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BACKUP_FORMAT, BACKUP_STORAGE_KEY, MAX_ROLLING_BACKUPS, addRollingStateBackup,
    createBackupDownload, listStateBackups, parseStateBackup,
} from '../core/backup.js';
import { createCharacterState, createChatState, createDesireState } from '../core/state.js';

function demoState(value) {
    const state = createChatState();
    const character = createCharacterState('A.png', '角色 A');
    character.emotions.sadness = { id: 'sadness', label: '悲伤', value, cause: '旧事件' };
    const desire = createDesireState('desire:chosen', '被对方坚定选择');
    Object.assign(desire, {
        target: '对方', rootId: '联结／归属', polarity: 'constructive', direction: 'approach',
        strength: 70, urgency: 55, frustration: 20, successCriteria: '对方明确并持续选择这段关系',
    });
    character.desires[desire.id] = desire;
    state.characters[character.characterId] = character;
    state.eventLog.push({ characterId: character.characterId, eventId: `event-${value}`, turnId: `turn-${value}` });
    state.generationInjectionLog.push({ turnId: `turn-${value}`, text: '不应进入状态备份的调试正文' });
    return state;
}

test('完整状态备份往返保留情绪、欲望与历史记录，但不包含调试日志', () => {
    const state = demoState(64);
    const download = createBackupDownload(state, { extensionVersion: '0.1.3', now: () => new Date('2026-12-02T01:00:00Z') });
    assert.match(download.filename, /^emotion-system-backup-.*\.json$/);
    const packet = JSON.parse(download.content);
    assert.equal(packet.format, BACKUP_FORMAT);
    assert.equal(packet.extensionVersion, '0.1.3');
    assert.deepEqual(packet.state.generationInjectionLog, []);
    assert.doesNotMatch(download.content, /不应进入状态备份的调试正文/);
    const restored = parseStateBackup(download.content);
    assert.equal(restored.characters['A.png'].emotions.sadness.value, 64);
    assert.equal(restored.characters['A.png'].desires['desire:chosen'].strength, 70);
    assert.equal(restored.eventLog[0].eventId, 'event-64');
});

test('滚动备份保留原始旧字段、跳过重复与空状态，最多保留最近三份', () => {
    const metadata = {};
    const original = demoState(25);
    original.futureCompatibilityField = { keepMe: true };
    assert.equal(addRollingStateBackup(metadata, original, { now: () => '2026-12-02T01:00:00Z' }), true);
    assert.equal(metadata[BACKUP_STORAGE_KEY][0].state.characters['A.png'].emotions.sadness.value, 25);
    assert.deepEqual(metadata[BACKUP_STORAGE_KEY][0].state.futureCompatibilityField, { keepMe: true });
    assert.equal(addRollingStateBackup(metadata, original), false);
    original.revision += 1;
    original.judgeInputLog.push({ turnId: 'debug-only' });
    assert.equal(addRollingStateBackup(metadata, original), false);
    assert.equal(addRollingStateBackup(metadata, createChatState()), false);

    for (const value of [70, 80, 90]) addRollingStateBackup(metadata, demoState(value));
    assert.equal(metadata[BACKUP_STORAGE_KEY].length, MAX_ROLLING_BACKUPS);
    assert.deepEqual(metadata[BACKUP_STORAGE_KEY].map((entry) => entry.state.characters['A.png'].emotions.sadness.value), [70, 80, 90]);
    const listed = listStateBackups(metadata);
    assert.deepEqual(listed.map((entry) => entry.state.characters['A.png'].emotions.sadness.value), [90, 80, 70]);
});

test('拒绝损坏、伪造或不安全的备份文件，并兼容未包装的早期状态', () => {
    assert.throws(() => parseStateBackup(''), /为空/);
    assert.throws(() => parseStateBackup('{broken'), /有效的 JSON/);
    assert.throws(() => parseStateBackup('{"format":"other"}'), /不是长线情绪系统/);
    assert.throws(() => parseStateBackup('{"characters":[]}'), /不是长线情绪系统|有效的角色状态库/);
    const unwrapped = demoState(33);
    const restored = parseStateBackup(JSON.stringify(unwrapped));
    assert.equal(restored.characters['A.png'].emotions.sadness.value, 33);
    const poisoned = JSON.parse('{"characters":{"__proto__":{"characterName":"bad"}}}');
    assert.throws(() => parseStateBackup(JSON.stringify(poisoned)), /不安全/);
});
